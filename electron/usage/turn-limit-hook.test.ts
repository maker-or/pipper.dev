import { afterAll, describe, expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("electron", () => ({
  app: {
    getPath: () => process.env.PIPPER_LIBRARY_PATH ?? process.env.TMPDIR ?? "/tmp",
    connect: vi.fn(),
  },
}));

import { AgentConnectionManager } from "../agent-connection-manager.ts";
import { createProject } from "../projects.ts";
import { createThread } from "../threads.ts";
import { UsageLimitsService } from "./usage-limits-service.ts";
import type { AcpAgentDescriptor, AcpBridgeEvent } from "../../contracts/acp.ts";

const root = mkdtempSync(join(tmpdir(), "pipper-turn-limit-hook-"));
process.env.PIPPER_LIBRARY_PATH = root;
process.env.PIPPER_THREAD_SNAPSHOTS = "0";

afterAll(async () => {
  const { closeDb } = await import("../db.ts");
  closeDb();
  delete process.env.PIPPER_LIBRARY_PATH;
  delete process.env.PIPPER_THREAD_SNAPSHOTS;
  rmSync(root, { recursive: true, force: true });
});

describe("turn-error limit hook integration (mock-agent.mjs)", () => {
  test("sets limited on quota error from mock-agent.mjs and triggers re-read for Codex/Claude", async () => {
    const project = createProject({ name: "Usage Hook Project", path: root, icon: "code" });
    const thread = createThread(project.id, "Limit test", "pipper-mock", "mock-session-init", root);

    const antigravityDesc: AcpAgentDescriptor = {
      id: "antigravity-acp",
      driverId: "antigravity-acp",
      name: "antigravity",
      displayName: "Antigravity",
      command: "node",
      args: [],
    };
    const codexDesc: AcpAgentDescriptor = {
      id: "codex-acp",
      driverId: "codex-acp",
      name: "codex-cli",
      displayName: "Codex",
      command: "node",
      args: [],
    };

    const codexRead = vi.fn(async () => ({
      instanceId: "codex-acp",
      driverId: "codex-acp",
      displayName: "Codex",
      windows: [
        {
          id: "primary",
          kind: "session" as const,
          label: "Session",
          usedPercent: 100,
          resetsAt: "2026-11-30T18:00:00.000Z",
          windowDurationMins: 300,
        },
      ],
      checkedAt: "2026-11-30T13:00:00.000Z",
    }));

    const service = new UsageLimitsService({
      readers: {
        "antigravity-acp": {
          driverId: "antigravity-acp",
          read: async () => ({
            instanceId: "antigravity-acp",
            driverId: "antigravity-acp",
            displayName: "Antigravity",
            windows: [],
            unavailable: { reason: "limitedOnly" },
            checkedAt: "2026-11-30T13:00:00.000Z",
          }),
        },
        "codex-acp": {
          driverId: "codex-acp",
          read: codexRead,
        },
      },
      listInstances: () => [antigravityDesc, codexDesc],
      readCache: () => [],
      writeCache: () => {},
      deleteCache: () => {},
    });

    const analyticsEvents: Array<{ name: string; properties?: Record<string, unknown> }> = [];
    const manager = new AgentConnectionManager({
      sendToRenderer: (_event: AcpBridgeEvent) => {},
      setWindowTitle: () => {},
      catalogPath: join(root, "provider-catalogs.json"),
      captureAnalytics: (name, properties) => {
        analyticsEvents.push({ name, properties });
      },
      onUsageLimitHit: (agentId, info) => {
        // Map mock agent failure onto target instances for verification.
        service.markLimited(agentId === "pipper-mock" ? "antigravity-acp" : agentId, info);
      },
      onTurnSucceeded: (agentId) => {
        service.markTurnSucceeded(agentId === "pipper-mock" ? "antigravity-acp" : agentId);
      },
    });

    try {
      await manager.switchThread(thread.id);
      await expect(
        manager.sendPrompt({ threadId: thread.id, message: "[mock:quota-error]" }),
      ).rejects.toThrow(/RESOURCE_EXHAUSTED/);

      const antigravity = service
        .getSnapshot()
        .accounts.find((a) => a.instanceId === "antigravity-acp");
      expect(antigravity?.limited).toBeDefined();
      expect(antigravity?.limited?.resetsAt).toBeTruthy();

      expect(
        analyticsEvents.some(
          (e) => e.name === "turn_failed" && e.properties?.error_code === "usage_limit",
        ),
      ).toBe(true);

      // Next successful turn clears Antigravity's limited state.
      await manager.sendPrompt({ threadId: thread.id, message: "normal prompt" });
      const cleared = service
        .getSnapshot()
        .accounts.find((a) => a.instanceId === "antigravity-acp");
      expect(cleared?.limited).toBeUndefined();

      // Re-read fires immediately when a Codex turn hits a quota error.
      codexRead.mockClear();
      service.markLimited("codex-acp", { since: new Date().toISOString() });
      await vi.waitFor(() => expect(codexRead).toHaveBeenCalledTimes(1));
    } finally {
      service.dispose();
      await manager.dispose();
    }
  });
});
