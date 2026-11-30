import { describe, expect, test } from "vitest";
import type { AccountUsageLimits } from "../../contracts/usage-limits.ts";
import {
  buildWindowAriaLabel,
  formatResetCountdown,
  formatUpdatedAgo,
  groupAccountsByDriver,
  hasPastResetTimestamp,
  paceDescription,
  paceLabel,
  paceOf,
  paceRemainingPercent,
  paceStateFor,
  paceTone,
  poolDriverWindows,
} from "./usage-limits";

describe("usage-limits pooling & pace helpers", () => {
  test("pools multiple accounts per driver with equal-weight average remaining %", () => {
    const work: AccountUsageLimits = {
      instanceId: "codex-acp:work",
      driverId: "codex-acp",
      displayName: "Work",
      accountLabel: "work@example.com",
      plan: "Pro",
      windows: [
        {
          id: "secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 20, // 80% left
          resetsAt: "2026-12-03T00:00:00.000Z",
          windowDurationMins: 10_080,
        },
      ],
      checkedAt: "2026-11-30T10:00:00.000Z",
    };
    const personal: AccountUsageLimits = {
      instanceId: "codex-acp:personal",
      driverId: "codex-acp",
      displayName: "Personal",
      accountLabel: "personal@example.com",
      plan: "Plus",
      windows: [
        {
          id: "secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 80, // 20% left
          resetsAt: "2026-12-02T00:00:00.000Z",
          windowDurationMins: 10_080,
        },
      ],
      checkedAt: "2026-11-30T10:00:00.000Z",
    };

    const pooled = poolDriverWindows([work, personal]);
    expect(pooled).toHaveLength(1);
    expect(pooled[0]?.pooledRemainingPercent).toBe(50);
    expect(pooled[0]?.segments).toHaveLength(2);
    expect(pooled[0]?.resetsAt).toBe("2026-12-02T00:00:00.000Z");
  });

  test("computes pace remaining percent and pace state transitions (+/-5%)", () => {
    const now = Date.parse("2026-11-30T12:00:00.000Z");
    // 5h window (300 mins): 150 mins left => 50% time remaining
    const resetsAt = new Date(now + 150 * 60_000).toISOString();
    const timeLeft = paceRemainingPercent(resetsAt, 300, now);
    expect(timeLeft).toBeCloseTo(50, 4);

    expect(paceOf(40, timeLeft!)).toBe("ahead");
    expect(paceOf(46, timeLeft!)).toBe("on_pace");
    expect(paceOf(55, timeLeft!)).toBe("on_pace");
    expect(paceOf(60, timeLeft!)).toBe("under");

    expect(paceRemainingPercent(undefined, 300, now)).toBeNull();
    expect(paceRemainingPercent(resetsAt, undefined, now)).toBeNull();
  });

  test("formats reset countdown, past clock skew, and updated-ago labels", () => {
    const now = Date.parse("2026-11-30T12:00:00.000Z");
    expect(formatResetCountdown(new Date(now + 134 * 60_000).toISOString(), now)).toBe(
      "resets in 2h 14m",
    );
    expect(formatResetCountdown(new Date(now + 3 * 24 * 3600_000).toISOString(), now)).toBe(
      "resets in 3d",
    );
    expect(formatResetCountdown(new Date(now - 60_000).toISOString(), now)).toBe("resetting…");
    expect(formatUpdatedAgo(new Date(now - 14 * 60_000).toISOString(), now)).toBe(
      "Updated 14m ago",
    );
    expect(formatUpdatedAgo(new Date(now - 10_000).toISOString(), now)).toBe("Updated just now");
  });

  test("groups drivers in canonical order and detects past reset timestamps", () => {
    const now = Date.parse("2026-11-30T12:00:00.000Z");
    const accounts: AccountUsageLimits[] = [
      {
        instanceId: "antigravity-acp",
        driverId: "antigravity-acp",
        windows: [],
        unavailable: { reason: "limitedOnly" },
        checkedAt: "2026-11-30T11:00:00.000Z",
      },
      {
        instanceId: "claude-agent-acp",
        driverId: "claude-agent-acp",
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 38,
            resetsAt: new Date(now - 1_000).toISOString(),
            windowDurationMins: 300,
          },
        ],
        checkedAt: "2026-11-30T11:00:00.000Z",
      },
    ];
    const groups = groupAccountsByDriver(accounts);
    expect(groups.map((g) => g.driverId)).toEqual(["claude-agent-acp", "antigravity-acp"]);
    expect(hasPastResetTimestamp(accounts, now)).toBe(true);

    const aria = buildWindowAriaLabel(groups[0]!.pooledWindows[0]!, now);
    expect(aria).toContain("Session: 62% left");
    expect(aria).toContain("resetting…");
  });
});

describe("pace presentation", () => {
  test("hides pace when the window's time left is unknown", () => {
    expect(paceStateFor(50, null)).toBeNull();
  });

  test("uses the warning tone only when quota is draining ahead of pace", () => {
    expect(paceTone(paceStateFor(20, 50)!)).toBe("action");
    expect(paceTone(paceStateFor(80, 50)!)).toBe("ready");
    expect(paceTone(paceStateFor(50, 50)!)).toBe("neutral");
  });

  test("every pace state has a label and a description", () => {
    for (const state of ["ahead", "on_pace", "under"] as const) {
      expect(paceLabel(state)).not.toBe("");
      expect(paceDescription(state)).not.toBe("");
    }
  });
});
