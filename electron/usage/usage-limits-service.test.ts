import { describe, expect, test, vi } from "vitest";
import type { AcpAgentDescriptor } from "../../contracts/acp.ts";
import type { AccountUsageLimits, UsageLimitsSnapshot } from "../../contracts/usage-limits.ts";
import { mergeAccountReading, UsageLimitsService } from "./usage-limits-service.ts";
import type { UsageLimitsReader } from "./readers/types.ts";

function makeDescriptor(id: string, driverId: string, displayName: string): AcpAgentDescriptor {
  return {
    id,
    driverId,
    name: driverId,
    displayName,
    command: "echo",
    args: [],
  };
}

function makeGoodAccount(
  instanceId: string,
  driverId: string,
  overrides: Partial<AccountUsageLimits> = {},
): AccountUsageLimits {
  return {
    instanceId,
    driverId,
    displayName: instanceId,
    accountLabel: "user@example.com",
    plan: "Pro",
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 20,
        resetsAt: "2026-11-30T18:00:00.000Z",
        windowDurationMins: 300,
      },
    ],
    checkedAt: "2026-11-30T13:00:00.000Z",
    ...overrides,
  };
}

describe("mergeAccountReading", () => {
  test("keeps last good reading and marks stale on probeFailed when account matches", () => {
    const prev = makeGoodAccount("codex-acp:work", "codex-acp");
    const merged = mergeAccountReading(prev, {
      instanceId: "codex-acp:work",
      driverId: "codex-acp",
      accountLabel: "user@example.com",
      windows: [],
      unavailable: { reason: "probeFailed", message: "offline" },
      checkedAt: "2026-11-30T13:15:00.000Z",
    });

    expect(merged.stale).toBe(true);
    expect(merged.unavailable).toBeUndefined();
    expect(merged.windows).toEqual(prev.windows);
    expect(merged.checkedAt).toBe(prev.checkedAt);
  });

  test("drops previous reading when an account switch is detected via accountLabel", () => {
    const prev = makeGoodAccount("codex-acp:work", "codex-acp", {
      accountLabel: "old@example.com",
    });
    const merged = mergeAccountReading(prev, {
      instanceId: "codex-acp:work",
      driverId: "codex-acp",
      accountLabel: "new@example.com",
      windows: [],
      unavailable: { reason: "probeFailed", message: "timeout" },
      checkedAt: "2026-11-30T13:15:00.000Z",
    });

    expect(merged.stale).toBeUndefined();
    expect(merged.unavailable?.reason).toBe("probeFailed");
    expect(merged.windows).toEqual([]);
  });
});

