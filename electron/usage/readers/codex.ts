import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import type { AcpAgentDescriptor } from "../../../contracts/acp.ts";
import type {
  AccountUsageLimits,
  UsageWindow,
  UsageWindowKind,
} from "../../../contracts/usage-limits.ts";
import { buildInstanceSpawnEnv, findExecutableOnPath } from "../../agents/registry.ts";
import { spawnProviderProcess, terminateProviderProcess } from "../../provider-processes.ts";
import { shellPathReady } from "../../shell-path.ts";
import {
  buildUnavailableLimits,
  clampPercent,
  createProbeTimeoutSignal,
  formatPlanLabel,
  instanceDriverId,
  toIsoTimestamp,
} from "./types.ts";

export interface CodexRateLimitWindowPayload {
  usedPercent?: number;
  resetsAt?: number | null;
  windowDurationMins?: number | null;
}

export interface CodexSpendControlLimitPayload {
  limit?: string;
  used?: string;
  remainingPercent?: number;
  resetsAt?: number;
}

export interface CodexRateLimitSnapshotPayload {
  limitId?: string | null;
  limitName?: string | null;
  normalModelSlug?: string | null;
  planType?: string | null;
  primary?: CodexRateLimitWindowPayload | null;
  secondary?: CodexRateLimitWindowPayload | null;
  credits?: {
    balance?: string | null;
    hasCredits?: boolean;
    unlimited?: boolean;
  } | null;
  individualLimit?: CodexSpendControlLimitPayload | null;
  spendControlReached?: boolean | null;
  rateLimitReachedType?: string | null;
}

export interface CodexRateLimitsReadResponsePayload {
  accountId?: string | null;
  ordinaryUsageAllowed?: boolean | null;
  rateLimits?: CodexRateLimitSnapshotPayload | null;
  rateLimitsByLimitId?: Record<string, CodexRateLimitSnapshotPayload> | null;
}

export interface CodexAccountPayload {
  type?: string;
  email?: string | null;
  planType?: string | null;
  workspaceName?: string | null;
}

export interface CodexAccountReadResponsePayload {
  account?: CodexAccountPayload | null;
  requiresOpenaiAuth?: boolean;
}

export interface CodexConversionMeta {
  instanceId: string;
  driverId: string;
  displayName?: string;
  account?: CodexAccountReadResponsePayload | null;
  checkedAt?: string;
}

function mergeWindow(
  prev: CodexRateLimitWindowPayload | null | undefined,
  next: CodexRateLimitWindowPayload | null | undefined,
): CodexRateLimitWindowPayload | null {
  if (next === null) return null;
  if (!next) return prev ?? null;
  return {
    usedPercent: typeof next.usedPercent === "number" ? next.usedPercent : prev?.usedPercent,
    resetsAt: next.resetsAt !== undefined ? next.resetsAt : (prev?.resetsAt ?? null),
    windowDurationMins:
      next.windowDurationMins !== undefined
        ? next.windowDurationMins
        : (prev?.windowDurationMins ?? null),
  };
}

/**
 * Merge a sparse Codex rate-limit update into the previous snapshot field by field.
 */
export function mergeCodexRateLimits(
  previous: CodexRateLimitSnapshotPayload | null | undefined,
  incoming: CodexRateLimitSnapshotPayload | null | undefined,
): CodexRateLimitSnapshotPayload | null {
  if (!incoming) return previous ?? null;
  if (!previous) return { ...incoming };
  // Never merge a non-codex model bucket over the main codex snapshot.
  if (incoming.limitId && incoming.limitId !== "codex") {
    return previous;
  }
  return {
    ...previous,
    ...incoming,
    limitId: incoming.limitId !== undefined ? incoming.limitId : previous.limitId,
    limitName: incoming.limitName !== undefined ? incoming.limitName : previous.limitName,
    planType: incoming.planType !== undefined ? incoming.planType : previous.planType,
    primary: mergeWindow(previous.primary, incoming.primary),
    secondary: mergeWindow(previous.secondary, incoming.secondary),
    credits: incoming.credits !== undefined ? incoming.credits : previous.credits,
    individualLimit:
      incoming.individualLimit !== undefined ? incoming.individualLimit : previous.individualLimit,
  };
}

