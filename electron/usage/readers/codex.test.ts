import { describe, expect, test } from "vitest";
import fixture from "./__fixtures__/codex-rate-limits.json";
import {
  codexMessageResetAt,
  codexRateLimitsFailureMessage,
  codexRateLimitsToLimits,
  mergeCodexRateLimits,
} from "./codex.ts";

describe("codexRateLimitsToLimits", () => {
  test("converts ChatGPT Plus primary/secondary windows and account metadata", () => {
    const result = codexRateLimitsToLimits(fixture.plusRateLimits, {
      instanceId: "codex-acp:work",
      driverId: "codex-acp",
      displayName: "Work",
      account: fixture.plusAccount,
      checkedAt: "2026-11-30T10:00:00.000Z",
    });

    expect(result.plan).toBe("Plus");
    expect(result.accountLabel).toBe("user@example.com");
    expect(result.unavailable).toBeUndefined();
    expect(result.windows).toEqual([
      {
        id: "primary",
        kind: "session",
        label: "Session",
        usedPercent: 15,
        resetsAt: new Date(1796041769 * 1000).toISOString(),
        windowDurationMins: 300,
      },
      {
        id: "secondary",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 72,
        resetsAt: new Date(1796193988 * 1000).toISOString(),
        windowDurationMins: 10_080,
      },
    ]);
  });

  test("derives window kind from plan when windowDurationMins is omitted", () => {
    const freeResult = codexRateLimitsToLimits(
      {
        rateLimits: {
          planType: "free",
          primary: { usedPercent: 40 },
        },
      },
      { instanceId: "codex-acp", driverId: "codex-acp" },
    );
    expect(freeResult.windows[0]).toMatchObject({
      id: "primary",
      kind: "monthly",
      label: "Monthly",
    });

    const proResult = codexRateLimitsToLimits(
      {
        rateLimits: {
          planType: "pro",
          primary: { usedPercent: 20 },
          secondary: { usedPercent: 50 },
        },
      },
      { instanceId: "codex-acp", driverId: "codex-acp" },
    );
    expect(proResult.windows).toMatchObject([
      { id: "primary", kind: "session", windowDurationMins: 300 },
      { id: "secondary", kind: "weekly", windowDurationMins: 10_080 },
    ]);
  });

  test("ignores non-codex limitId snapshots and maps individualLimit", () => {
    const ignored = codexRateLimitsToLimits(
      {
        rateLimits: {
          limitId: "gpt-5-codex-spark",
          primary: { usedPercent: 99, windowDurationMins: 300 },
        },
      },
      { instanceId: "codex-acp", driverId: "codex-acp" },
    );
    expect(ignored.windows).toEqual([]);

    const withIndividual = codexRateLimitsToLimits(
      {
        rateLimits: {
          limitId: "codex",
          planType: "team",
          individualLimit: {
            limit: "100",
            used: "30",
            remainingPercent: 70,
            resetsAt: 1796193988,
          },
        },
      },
      { instanceId: "codex-acp", driverId: "codex-acp" },
    );
    expect(withIndividual.windows).toEqual([
      {
        id: "individual",
        kind: "monthly",
        label: "Monthly credit limit",
        usedPercent: 30,
        resetsAt: new Date(1796193988 * 1000).toISOString(),
      },
    ]);
  });

  test("reports unsupported for API-key accounts", () => {
    const result = codexRateLimitsToLimits(
      {},
      {
        instanceId: "codex-acp",
        driverId: "codex-acp",
        account: fixture.apiKeyAccount,
      },
    );
    expect(result.unavailable?.reason).toBe("unsupported");
    expect(result.windows).toEqual([]);
  });
});

describe("mergeCodexRateLimits", () => {
  test("preserves existing window fields across partial updates", () => {
    const merged = mergeCodexRateLimits(
      {
        limitId: "codex",
        planType: "plus",
        primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1000 },
        secondary: { usedPercent: 50, windowDurationMins: 10_080, resetsAt: 2000 },
      },
      {
        primary: { usedPercent: 25 },
      },
    );

    expect(merged).toMatchObject({
      limitId: "codex",
      planType: "plus",
      primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1000 },
      secondary: { usedPercent: 50, windowDurationMins: 10_080, resetsAt: 2000 },
    });
  });

  test("ignores sparse updates for non-codex limitId", () => {
    const prev = { limitId: "codex", primary: { usedPercent: 10 } };
    expect(mergeCodexRateLimits(prev, { limitId: "other", primary: { usedPercent: 99 } })).toBe(
      prev,
    );
  });
});

describe("codexMessageResetAt", () => {
  test("parses time-only reset message in local time and rolls to next day when passed", () => {
    const now = new Date(2026, 10, 30, 16, 0, 0, 0).getTime(); // Nov 30 4:00 PM local
    const futureToday = codexMessageResetAt("Try again at 5:30 PM.", now);
    expect(futureToday).toBe(new Date(2026, 10, 30, 17, 30, 0, 0).toISOString());

    const wrappedTomorrow = codexMessageResetAt("Try again at 3:37 PM.", now);
    expect(wrappedTomorrow).toBe(new Date(2026, 11, 1, 15, 37, 0, 0).toISOString());
  });

  test("parses dated reset messages with ordinal suffixes", () => {
    const parsed = codexMessageResetAt("You hit the limit. Try again at Nov 11th, 2026 3:37 PM.");
    expect(parsed).toBe(new Date(2026, 10, 11, 15, 37, 0, 0).toISOString());
  });
});

describe("codexRateLimitsFailureMessage", () => {
  test("maps spawn, exit code, and JSON-RPC codes", () => {
    expect(codexRateLimitsFailureMessage({ code: "ENOENT" })).toContain("not found");
    expect(codexRateLimitsFailureMessage({ code: -32601 })).toContain("Update Codex");
    expect(codexRateLimitsFailureMessage({ exitCode: 1, message: "boom" })).toContain("code 1");
  });
});
