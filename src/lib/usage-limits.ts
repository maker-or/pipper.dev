import type {
  AccountUsageLimits,
  UsageWindow,
  UsageWindowKind,
} from "../../contracts/usage-limits.ts";

export const USAGE_TAB_VALUE = "__usage__";

export type PaceState = "ahead" | "on_pace" | "under";

export interface PooledSegment {
  instanceId: string;
  accountTitle: string;
  accountLabel?: string;
  plan?: string;
  usedPercent: number;
  remainingPercent: number;
  resetsAt?: string;
  windowDurationMins?: number;
  checkedAt: string;
  stale?: boolean;
  limited?: AccountUsageLimits["limited"];
}

export interface PooledWindow {
  driverId: string;
  windowId: string;
  kind: UsageWindowKind;
  label: string;
  /** Equal-weight average remaining percentage across all accounts in the pool (0–100). */
  pooledRemainingPercent: number;
  segments: PooledSegment[];
  /** Representative reset time (earliest upcoming reset across segments). */
  resetsAt?: string;
  windowDurationMins?: number;
}

export interface DriverUsageGroup {
  driverId: string;
  displayName: string;
  accounts: AccountUsageLimits[];
  pooledWindows: PooledWindow[];
  unavailableAccounts: AccountUsageLimits[];
}

export const USAGE_DRIVER_ORDER = ["claude-agent-acp", "antigravity-acp", "codex-acp"];

const DRIVER_DISPLAY_NAMES: Record<string, string> = {
  "claude-agent-acp": "Claude",
  "codex-acp": "Codex",
  "antigravity-acp": "Antigravity",
};

export function driverDisplayName(driverId: string): string {
  return DRIVER_DISPLAY_NAMES[driverId] ?? driverId;
}

/** Theme token for a provider's meter fill. Falls back to the primary accent. */
export function driverAccentToken(driverId: string): string {
  switch (driverId) {
    case "claude-agent-acp":
      return "var(--usage-accent-claude)";
    case "codex-acp":
      return "var(--usage-accent-codex)";
    case "antigravity-acp":
      return "var(--usage-accent-antigravity)";
    default:
      return "var(--primary)";
  }
}

/** Workspace state tone for a pace reading. Ahead of pace is the warning tone. */
export function paceTone(state: PaceState): "neutral" | "action" | "ready" {
  switch (state) {
    case "ahead":
      return "action";
    case "under":
      return "ready";
    case "on_pace":
      return "neutral";
  }
}

export function paceLabel(state: PaceState): string {
  switch (state) {
    case "ahead":
      return "Ahead of pace";
    case "under":
      return "Under pace";
    case "on_pace":
      return "On pace";
  }
}

export function paceDescription(state: PaceState): string {
  switch (state) {
    case "ahead":
      return "Spending faster than even pace for this window";
    case "under":
      return "More quota remaining than time left in this window";
    case "on_pace":
      return "Quota usage aligns closely with remaining window time";
  }
}

/** Pace is only shown when the window's length and reset time are both known. */
export function paceStateFor(
  remainingPercent: number,
  timeLeftPercent: number | null,
): PaceState | null {
  return timeLeftPercent === null ? null : paceOf(remainingPercent, timeLeftPercent);
}

/** Remaining % (0–100, rounded integer) from consumed %. */
export function remainingPercentOf(usedPercent: number): number {
  if (!Number.isFinite(usedPercent)) return 0;
  return Math.min(100, Math.max(0, Math.round(100 - usedPercent)));
}

/**
 * Fraction (0–100) of the limit window still remaining in wall-clock time.
 * Returns null if `resetsAt` or `windowDurationMins` is missing or invalid.
 */
export function paceRemainingPercent(
  resetsAt: string | undefined,
  windowDurationMins: number | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!resetsAt || !windowDurationMins || windowDurationMins <= 0) return null;
  const resetMs = Date.parse(resetsAt);
  if (!Number.isFinite(resetMs)) return null;
  const durationMs = windowDurationMins * 60_000;
  const raw = ((resetMs - nowMs) / durationMs) * 100;
  return Math.min(100, Math.max(0, raw));
}

/**
 * Compare remaining quota % against remaining window time %:
 * - "ahead": spending faster than even pace (`remaining < timeLeft - 5`)
 * - "under": spending slower than even pace (`remaining > timeLeft + 5`)
 * - "on_pace": within +/-5 percentage points
 */
export function paceOf(remainingPercent: number, timeLeftPercent: number): PaceState {
  if (remainingPercent < timeLeftPercent - 5) return "ahead";
  if (remainingPercent > timeLeftPercent + 5) return "under";
  return "on_pace";
}

/**
 * Pool windows sharing `(driverId, window.id)` across accounts.
 * A pool's % left is the equal-weight average of its members' % left.
 */