function deriveCodexWindowMeta(
  slot: "primary" | "secondary",
  durationMins: number | null | undefined,
  planType: string | null | undefined,
): { kind: UsageWindowKind; label: string; windowDurationMins?: number } {
  if (typeof durationMins === "number" && Number.isFinite(durationMins) && durationMins > 0) {
    if (durationMins >= 43_200) {
      return { kind: "monthly", label: "Monthly", windowDurationMins: durationMins };
    }
    if (durationMins >= 10_080) {
      return { kind: "weekly", label: "Weekly", windowDurationMins: durationMins };
    }
    return { kind: "session", label: "Session", windowDurationMins: durationMins };
  }

  const normalizedPlan = planType?.toLowerCase();
  if (normalizedPlan === "free" || normalizedPlan === "go") {
    if (slot === "primary") {
      return { kind: "monthly", label: "Monthly" };
    }
    return { kind: "other", label: "Secondary" };
  }

  if (slot === "primary") {
    return { kind: "session", label: "Session", windowDurationMins: 300 };
  }
  return { kind: "weekly", label: "Weekly", windowDurationMins: 10_080 };
}

function pickCodexSnapshot(
  response: CodexRateLimitsReadResponsePayload,
): CodexRateLimitSnapshotPayload | null {
  const byId = response.rateLimitsByLimitId?.codex;
  if (byId && (!byId.limitId || byId.limitId === "codex")) return byId;
  const direct = response.rateLimits;
  if (direct && (!direct.limitId || direct.limitId === "codex")) return direct;
  return null;
}

/**
 * Pure conversion from Codex `account/rateLimits/read` (+ optional `account/read`)
 * to normalized AccountUsageLimits.
 */
export function codexRateLimitsToLimits(
  response: CodexRateLimitsReadResponsePayload,
  meta: CodexConversionMeta,
): AccountUsageLimits {
  const checkedAt = meta.checkedAt ?? new Date().toISOString();
  const account = meta.account?.account ?? null;
  const snapshot = pickCodexSnapshot(response);
  const plan = formatPlanLabel(snapshot?.planType ?? account?.planType);
  const accountLabel = account?.email || account?.workspaceName || undefined;

  if (account?.type === "apiKey" || account?.type === "amazonBedrock" || account?.type === "gcp") {
    return buildUnavailableLimits(
      { id: meta.instanceId, driverId: meta.driverId, displayName: meta.displayName ?? "" },
      "unsupported",
      {
        message: "Limits not reported for API-key sign-in.",
        accountLabel,
        plan,
        checkedAt,
      },
    );
  }

  if (meta.account && meta.account.requiresOpenaiAuth && !account) {
    return buildUnavailableLimits(
      { id: meta.instanceId, driverId: meta.driverId, displayName: meta.displayName ?? "" },
      "notSignedIn",
      {
        message: "Run `codex login` to view usage limits.",
        checkedAt,
      },
    );
  }

  const windows: UsageWindow[] = [];
  const planType = snapshot?.planType ?? account?.planType;

  const addSlot = (
    slot: "primary" | "secondary",
    raw: CodexRateLimitWindowPayload | null | undefined,
  ) => {
    if (!raw || typeof raw.usedPercent !== "number" || !Number.isFinite(raw.usedPercent)) return;
    const derived = deriveCodexWindowMeta(slot, raw.windowDurationMins, planType);
    const resetsAt = toIsoTimestamp(raw.resetsAt);
    windows.push({
      id: slot,
      kind: derived.kind,
      label: derived.label,
      usedPercent: clampPercent(raw.usedPercent),
      ...(resetsAt ? { resetsAt } : {}),
      ...(derived.windowDurationMins !== undefined
        ? { windowDurationMins: derived.windowDurationMins }
        : {}),
    });
  };

  if (snapshot) {
    addSlot("primary", snapshot.primary);
    addSlot("secondary", snapshot.secondary);

    if (
      snapshot.individualLimit &&
      typeof snapshot.individualLimit.remainingPercent === "number" &&
      Number.isFinite(snapshot.individualLimit.remainingPercent)
    ) {
      const resetsAt = toIsoTimestamp(snapshot.individualLimit.resetsAt);
      windows.push({
        id: "individual",
        kind: "monthly",
        label: "Monthly credit limit",
        usedPercent: clampPercent(100 - snapshot.individualLimit.remainingPercent),
        ...(resetsAt ? { resetsAt } : {}),
      });
    }
  }

  return {
    instanceId: meta.instanceId,
    driverId: meta.driverId,
    ...(meta.displayName ? { displayName: meta.displayName } : {}),
    ...(accountLabel ? { accountLabel } : {}),
    ...(plan ? { plan } : {}),
    windows,
    checkedAt,
  };
}

const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

