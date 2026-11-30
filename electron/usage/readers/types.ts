import type { AcpAgentDescriptor } from "../../../contracts/acp.ts";
import type {
  AccountUsageLimits,
  UsageUnavailableReason,
} from "../../../contracts/usage-limits.ts";
import { descriptorDriverId } from "../../agents/registry.ts";

/** Hard timeout per usage probe. */
export const USAGE_READ_TIMEOUT_MS = 10_000;

export interface UsageLimitsReader {
  driverId: string;
  read(instance: AcpAgentDescriptor, signal: AbortSignal): Promise<AccountUsageLimits>;
}

/** Clamp a percentage to 0–100; returns 0 when non-finite. */
export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/** Normalize an ISO string or unix timestamp (seconds or ms) into ISO 8601. */
export function toIsoTimestamp(value: string | number | null | undefined): string | undefined {
  if (value == null) return undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return undefined;
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

/** Build a standardized unavailable AccountUsageLimits response. */
export function buildUnavailableLimits(
  instance: Pick<AcpAgentDescriptor, "id" | "driverId" | "displayName">,
  reason: UsageUnavailableReason,
  options: {
    message?: string;
    accountLabel?: string;
    plan?: string;
    checkedAt?: string;
  } = {},
): AccountUsageLimits {
  return {
    instanceId: instance.id,
    driverId: instance.driverId ?? instance.id,
    displayName: instance.displayName,
    ...(options.accountLabel ? { accountLabel: options.accountLabel } : {}),
    ...(options.plan ? { plan: options.plan } : {}),
    windows: [],
    unavailable: {
      reason,
      ...(options.message ? { message: options.message } : {}),
    },
    checkedAt: options.checkedAt ?? new Date().toISOString(),
  };
}

/** Combine an optional external AbortSignal with a hard read timeout. */
export function createProbeTimeoutSignal(
  externalSignal?: AbortSignal,
  timeoutMs: number = USAGE_READ_TIMEOUT_MS,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) {
    controller.abort(externalSignal.reason);
  } else {
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    controller.abort(new Error(`Usage probe timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  timer.unref?.();
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

export function formatPlanLabel(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "unknown") return undefined;
  if (/^claude\s+/i.test(trimmed)) {
    return trimmed.replace(/^claude\s+/i, "");
  }
  return trimmed
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

export function instanceDriverId(instance: AcpAgentDescriptor): string {
  return descriptorDriverId(instance);
}
