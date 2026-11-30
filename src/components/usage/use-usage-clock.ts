import { useEffect, useRef, useState } from "react";
import type { UsageLimitsSnapshot } from "../../../contracts/usage-limits.ts";
import { hasPastResetTimestamp } from "@/lib/usage-limits";

const TICK_MS = 60_000;

/**
 * Current time for usage countdowns. Advances once a minute and whenever a new
 * snapshot arrives. When a reset time has already passed (clock skew or a
 * window that rolled over while the tab was idle), calls `onWindowRollover`
 * once per snapshot so the readings are re-read.
 */
export function useUsageClock({
  snapshot,
  nowOverride,
  onWindowRollover,
}: {
  snapshot: UsageLimitsSnapshot | null;
  nowOverride?: number;
  onWindowRollover: () => void;
}): number {
  const [tickNow, setTickNow] = useState(() => Date.now());
  const nowMs = nowOverride ?? tickNow;
  const rolloverForRef = useRef<string | null>(null);
  const refreshedAt = snapshot?.refreshedAt;

  useEffect(() => {
    if (nowOverride !== undefined) return;
    const id = setInterval(() => setTickNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [nowOverride]);

  useEffect(() => {
    if (nowOverride !== undefined || refreshedAt === undefined) return;
    setTickNow(Date.now());
  }, [refreshedAt, nowOverride]);

  useEffect(() => {
    if (!snapshot) return;
    if (!hasPastResetTimestamp(snapshot.accounts, nowMs)) {
      rolloverForRef.current = null;
      return;
    }
    if (rolloverForRef.current === snapshot.refreshedAt) return;
    rolloverForRef.current = snapshot.refreshedAt;
    onWindowRollover();
  }, [snapshot, nowMs, onWindowRollover]);

  return nowMs;
}
