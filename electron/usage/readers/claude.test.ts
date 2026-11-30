import { describe, expect, test } from "vitest";
import fixture from "./__fixtures__/claude-usage.json";
import { claudeUsageResponseToLimits } from "./claude.ts";

describe("claudeUsageResponseToLimits", () => {
  test("converts five_hour, seven_day, model_scoped, and extra_usage windows", () => {
    const result = claudeUsageResponseToLimits(fixture.proSubscription, {
      instanceId: "claude-agent-acp",
      driverId: "claude-agent-acp",
      displayName: "Claude",
      accountLabel: "user@example.com",
      checkedAt: "2026-11-30T10:00:00.000Z",
    });

    expect(result.plan).toBe("Max");
    expect(result.accountLabel).toBe("user@example.com");
    expect(result.unavailable).toBeUndefined();
    expect(result.windows).toEqual([
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 34,
        resetsAt: "2026-11-30T16:00:00.000Z",
        windowDurationMins: 300,
      },
      {
        id: "seven_day",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 58,
        resetsAt: "2026-12-04T00:00:00.000Z",
        windowDurationMins: 10_080,
      },
      {
        id: "seven_day_opus",
        kind: "weekly",
        label: "Weekly · Opus",
        usedPercent: 42,
        resetsAt: "2026-12-04T00:00:00.000Z",
        windowDurationMins: 10_080,
      },
      {
        id: "monthly_spend",
        kind: "monthly",
        label: "Monthly spend",
        usedPercent: 25,
      },
    ]);
  });

  test("falls back to seven_day_opus / seven_day_sonnet when model_scoped is absent", () => {
    const result = claudeUsageResponseToLimits(
      {
        subscription_type: "pro",
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 120, resets_at: "2026-11-30T15:00:00Z" },
          seven_day_sonnet: { utilization: -5, resets_at: "2026-12-02T00:00:00Z" },
        },
      },
      { instanceId: "claude-agent-acp", driverId: "claude-agent-acp" },
    );

    expect(result.windows).toEqual([
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 100,
        resetsAt: "2026-11-30T15:00:00.000Z",
        windowDurationMins: 300,
      },
      {
        id: "seven_day_sonnet",
        kind: "weekly",
        label: "Weekly · Sonnet",
        usedPercent: 0,
        resetsAt: "2026-12-02T00:00:00.000Z",
        windowDurationMins: 10_080,
      },
    ]);
  });

  test("ignores monthly spend when currency or exponent mismatches", () => {
    const result = claudeUsageResponseToLimits(
      {
        subscription_type: "pro",
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 10, resets_at: null },
          spend: {
            used: 500,
            limit: 1000,
            currency: "USD",
            limit_currency: "EUR",
            exponent: 2,
            limit_exponent: 2,
          },
        },
      },
      { instanceId: "claude-agent-acp", driverId: "claude-agent-acp" },
    );
    expect(result.windows.map((w) => w.id)).toEqual(["five_hour"]);
  });

  test("marks API-key / rate_limits_available=false as unsupported", () => {
    const result = claudeUsageResponseToLimits(fixture.apiKeySession, {
      instanceId: "claude-agent-acp",
      driverId: "claude-agent-acp",
      displayName: "Claude",
    });

    expect(result.windows).toEqual([]);
    expect(result.unavailable?.reason).toBe("unsupported");
  });

  test("marks null rate_limits when rate_limits_available=true as probeFailed", () => {
    const result = claudeUsageResponseToLimits(fixture.nullLimitsWhenAvailable, {
      instanceId: "claude-agent-acp",
      driverId: "claude-agent-acp",
    });

    expect(result.plan).toBe("Pro");
    expect(result.windows).toEqual([]);
    expect(result.unavailable?.reason).toBe("probeFailed");
  });
});