export function poolDriverWindows(accounts: readonly AccountUsageLimits[]): PooledWindow[] {
  const buckets = new Map<
    string,
    {
      window: UsageWindow;
      driverId: string;
      segments: PooledSegment[];
    }
  >();

  for (const account of accounts) {
    if (account.unavailable && account.windows.length === 0) continue;
    const accountTitle = account.displayName || account.accountLabel || account.instanceId;
    for (const win of account.windows) {
      let bucket = buckets.get(win.id);
      if (!bucket) {
        bucket = { window: win, driverId: account.driverId, segments: [] };
        buckets.set(win.id, bucket);
      }
      bucket.segments.push({
        instanceId: account.instanceId,
        accountTitle,
        accountLabel: account.accountLabel,
        plan: account.plan,
        usedPercent: win.usedPercent,
        remainingPercent: remainingPercentOf(win.usedPercent),
        resetsAt: win.resetsAt,
        windowDurationMins: win.windowDurationMins,
        checkedAt: account.checkedAt,
        stale: account.stale,
        limited: account.limited,
      });
    }
  }

  const pooled: PooledWindow[] = [];
  for (const [windowId, bucket] of buckets) {
    const count = bucket.segments.length;
    if (count === 0) continue;
    const sumRemaining = bucket.segments.reduce((acc, seg) => acc + seg.remainingPercent, 0);
    const pooledRemainingPercent = Math.round(sumRemaining / count);

    const resetTimes = bucket.segments
      .map((seg) => (seg.resetsAt ? Date.parse(seg.resetsAt) : NaN))
      .filter((ms) => Number.isFinite(ms))
      .sort((a, b) => a - b);
    const resetsAt = resetTimes.length > 0 ? new Date(resetTimes[0]!).toISOString() : undefined;

    const durationMins = bucket.segments.find((seg) => seg.windowDurationMins)?.windowDurationMins;

    pooled.push({
      driverId: bucket.driverId,
      windowId,
      kind: bucket.window.kind,
      label: bucket.window.label,
      pooledRemainingPercent,
      segments: bucket.segments,
      resetsAt,
      windowDurationMins: durationMins,
    });
  }

  return pooled;
}

/** Group accounts by driver in canonical display order. */
export function groupAccountsByDriver(accounts: readonly AccountUsageLimits[]): DriverUsageGroup[] {
  const byDriver = new Map<string, AccountUsageLimits[]>();
  for (const account of accounts) {
    const list = byDriver.get(account.driverId) ?? [];
    list.push(account);
    byDriver.set(account.driverId, list);
  }

  const driverIds = [...byDriver.keys()].sort((a, b) => {
    const idxA = USAGE_DRIVER_ORDER.indexOf(a);
    const idxB = USAGE_DRIVER_ORDER.indexOf(b);
    const rankA = idxA === -1 ? Number.MAX_SAFE_INTEGER : idxA;
    const rankB = idxB === -1 ? Number.MAX_SAFE_INTEGER : idxB;
    return rankA !== rankB ? rankA - rankB : a.localeCompare(b);
  });

  return driverIds.map((driverId) => {
    const driverAccounts = byDriver.get(driverId) ?? [];
    return {
      driverId,
      displayName: driverDisplayName(driverId),
      accounts: driverAccounts,
      pooledWindows: poolDriverWindows(driverAccounts),
      unavailableAccounts: driverAccounts.filter(
        (account) => Boolean(account.unavailable) && account.windows.length === 0,
      ),
    };
  });
}

/** True when any window or active limit has a `resetsAt` in the past (clock skew / rollover). */
export function hasPastResetTimestamp(
  accounts: readonly AccountUsageLimits[],
  nowMs: number = Date.now(),
): boolean {
  for (const account of accounts) {
    if (account.limited?.resetsAt && Date.parse(account.limited.resetsAt) <= nowMs) {
      return true;
    }
    for (const win of account.windows) {
      if (win.resetsAt && Date.parse(win.resetsAt) <= nowMs) {
        return true;
      }
    }
  }
  return false;
}

/** Format a reset timestamp as "resets in 2h 14m", "resets soon", or "resetting…". */
export function formatResetCountdown(
  resetsAt: string | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (!resetsAt) return null;
  const resetMs = Date.parse(resetsAt);
  if (!Number.isFinite(resetMs)) return null;
  const deltaMs = resetMs - nowMs;
  if (deltaMs <= 0) return "resetting…";
  const totalMins = Math.round(deltaMs / 60_000);
  if (totalMins < 1) return "resets soon";
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const restHours = hours % 24;
    return `resets in ${days}d${restHours ? ` ${restHours}h` : ""}`;
  }
  if (hours > 0) return `resets in ${hours}h${mins ? ` ${mins}m` : ""}`;
  return `resets in ${mins}m`;
}

/** Format "Updated 14m ago" / "Updated just now". */
export function formatUpdatedAgo(
  isoTimestamp: string | undefined,
  nowMs: number = Date.now(),
): string {
  if (!isoTimestamp) return "Not updated yet";
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms) || ms <= 0) return "Not updated yet";
  const deltaMins = Math.max(0, Math.floor((nowMs - ms) / 60_000));
  if (deltaMins < 1) return "Updated just now";
  if (deltaMins < 60) return `Updated ${deltaMins}m ago`;
  const hours = Math.floor(deltaMins / 60);
  if (hours < 24) return `Updated ${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `Updated ${days}d ago`;
}

export function formatExactResetTimestamp(resetsAt: string | undefined): string | null {
  if (!resetsAt) return null;
  const date = new Date(resetsAt);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function unavailableReasonText(account: AccountUsageLimits): string {
  if (!account.unavailable) return "";
  switch (account.unavailable.reason) {
    case "unsupported":
      return account.unavailable.message ?? "Limits not reported for API-key sign-in";
    case "notSignedIn":
      return account.unavailable.message ?? "Not signed in";
    case "limitedOnly":
      return (
        account.unavailable.message ?? "Limits are only known when Antigravity reports a quota hit"
      );
    case "probeFailed":
      return account.unavailable.message ?? "Could not read usage limits";
  }
}

export function buildWindowAriaLabel(win: PooledWindow, nowMs: number = Date.now()): string {
  const parts = [`${win.label}: ${win.pooledRemainingPercent}% left`];
  const timeLeft = paceRemainingPercent(win.resetsAt, win.windowDurationMins, nowMs);
  if (timeLeft !== null) {
    parts.push(`${Math.round(timeLeft)}% of the window left`);
  }
  const resetText = formatResetCountdown(win.resetsAt, nowMs);
  if (resetText) parts.push(resetText);
  return parts.join(", ");
}