function parse12Or24Hour(
  hourStr: string,
  minStr: string,
  meridiem?: string,
): [number, number] | null {
  let hour = Number.parseInt(hourStr, 10);
  const minute = Number.parseInt(minStr, 10);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute < 0 || minute > 59) {
    return null;
  }
  if (meridiem) {
    const upper = meridiem.toUpperCase();
    if (hour < 1 || hour > 12) return null;
    if (upper === "PM" && hour !== 12) hour += 12;
    if (upper === "AM" && hour === 12) hour = 0;
  } else if (hour < 0 || hour > 23) {
    return null;
  }
  return [hour, minute];
}

/**
 * Extract a reset timestamp from Codex limit messages, e.g.:
 * - "Try again at 3:37 PM."
 * - "try again at Nov 11th, 2026 3:37 PM."
 * - "try again at Nov 11, 2026, 15:37."
 * Returns ISO 8601 in UTC, interpreting wall-clock times in local time zone.
 */
export function codexMessageResetAt(
  message: string,
  nowMs: number = Date.now(),
): string | undefined {
  if (!message) return undefined;

  // 1. Dated form: "try again at Nov 11th, 2026 3:37 PM" (or "11 Nov 2026 15:37")
  const datedMatch = message.match(
    /try again\s+(?:at|on)\s+([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?:,|\s+at)?\s+(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i,
  );
  if (datedMatch) {
    const month = MONTHS[datedMatch[1]!.toLowerCase()];
    const day = Number.parseInt(datedMatch[2]!, 10);
    const year = Number.parseInt(datedMatch[3]!, 10);
    const hm = parse12Or24Hour(datedMatch[4]!, datedMatch[5]!, datedMatch[6]);
    if (month !== undefined && hm) {
      const candidate = new Date(year, month, day, hm[0], hm[1], 0, 0);
      if (!Number.isNaN(candidate.getTime())) {
        return candidate.toISOString();
      }
    }
  }

  // 2. Time-only form: "Try again at 3:37 PM." or "try again at 15:37."
  const timeMatch = message.match(/try again\s+(?:at\s+)?(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i);
  if (timeMatch) {
    const hm = parse12Or24Hour(timeMatch[1]!, timeMatch[2]!, timeMatch[3]);
    if (hm) {
      const now = new Date(nowMs);
      const candidate = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        hm[0],
        hm[1],
        0,
        0,
      );
      // If the wall-clock time is already more than 1 minute in the past, it refers to tomorrow.
      if (candidate.getTime() < nowMs - 60_000) {
        candidate.setDate(candidate.getDate() + 1);
      }
      return candidate.toISOString();
    }
  }

  return undefined;
}

/**
 * Map Codex spawn/RPC errors to readable messages.
 */
export function codexRateLimitsFailureMessage(error: {
  code?: number | string;
  exitCode?: number | null;
  message?: string;
}): string {
  if (typeof error.code === "number") {
    if (error.code === -32601) {
      return "Your Codex CLI version does not support account/rateLimits/read. Update Codex CLI to view limits.";
    }
    if (error.code === -32000 || error.code === 401) {
      return "Codex session is not authenticated. Run `codex login` to sign in.";
    }
    if (error.code === 429) {
      return "Codex rate limit endpoint is temporarily busy. Try again shortly.";
    }
    return `Codex returned JSON-RPC error ${error.code}${error.message ? `: ${error.message}` : ""}.`;
  }
  if (error.code === "ENOENT") {
    return "Codex CLI (`codex`) was not found on PATH.";
  }
  if (typeof error.exitCode === "number" && error.exitCode !== 0) {
    const detail = error.message?.trim();
    return detail
      ? `Codex exited with code ${error.exitCode}: ${detail}`
      : `Codex exited with code ${error.exitCode} while reading limits.`;
  }
  return error.message?.trim() || "Failed to read Codex usage limits.";
}

interface JsonRpcResponse {
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string };
}

function isCodexAuthError(message: string, code?: number): boolean {
  if (code === 401) return true;
  return /not logged in|authentication required|sign in|unauthorized|login/i.test(message);
}

/**
 * Passive Codex usage probe: spawns `codex app-server` with the instance's
 * isolated `CODEX_HOME`, invokes `initialize`, `account/rateLimits/read`, and
 * `account/read`, then terminates the child process.
 */
export async function readCodexUsageLimits(
  instance: AcpAgentDescriptor,
  externalSignal: AbortSignal,
): Promise<AccountUsageLimits> {
  const driverId = instanceDriverId(instance);
  await shellPathReady();

  const codexBin = findExecutableOnPath("codex");
  if (!codexBin) {
    return buildUnavailableLimits(instance, "notSignedIn", {
      message: instance.installHint ?? "Install the Codex CLI to view usage limits.",
    });
  }

  const env = buildInstanceSpawnEnv(instance);
  const { signal, cleanup } = createProbeTimeoutSignal(externalSignal);

  let child: ReturnType<typeof spawnProviderProcess> | null = null;
  let stderrText = "";

  try {
    child = spawnProviderProcess(codexBin, ["app-server"], { cwd: tmpdir(), env });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrText = (stderrText + chunk.toString("utf8")).slice(-2000);
    });

    const result = await new Promise<AccountUsageLimits>((resolve, reject) => {
      if (!child) return reject(new Error("Codex app-server did not start"));
      let settled = false;
      let rateLimitsPayload: CodexRateLimitsReadResponsePayload | null = null;
      let accountPayload: CodexAccountReadResponsePayload | null = null;
      let rateLimitsError: { code?: number; message?: string } | null = null;
      let gotRateLimits = false;
      let gotAccount = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        rl.close();
        fn();
      };

      const maybeComplete = () => {
        if (!gotRateLimits || !gotAccount) return;
        if (rateLimitsError) {
          const msg = codexRateLimitsFailureMessage(rateLimitsError);
          if (accountPayload?.account?.type === "apiKey") {
            finish(() =>
              resolve(
                buildUnavailableLimits(instance, "unsupported", {
                  message: "Limits not reported for API-key sign-in.",
                }),
              ),
            );
            return;
          }
          if (
            (accountPayload?.requiresOpenaiAuth && !accountPayload.account) ||
            isCodexAuthError(rateLimitsError.message ?? "", rateLimitsError.code)
          ) {
            finish(() =>
              resolve(
                buildUnavailableLimits(instance, "notSignedIn", {
                  message: instance.authHint ?? msg,
                }),
              ),
            );
            return;
          }
          finish(() =>
            resolve(
              buildUnavailableLimits(instance, "probeFailed", {
                message: msg,
              }),
            ),
          );
          return;
        }
        finish(() =>
          resolve(
            codexRateLimitsToLimits(rateLimitsPayload ?? {}, {
              instanceId: instance.id,
              driverId,
              displayName: instance.displayName,
              account: accountPayload,
            }),
          ),
        );
      };

      const onAbort = () => {
        finish(() =>
          reject(
            signal.reason instanceof Error ? signal.reason : new Error("Codex usage probe aborted"),
          ),
        );
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });

      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        let msg: JsonRpcResponse;
        try {
          msg = JSON.parse(line) as JsonRpcResponse;
        } catch {
          return;
        }
        if (msg.id === 1) {
          if (msg.error) {
            finish(() =>
              resolve(
                buildUnavailableLimits(instance, "probeFailed", {
                  message: codexRateLimitsFailureMessage(msg.error!),
                }),
              ),
            );
            return;
          }
          if (child && !child.killed) {
            child.stdin.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "account/rateLimits/read",
                params: {},
              })}\n`,
            );
            child.stdin.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "account/read",
                params: {},
              })}\n`,
            );
          }
          return;
        }
        if (msg.id === 2) {
          gotRateLimits = true;
          if (msg.error) {
            rateLimitsError = msg.error;
          } else {
            rateLimitsPayload = (msg.result ?? {}) as CodexRateLimitsReadResponsePayload;
          }
          maybeComplete();
          return;
        }
        if (msg.id === 3) {
          gotAccount = true;
          if (!msg.error) {
            accountPayload = (msg.result ?? {}) as CodexAccountReadResponsePayload;
          }
          maybeComplete();
        }
      });

      child.once("error", (err) => {
        const nodeErr = err as NodeJS.ErrnoException;
        finish(() =>
          resolve(
            buildUnavailableLimits(
              instance,
              nodeErr.code === "ENOENT" ? "notSignedIn" : "probeFailed",
              {
                message: codexRateLimitsFailureMessage({
                  code: nodeErr.code,
                  message: err.message,
                }),
              },
            ),
          ),
        );
      });

      child.once("exit", (code) => {
        finish(() =>
          resolve(
            buildUnavailableLimits(
              instance,
              isCodexAuthError(stderrText) ? "notSignedIn" : "probeFailed",
              {
                message: codexRateLimitsFailureMessage({
                  exitCode: code,
                  message: stderrText.trim() || undefined,
                }),
              },
            ),
          ),
        );
      });

      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "pipper", version: "0.0.25" },
            capabilities: {},
          },
        })}\n`,
      );
    });

    return result;
  } finally {
    cleanup();
    if (child) {
      await terminateProviderProcess(child).catch(() => {});
    }
  }
}

export const codexUsageReader = {
  driverId: "codex-acp",
  read: readCodexUsageLimits,
};