describe("UsageLimitsService", () => {
  test("restores cached snapshot immediately on init and pushes changes only when snapshot changes", async () => {
    const instances = [
      makeDescriptor("claude-agent-acp", "claude-agent-acp", "Claude"),
      makeDescriptor("codex-acp:work", "codex-acp", "Work"),
    ];
    const cachedClaude = makeGoodAccount("claude-agent-acp", "claude-agent-acp");
    const cache = new Map<string, { instanceId: string; snapshotJson: string; updatedAt: number }>([
      [
        "claude-agent-acp",
        {
          instanceId: "claude-agent-acp",
          snapshotJson: JSON.stringify(cachedClaude),
          updatedAt: Date.parse("2026-11-30T12:55:00.000Z"),
        },
      ],
      [
        "deleted-instance",
        {
          instanceId: "deleted-instance",
          snapshotJson: JSON.stringify(makeGoodAccount("deleted-instance", "codex-acp")),
          updatedAt: 1000,
        },
      ],
    ]);
    const deletedKeys: string[] = [];
    const emitted: UsageLimitsSnapshot[] = [];

    const claudeReader: UsageLimitsReader = {
      driverId: "claude-agent-acp",
      read: vi.fn(async () => cachedClaude),
    };
    const codexReader: UsageLimitsReader = {
      driverId: "codex-acp",
      read: vi.fn(async (inst) => makeGoodAccount(inst.id, "codex-acp")),
    };

    const service = new UsageLimitsService({
      readers: {
        "claude-agent-acp": claudeReader,
        "codex-acp": codexReader,
      },
      listInstances: () => instances,
      readCache: () => [...cache.values()],
      writeCache: (id, json, updatedAt) =>
        cache.set(id, { instanceId: id, snapshotJson: json, updatedAt }),
      deleteCache: (id) => {
        deletedKeys.push(id);
        cache.delete(id);
      },
      onChange: (snapshot) => emitted.push(snapshot),
      now: () => Date.parse("2026-11-30T13:00:00.000Z"),
    });

    service.init();
    // Deleted/disabled instance was pruned from cache on init.
    expect(deletedKeys).toEqual(["deleted-instance"]);
    // Cached reading is available immediately before async refresh resolves.
    expect(service.getSnapshot().accounts.map((a) => a.instanceId)).toEqual(["claude-agent-acp"]);

    await service.refresh();
    // Only codex changed; repeated refresh with identical results emits no extra push.
    const countAfterFirst = emitted.length;
    expect(service.getSnapshot().accounts).toHaveLength(2);
    await service.refresh();
    expect(emitted.length).toBe(countAfterFirst);

    service.dispose();
  });

  test("enforces max concurrency of 2 and collapses duplicate in-flight requests", async () => {
    const instances = [
      makeDescriptor("codex-acp:1", "codex-acp", "1"),
      makeDescriptor("codex-acp:2", "codex-acp", "2"),
      makeDescriptor("codex-acp:3", "codex-acp", "3"),
      makeDescriptor("codex-acp:4", "codex-acp", "4"),
    ];
    let active = 0;
    let peak = 0;
    const calls = new Map<string, number>();

    const slowReader: UsageLimitsReader = {
      driverId: "codex-acp",
      read: async (inst) => {
        active += 1;
        peak = Math.max(peak, active);
        calls.set(inst.id, (calls.get(inst.id) ?? 0) + 1);
        await new Promise((resolve) => setTimeout(resolve, 25));
        active -= 1;
        return makeGoodAccount(inst.id, "codex-acp");
      },
    };

    const service = new UsageLimitsService({
      readers: { "codex-acp": slowReader },
      listInstances: () => instances,
      readCache: () => [],
      writeCache: () => {},
      deleteCache: () => {},
    });

    await Promise.all([service.refresh(), service.refresh()]);
    expect(peak).toBeLessThanOrEqual(2);
    expect([...calls.values()]).toEqual([1, 1, 1, 1]);
    service.dispose();
  });

  test("skips probes during an active turn on the same instance", async () => {
    const instances = [makeDescriptor("claude-agent-acp", "claude-agent-acp", "Claude")];
    const read = vi.fn(async () => makeGoodAccount("claude-agent-acp", "claude-agent-acp"));
    const service = new UsageLimitsService({
      readers: { "claude-agent-acp": { driverId: "claude-agent-acp", read } },
      listInstances: () => instances,
      isInstanceBusy: () => true,
      readCache: () => [],
      writeCache: () => {},
      deleteCache: () => {},
    });

    await service.refresh("claude-agent-acp");
    expect(read).not.toHaveBeenCalled();
    service.dispose();
  });

  test("sets Antigravity limited state, clears when expired or on next successful turn, and triggers re-read for Codex", async () => {
    let nowMs = Date.parse("2026-11-30T13:00:00.000Z");
    const instances = [
      makeDescriptor("antigravity-acp", "antigravity-acp", "Antigravity"),
      makeDescriptor("codex-acp", "codex-acp", "Codex"),
    ];
    const codexRead = vi.fn(async () => makeGoodAccount("codex-acp", "codex-acp"));
    const service = new UsageLimitsService({
      readers: {
        "codex-acp": { driverId: "codex-acp", read: codexRead },
        "antigravity-acp": {
          driverId: "antigravity-acp",
          read: async (inst) => ({
            instanceId: inst.id,
            driverId: "antigravity-acp",
            windows: [],
            unavailable: { reason: "limitedOnly" },
            checkedAt: new Date(nowMs).toISOString(),
          }),
        },
      },
      listInstances: () => instances,
      readCache: () => [],
      writeCache: () => {},
      deleteCache: () => {},
      now: () => nowMs,
    });

    service.markLimited("antigravity-acp", {
      since: "2026-11-30T13:00:00.000Z",
      resetsAt: "2026-11-30T14:00:00.000Z",
    });
    expect(
      service.getSnapshot().accounts.find((a) => a.instanceId === "antigravity-acp")?.limited,
    ).toEqual({
      since: "2026-11-30T13:00:00.000Z",
      resetsAt: "2026-11-30T14:00:00.000Z",
    });

    // Clears after reset time passes.
    nowMs = Date.parse("2026-11-30T14:01:00.000Z");
    expect(
      service.getSnapshot().accounts.find((a) => a.instanceId === "antigravity-acp")?.limited,
    ).toBeUndefined();

    // Clears on next successful turn even without resetsAt.
    service.markLimited("antigravity-acp", { since: "2026-11-30T14:01:00.000Z" });
    expect(
      service.getSnapshot().accounts.find((a) => a.instanceId === "antigravity-acp")?.limited,
    ).toBeDefined();
    service.markTurnSucceeded("antigravity-acp");
    expect(
      service.getSnapshot().accounts.find((a) => a.instanceId === "antigravity-acp")?.limited,
    ).toBeUndefined();

    // Codex limit hit triggers an immediate re-read (after initial refresh settles).
    await service.refresh("codex-acp");
    codexRead.mockClear();
    service.markLimited("codex-acp", { since: "2026-11-30T14:02:00.000Z" });
    await vi.waitFor(() => expect(codexRead).toHaveBeenCalledTimes(1));

    service.dispose();
  });
});
