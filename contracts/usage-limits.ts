/**
 * Shared subscription usage-limit contracts for main ↔ renderer IPC.
 * Readers for each provider normalize into these shapes; provider-specific
 * payload details must never cross this boundary.
 */

export type UsageWindowKind = "session" | "weekly" | "monthly" | "other";

export interface UsageWindow {
  /** Stable per-agent window id, e.g. "five_hour", "seven_day", "primary". */
  id: string;
  kind: UsageWindowKind;
  /** Human-readable window label, e.g. "Session", "Weekly", "Weekly · Opus". */
  label: string;
  /** Percentage of the window consumed, clamped to 0–100. */
  usedPercent: number;
  /** ISO 8601 timestamp when the window resets, when reported. */
  resetsAt?: string;
  /** Window length in minutes; enables pace comparison when present. */
  windowDurationMins?: number;
}

export type UsageUnavailableReason = "unsupported" | "notSignedIn" | "probeFailed" | "limitedOnly";

export interface AccountUsageLimits {
  /** Provider instance id, e.g. "codex-acp:work" or "claude-agent-acp". */
  instanceId: string;
  /** Underlying driver id, e.g. "claude-agent-acp", "codex-acp", "antigravity-acp". */
  driverId: string;
  /** User-facing instance name, e.g. "Work" or "Codex". */
  displayName?: string;
  /** Account identifier (email or label) reported by the provider, when known. */
  accountLabel?: string;
  /** Subscription plan label ("Pro", "Max", "Plus", ...), when known. */
  plan?: string;
  windows: UsageWindow[];
  /** Set when a turn failed with a quota/rate-limit error. */
  limited?: {
    since: string;
    resetsAt?: string;
  };
  unavailable?: {
    reason: UsageUnavailableReason;
    message?: string;
  };
  /** ISO 8601 timestamp of the last successful read (or fallback read time). */
  checkedAt: string;
  /** True when the latest probe failed and the previous good reading was kept. */
  stale?: boolean;
}

export interface UsageLimitsSnapshot {
  accounts: AccountUsageLimits[];
  refreshedAt: string;
}
