import { isDeepStrictEqual } from "node:util";
import type { AcpAgentDescriptor } from "../../contracts/acp.ts";
import type { AccountUsageLimits, UsageLimitsSnapshot } from "../../contracts/usage-limits.ts";
import { listAgentInstanceDescriptors } from "../agent-instances.ts";
import { descriptorDriverId } from "../agents/registry.ts";
import {
  deleteUsageLimitsCache,
  getRecentlyUsedAgentIds,
  listUsageLimitsCache,
  saveUsageLimitsCache,
} from "../db.ts";
import { antigravityUsageReader } from "./readers/antigravity.ts";
import { claudeUsageReader } from "./readers/claude.ts";
import { codexUsageReader } from "./readers/codex.ts";
import type { UsageLimitsReader } from "./readers/types.ts";

export const V1_USAGE_DRIVER_IDS = new Set(["claude-agent-acp", "codex-acp", "antigravity-acp"]);

export const VIEW_OPEN_REFRESH_MS = 5 * 60_000;
export const VIEW_CLOSED_REFRESH_MS = 30 * 60_000;
export const RECENT_INSTANCE_WINDOW_MS = 24 * 60 * 60_000;
export const MAX_CONCURRENT_READS = 2;

export interface UsageLimitsServiceOptions {
  readers?: Record<string, UsageLimitsReader>;
  listInstances?: () => AcpAgentDescriptor[];
  getRecentlyUsedAgentIds?: (sinceMs: number) => string[];
  isInstanceBusy?: (instanceId: string) => boolean;
  readCache?: () => Array<{ instanceId: string; snapshotJson: string; updatedAt: number }>;
  writeCache?: (instanceId: string, snapshotJson: string, updatedAt: number) => void;
  deleteCache?: (instanceId: string) => void;
  onChange?: (snapshot: UsageLimitsSnapshot) => void;
  onError?: (error: unknown, meta: { driverId: string; reason: string }) => void;
  now?: () => number;
}

function isLimitedExpired(
  limited: AccountUsageLimits["limited"] | undefined,
  nowMs: number,
): boolean {
  if (!limited?.resetsAt) return false;
  const resetMs = Date.parse(limited.resetsAt);
  return Number.isFinite(resetMs) && resetMs <= nowMs;
}

