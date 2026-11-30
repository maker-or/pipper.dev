import { EventEmitter } from "node:events";
import { beforeAll, expect, test, vi } from "vitest";
import type { OmniApi } from "./preload.ts";

const bridge = vi.hoisted(() => ({ exposeInMainWorld: vi.fn() }));
const ipc = Object.assign(new EventEmitter(), {
  invoke: vi.fn(async () => undefined),
});
vi.mock("electron", () => ({ contextBridge: bridge, ipcRenderer: ipc }));

let api: OmniApi;
beforeAll(async () => {
  await import("./preload.ts");
  api = bridge.exposeInMainWorld.mock.calls.find(([name]) => name === "omni")![1] as OmniApi;
});

test("exposes usageLimits IPC methods and cleans up onChange listeners", async () => {
  ipc.invoke.mockClear();
  await api.usageLimits.getSnapshot();
  expect(ipc.invoke).toHaveBeenCalledWith("usageLimits:getSnapshot");

  await api.usageLimits.refresh("codex-acp:work");
  expect(ipc.invoke).toHaveBeenCalledWith("usageLimits:refresh", "codex-acp:work");

  await api.usageLimits.setViewOpen(true);
  expect(ipc.invoke).toHaveBeenCalledWith("usageLimits:setViewOpen", true);

  await api.usageLimits.trackOpened();
  expect(ipc.invoke).toHaveBeenCalledWith("usageLimits:trackOpened");

  const listener = vi.fn();
  const unsubscribe = api.usageLimits.onChange(listener);
  const snapshot = { accounts: [], refreshedAt: "2026-11-30T10:00:00.000Z" };
  ipc.emit("usageLimits:changed", {}, snapshot);
  expect(listener).toHaveBeenCalledWith(snapshot);

  unsubscribe();
  ipc.emit("usageLimits:changed", {}, snapshot);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(ipc.listenerCount("usageLimits:changed")).toBe(0);
});

test("routes native open-usage menu event and cleans up listener", () => {
  const onOpen = vi.fn();
  const unsubscribe = api.tabs.onOpenUsage(onOpen);

  ipc.emit("tabs:openUsage");
  expect(onOpen).toHaveBeenCalledTimes(1);

  unsubscribe();
  ipc.emit("tabs:openUsage");
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(ipc.listenerCount("tabs:openUsage")).toBe(0);
});
