import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { UsageLimitsSnapshot } from "../../../contracts/usage-limits.ts";
import { UsageLimitsView } from "./usage-limits-view";

const NOW = Date.parse("2026-11-30T12:00:00.000Z");

function render(snapshot: UsageLimitsSnapshot, defaultDriverId?: string): string {
  return renderToStaticMarkup(
    <UsageLimitsView
      snapshotOverride={snapshot}
      nowOverride={NOW}
      onRefreshOverride={() => undefined}
      defaultDriverId={defaultDriverId}
    />,
  );
}

describe("UsageLimitsView", () => {
  test("renders single and pooled accounts, stale readings, unavailable rows, and Antigravity limited state", () => {
    const snapshot: UsageLimitsSnapshot = {
      refreshedAt: new Date(NOW - 14 * 60_000).toISOString(),
      accounts: [
        {
          instanceId: "claude-agent-acp",
          driverId: "claude-agent-acp",
          displayName: "Claude",
          accountLabel: "user@example.com",
          plan: "Max",
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 38, // 62% left
              resetsAt: new Date(NOW + 150 * 60_000).toISOString(),
              windowDurationMins: 300,
            },
          ],
          checkedAt: new Date(NOW - 14 * 60_000).toISOString(),
          stale: true,
        },
        {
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
              resetsAt: new Date(NOW + 3 * 24 * 3600_000).toISOString(),
              windowDurationMins: 10_080,
            },
          ],
          checkedAt: new Date(NOW - 5 * 60_000).toISOString(),
        },
        {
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
              resetsAt: new Date(NOW + 2 * 24 * 3600_000).toISOString(),
              windowDurationMins: 10_080,
            },
          ],
          checkedAt: new Date(NOW - 5 * 60_000).toISOString(),
        },
        {
          instanceId: "codex-acp:apikey",
          driverId: "codex-acp",
          displayName: "API Key",
          windows: [],
          unavailable: {
            reason: "unsupported",
            message: "Limits not reported for API-key sign-in",
          },
          checkedAt: new Date(NOW - 5 * 60_000).toISOString(),
        },
        {
          instanceId: "antigravity-acp",
          driverId: "antigravity-acp",
          displayName: "Antigravity",
          windows: [],
          unavailable: {
            reason: "limitedOnly",
            message: "Limits are only known when Antigravity reports a quota hit.",
          },
          limited: {
            since: new Date(NOW - 5 * 60_000).toISOString(),
            resetsAt: new Date(NOW + 134 * 60_000).toISOString(),
          },
          checkedAt: new Date(NOW - 5 * 60_000).toISOString(),
        },
      ],
    };

    // Claude tab: single account headline and its meter.
    const claude = render(snapshot);
    expect(claude).toContain("Usage limit");
    expect(claude).toContain("Updated 14m ago");
    expect(claude).toContain("Claude");
    expect(claude).toContain("62%");
    expect(claude).toContain('role="meter"');
    expect(claude).toContain("Session: 62% left");

    // Codex tab: (80 + 20) / 2 = 50% average left, each account listed.
    const codex = render(snapshot, "codex-acp");
    expect(codex).toContain("50%");
    expect(codex).toContain("average left");
    expect(codex).toContain("Work");
    expect(codex).toContain("Personal");
    expect(codex).toContain("Limits not reported for API-key sign-in");

    // Antigravity tab: limited state.
    const antigravity = render(snapshot, "antigravity-acp");
    expect(antigravity).toContain("Limited · resets in 2h 14m");
  });

  test("shows each account's plan, sign-in, and quota left inline, without needing hover or focus", () => {
    const snapshot: UsageLimitsSnapshot = {
      refreshedAt: new Date(NOW).toISOString(),
      accounts: [
        {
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
              usedPercent: 20,
              resetsAt: new Date(NOW + 3 * 24 * 3600_000).toISOString(),
              windowDurationMins: 10_080,
            },
          ],
          checkedAt: new Date(NOW).toISOString(),
        },
      ],
    };

    const html = render(snapshot, "codex-acp");

    expect(html).toContain("Pro");
    expect(html).toContain("work@example.com");
    expect(html).toContain("80% left");
    expect(html).toContain("resets in 3d");
  });

  test("labels pace as ahead when quota drains faster than the window's time, and under when it lags", () => {
    const account = (usedPercent: number) => ({
      instanceId: "claude-agent-acp",
      driverId: "claude-agent-acp",
      displayName: "Claude",
      windows: [
        {
          id: "five_hour",
          kind: "session" as const,
          label: "Session",
          usedPercent,
          resetsAt: new Date(NOW + 150 * 60_000).toISOString(),
          windowDurationMins: 300,
        },
      ],
      checkedAt: new Date(NOW).toISOString(),
    });

    // 50% of the window left in time. 20% quota left is ahead of pace.
    expect(render({ refreshedAt: new Date(NOW).toISOString(), accounts: [account(80)] })).toContain(
      "Ahead of pace",
    );
    // 80% quota left is under pace.
    expect(render({ refreshedAt: new Date(NOW).toISOString(), accounts: [account(20)] })).toContain(
      "Under pace",
    );
  });

  test("lists every provider as a tab in Claude, Antigravity, Codex order, even with no accounts", () => {
    const html = render({ refreshedAt: new Date(NOW).toISOString(), accounts: [] });
    const claude = html.indexOf("Claude");
    const antigravity = html.indexOf("Antigravity");
    const codex = html.indexOf("Codex");
    expect(claude).toBeGreaterThan(-1);
    expect(antigravity).toBeGreaterThan(claude);
    expect(codex).toBeGreaterThan(antigravity);
    expect(html).toContain("No Claude accounts found.");
  });

  test("renders Antigravity non-limited message when no quota hit has happened", () => {
    const snapshot: UsageLimitsSnapshot = {
      refreshedAt: new Date(NOW).toISOString(),
      accounts: [
        {
          instanceId: "antigravity-acp",
          driverId: "antigravity-acp",
          displayName: "Antigravity",
          windows: [],
          unavailable: {
            reason: "limitedOnly",
          },
          checkedAt: new Date(NOW).toISOString(),
        },
      ],
    };

    expect(render(snapshot, "antigravity-acp")).toContain(
      "Limits are only known when Antigravity reports a quota hit",
    );
  });
});