function isSameAccountLabel(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return true;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Merge a newly probed reading with the previous cached reading for the same instance.
 * Exported for direct unit testing of keep-last-good-reading and account-switch rules.
 */
export function mergeAccountReading(
  previous: AccountUsageLimits | undefined,
  incoming: AccountUsageLimits,
  nowMs: number = Date.now(),
): AccountUsageLimits {
  const activeLimited =
    previous?.limited && !isLimitedExpired(previous.limited, nowMs) ? previous.limited : undefined;

  if (incoming.unavailable?.reason === "probeFailed") {
    const canLendPrevious =
      previous &&
      previous.windows.length > 0 &&
      !previous.unavailable &&
      isSameAccountLabel(previous.accountLabel, incoming.accountLabel);

    if (canLendPrevious) {
      return {
        ...previous,
        displayName: incoming.displayName ?? previous.displayName,
        ...(activeLimited ? { limited: activeLimited } : {}),
        stale: true,
      };
    }

    return {
      ...incoming,
      ...(activeLimited ? { limited: activeLimited } : {}),
    };
  }

  // Successful read (or non-transient unavailable like unsupported / notSignedIn / limitedOnly).
  const nextLimited =
    incoming.limited && !isLimitedExpired(incoming.limited, nowMs)
      ? incoming.limited
      : activeLimited;

  return {
    ...incoming,
    ...(nextLimited ? { limited: nextLimited } : {}),
  };
}

export class UsageLimitsService {
  private readonly readers: Map<string, UsageLimitsReader>;
  private readonly listInstances: () => AcpAgentDescriptor[];
  private readonly getRecentlyUsedAgentIds: (sinceMs: number) => string[];
  private readonly isInstanceBusy: (instanceId: string) => boolean;
  private readonly readCache: () => Array<{
    instanceId: string;
    snapshotJson: string;
    updatedAt: number;
  }>;
  private readonly writeCache: (
    instanceId: string,
    snapshotJson: string,
    updatedAt: number,
  ) => void;
  private readonly deleteCache: (instanceId: string) => void;
  private readonly onChange?: (snapshot: UsageLimitsSnapshot) => void;
  private readonly onError?: (error: unknown, meta: { driverId: string; reason: string }) => void;
  private readonly now: () => number;

  private readonly accountsByInstance = new Map<string, AccountUsageLimits>();
  private readonly inFlight = new Map<string, Promise<AccountUsageLimits | null>>();
  private readonly pendingControllers = new Set<AbortController>();
  private refreshedAt = new Date(0).toISOString();
  private lastEmittedSnapshot: UsageLimitsSnapshot | null = null;
  private viewOpen = false;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private initialized = false;
  private disposed = false;

  constructor(options: UsageLimitsServiceOptions = {}) {
    const defaultReaders: Record<string, UsageLimitsReader> = {
      [claudeUsageReader.driverId]: claudeUsageReader,
      [codexUsageReader.driverId]: codexUsageReader,
      [antigravityUsageReader.driverId]: antigravityUsageReader,
    };
    const readerMap = options.readers ?? defaultReaders;
    this.readers = new Map(Object.entries(readerMap));
    this.listInstances = options.listInstances ?? (() => this.defaultInstances());
    this.getRecentlyUsedAgentIds = options.getRecentlyUsedAgentIds ?? getRecentlyUsedAgentIds;
    this.isInstanceBusy = options.isInstanceBusy ?? (() => false);
    this.readCache = options.readCache ?? listUsageLimitsCache;
    this.writeCache = options.writeCache ?? saveUsageLimitsCache;
    this.deleteCache = options.deleteCache ?? deleteUsageLimitsCache;
    this.onChange = options.onChange;
    this.onError = options.onError;
    this.now = options.now ?? Date.now;
  }

  private defaultInstances(): AcpAgentDescriptor[] {
    return listAgentInstanceDescriptors().filter((descriptor) =>
      V1_USAGE_DRIVER_IDS.has(descriptorDriverId(descriptor)),
    );
  }

  /**
   * Load cached snapshot synchronously from SQLite and schedule background refresh.
   */
  init(): void {
    if (this.initialized || this.disposed) return;
    this.initialized = true;

    const instances = this.listInstances();
    const byId = new Map(instances.map((item) => [item.id, item]));
    const nowMs = this.now();
    let latestUpdatedAt = 0;

    for (const row of this.readCache()) {
      if (!byId.has(row.instanceId)) {
        try {
          this.deleteCache(row.instanceId);
        } catch {
          // Ignore cache cleanup errors during init.
        }
        continue;
      }
      try {
        const parsed = JSON.parse(row.snapshotJson) as AccountUsageLimits;
        if (!parsed || typeof parsed !== "object" || !parsed.instanceId) continue;
        const cleaned = this.pruneExpiredLimited(parsed, nowMs);
        this.accountsByInstance.set(row.instanceId, cleaned);
        if (row.updatedAt > latestUpdatedAt) latestUpdatedAt = row.updatedAt;
      } catch {
        // Ignore corrupt cache row; background refresh will overwrite it.
      }
    }

    // Seed default limitedOnly rows for Antigravity instances not in cache yet.
    for (const instance of instances) {
      if (this.accountsByInstance.has(instance.id)) continue;
      if (descriptorDriverId(instance) === "antigravity-acp") {
        this.accountsByInstance.set(instance.id, {
          instanceId: instance.id,
          driverId: "antigravity-acp",
          displayName: instance.displayName,
          windows: [],
          unavailable: {
            reason: "limitedOnly",
            message: "Limits are only known when Antigravity reports a quota hit.",
          },
          checkedAt: new Date(nowMs).toISOString(),
        });
      }
    }

    this.refreshedAt =
      latestUpdatedAt > 0 ? new Date(latestUpdatedAt).toISOString() : new Date(nowMs).toISOString();
    this.lastEmittedSnapshot = this.buildSnapshot(instances);
    this.restartTimer();

    // Background startup refresh (non-blocking).
    void this.refresh();
  }

  private pruneExpiredLimited(account: AccountUsageLimits, nowMs: number): AccountUsageLimits {
    if (!account.limited || !isLimitedExpired(account.limited, nowMs)) return account;
    const { limited: _dropped, ...rest } = account;
    return rest;
  }

  private buildSnapshot(
    instances: AcpAgentDescriptor[] = this.listInstances(),
  ): UsageLimitsSnapshot {
    const nowMs = this.now();
    const order = new Map(instances.map((item, idx) => [item.id, idx]));
    const accounts: AccountUsageLimits[] = [];
    for (const instance of instances) {
      const existing = this.accountsByInstance.get(instance.id);
      if (!existing) continue;
      const cleaned = this.pruneExpiredLimited(existing, nowMs);
      if (cleaned !== existing) {
        this.accountsByInstance.set(instance.id, cleaned);
      }
      accounts.push({
        ...cleaned,
        displayName: instance.displayName ?? cleaned.displayName,
      });
    }
    accounts.sort((a, b) => (order.get(a.instanceId) ?? 0) - (order.get(b.instanceId) ?? 0));
    return {
      accounts,
      refreshedAt: this.refreshedAt,
    };
  }

  getSnapshot(): UsageLimitsSnapshot {
    if (!this.initialized) this.init();
    return this.buildSnapshot();
  }

  setViewOpen(open: boolean): void {
    if (this.disposed) return;
    const changed = this.viewOpen !== open;
    this.viewOpen = open;
    if (changed) {
      this.restartTimer();
      if (open) {
        const lastMs = Date.parse(this.refreshedAt);
        if (!Number.isFinite(lastMs) || this.now() - lastMs > 60_000) {
          void this.refresh();
        }
      }
    }
  }

  private restartTimer(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.disposed) return;
    const intervalMs = this.viewOpen ? VIEW_OPEN_REFRESH_MS : VIEW_CLOSED_REFRESH_MS;
    this.refreshTimer = setInterval(() => {
      if (this.viewOpen) {
        void this.refresh();
      } else {
        void this.refreshRecentInstances();
      }
    }, intervalMs);
    this.refreshTimer.unref?.();
  }

  private async refreshRecentInstances(): Promise<void> {
    const cutoff = this.now() - RECENT_INSTANCE_WINDOW_MS;
    let recentIds: Set<string>;
    try {
      recentIds = new Set(this.getRecentlyUsedAgentIds(cutoff));
    } catch {
      recentIds = new Set();
    }
    const targets = this.listInstances().filter((instance) => recentIds.has(instance.id));
    if (targets.length === 0) return;
    await this.refreshInstances(targets);
  }

  /**
   * Reconcile instance changes (disabled or deleted instances are removed from
   * memory and SQLite cache; new instances are probed).
   */
  onInstancesChanged(): void {
    if (this.disposed) return;
    const instances = this.listInstances();
    const activeIds = new Set(instances.map((item) => item.id));
    let removed = false;
    for (const id of this.accountsByInstance.keys()) {
      if (!activeIds.has(id)) {
        this.accountsByInstance.delete(id);
        try {
          this.deleteCache(id);
        } catch {
          // Ignore delete errors.
        }
        removed = true;
      }
    }
    if (removed) {
      this.refreshedAt = new Date(this.now()).toISOString();
      this.emitIfChanged(instances);
    }
    const missing = instances.filter((instance) => !this.accountsByInstance.has(instance.id));
    if (missing.length > 0) {
      void this.refreshInstances(missing);
    }
  }

  async refresh(instanceId?: string): Promise<void> {
    if (this.disposed) return;
    if (!this.initialized) this.init();
    const instances = this.listInstances();
    const targets = instanceId ? instances.filter((item) => item.id === instanceId) : instances;
    await this.refreshInstances(targets);
  }

  private async refreshInstances(targets: AcpAgentDescriptor[]): Promise<void> {
    if (this.disposed || targets.length === 0) return;
    const queue = [...targets];
    const results: Promise<void>[] = [];
    const workerCount = Math.min(MAX_CONCURRENT_READS, queue.length);
    for (let i = 0; i < workerCount; i += 1) {
      results.push(
        (async () => {
          while (!this.disposed && queue.length > 0) {
            const next = queue.shift();
            if (!next) break;
            await this.readSingleInstance(next);
          }
        })(),
      );
    }
    await Promise.all(results);
  }

  private readSingleInstance(instance: AcpAgentDescriptor): Promise<AccountUsageLimits | null> {
    const existing = this.inFlight.get(instance.id);
    if (existing) return existing;

    const promise = (async (): Promise<AccountUsageLimits | null> => {
      if (this.disposed) return null;
      // Never probe an instance while a prompt turn is active on it.
      if (this.isInstanceBusy(instance.id)) return null;

      const driverId = descriptorDriverId(instance);
      const reader = this.readers.get(driverId);
      if (!reader) return null;

      const controller = new AbortController();
      this.pendingControllers.add(controller);
      try {
        const raw = await reader.read(instance, controller.signal);
        if (this.disposed) return null;

        const nowMs = this.now();
        const previous = this.accountsByInstance.get(instance.id);
        const merged = mergeAccountReading(previous, raw, nowMs);
        this.accountsByInstance.set(instance.id, merged);

        if (raw.unavailable?.reason === "probeFailed") {
          this.onError?.(new Error(raw.unavailable.message ?? "Usage probe failed"), {
            driverId,
            reason: raw.unavailable.reason,
          });
        }

        this.persistAccount(merged, nowMs);
        this.refreshedAt = new Date(nowMs).toISOString();
        this.emitIfChanged();
        return merged;
      } catch (error) {
        if (this.disposed) return null;
        this.onError?.(error, { driverId, reason: "probeFailed" });
        const nowMs = this.now();
        const previous = this.accountsByInstance.get(instance.id);
        const fallback = mergeAccountReading(
          previous,
          {
            instanceId: instance.id,
            driverId,
            displayName: instance.displayName,
            windows: [],
            unavailable: {
              reason: "probeFailed",
              message: error instanceof Error ? error.message : "Failed to read usage limits.",
            },
            checkedAt: new Date(nowMs).toISOString(),
          },
          nowMs,
        );
        this.accountsByInstance.set(instance.id, fallback);
        this.persistAccount(fallback, nowMs);
        this.refreshedAt = new Date(nowMs).toISOString();
        this.emitIfChanged();
        return fallback;
      } finally {
        this.pendingControllers.delete(controller);
      }
    })();

    // Cleared from outside the read: if the body settled before its first
    // await (a reader that throws synchronously), `promise` would not be
    // assigned yet inside it. Only this read's own entry is removed.
    this.inFlight.set(instance.id, promise);
    void promise
      .finally(() => {
        if (this.inFlight.get(instance.id) === promise) this.inFlight.delete(instance.id);
      })
      .catch(() => {});
    return promise;
  }

  /**
   * Mark an instance as having hit a quota/rate limit during a turn.
   * For Claude and Codex, triggers an immediate re-read once the turn is idle.
   */
  markLimited(instanceId: string, info: { since?: string; resetsAt?: string }): void {
    if (this.disposed) return;
    if (!this.initialized) this.init();
    const instances = this.listInstances();
    const instance = instances.find((item) => item.id === instanceId);
    if (!instance) return;

    const driverId = descriptorDriverId(instance);
    const nowMs = this.now();
    const since = info.since ?? new Date(nowMs).toISOString();
    const existing = this.accountsByInstance.get(instanceId);
    const updated: AccountUsageLimits = existing
      ? {
          ...existing,
          limited: {
            since,
            ...(info.resetsAt ? { resetsAt: info.resetsAt } : {}),
          },
        }
      : {
          instanceId,
          driverId,
          displayName: instance.displayName,
          windows: [],
          ...(driverId === "antigravity-acp"
            ? {
                unavailable: {
                  reason: "limitedOnly" as const,
                  message: "Limits are only known when Antigravity reports a quota hit.",
                },
              }
            : {}),
          limited: {
            since,
            ...(info.resetsAt ? { resetsAt: info.resetsAt } : {}),
          },
          checkedAt: since,
        };

    this.accountsByInstance.set(instanceId, updated);
    this.persistAccount(updated, nowMs);
    this.refreshedAt = new Date(nowMs).toISOString();
    this.emitIfChanged(instances);

    if (driverId === "claude-agent-acp" || driverId === "codex-acp") {
      void this.refresh(instanceId);
    }
  }

  /**
   * Clear an active `limited` flag when a subsequent turn succeeds on that instance.
   */
  markTurnSucceeded(instanceId: string): void {
    if (this.disposed) return;
    const existing = this.accountsByInstance.get(instanceId);
    if (!existing?.limited) return;
    const { limited: _cleared, ...rest } = existing;
    const nowMs = this.now();
    this.accountsByInstance.set(instanceId, rest);
    this.persistAccount(rest, nowMs);
    this.refreshedAt = new Date(nowMs).toISOString();
    this.emitIfChanged();
  }

  private persistAccount(account: AccountUsageLimits, updatedAtMs: number): void {
    try {
      this.writeCache(account.instanceId, JSON.stringify(account), updatedAtMs);
    } catch {
      // Cache persistence is best-effort; in-memory snapshot remains authoritative.
    }
  }

  private emitIfChanged(instances?: AcpAgentDescriptor[]): void {
    const next = this.buildSnapshot(instances);
    if (
      this.lastEmittedSnapshot &&
      isDeepStrictEqual(this.lastEmittedSnapshot.accounts, next.accounts)
    ) {
      return;
    }
    this.lastEmittedSnapshot = next;
    this.onChange?.(next);
  }

  dispose(): void {
    this.disposed = true;
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    for (const controller of this.pendingControllers) {
      controller.abort(new Error("UsageLimitsService disposed"));
    }
    this.pendingControllers.clear();
  }
}
