import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const fake = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  const listeners = new Map<string, Listener[]>();
  // How the next check behaves. Like electron-updater, results are emitted
  // before checkForUpdates settles, and an error is emitted and then thrown.
  const calls = {
    checks: 0,
    downloads: 0,
    quits: [] as Array<[boolean, boolean]>,
    nextCheck: "silent" as "silent" | "up_to_date" | "error",
    nextDownload: "ok" as "ok" | "error",
  };
  const autoUpdater = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowDowngrade: true,
    allowPrerelease: true,
    logger: null as unknown,
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return autoUpdater;
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    removeAllListeners() {
      listeners.clear();
    },
    async checkForUpdates() {
      calls.checks += 1;
      if (calls.nextCheck === "silent") return null;
      autoUpdater.emit("checking-for-update");
      if (calls.nextCheck === "up_to_date") {
        autoUpdater.emit("update-not-available", { version: "0.0.25" });
        return null;
      }
      const error = new Error("net::ERR_INTERNET_DISCONNECTED");
      autoUpdater.emit("error", error);
      throw error;
    },
    async downloadUpdate() {
      calls.downloads += 1;
      if (calls.nextDownload === "error") {
        const error = new Error("sha512 checksum mismatch");
        autoUpdater.emit("error", error);
        throw error;
      }
      autoUpdater.emit("download-progress", { percent: 50 });
      autoUpdater.emit("update-downloaded", { version: "0.0.26", releaseNotes: null });
      return [];
    },
    quitAndInstall(isSilent: boolean, isForceRunAfter: boolean) {
      calls.quits.push([isSilent, isForceRunAfter]);
    },
  };
  return { autoUpdater, calls };
});

vi.mock("electron-updater", () => ({ autoUpdater: fake.autoUpdater }));

type AppUpdaterModule = typeof import("./app-updater.ts");
let AppUpdater: AppUpdaterModule["AppUpdater"];

beforeAll(async () => {
  ({ AppUpdater } = await import("./app-updater.ts"));
});

const NOW = "2026-11-30T12:00:00.000Z";

function build(enabled: boolean) {
  const broadcasts: string[] = [];
  const updater = new AppUpdater({
    currentVersion: "0.0.25",
    enabled,
    broadcast: (state) => broadcasts.push(state.phase),
    now: () => NOW,
  });
  return { updater, broadcasts };
}

describe("AppUpdater", () => {
  beforeEach(() => {
    fake.autoUpdater.removeAllListeners();
    fake.calls.checks = 0;
    fake.calls.quits = [];
    fake.calls.nextCheck = "silent";
    fake.calls.downloads = 0;
    fake.calls.nextDownload = "ok";
  });

  test("an unpackaged build never asks the feed for updates", async () => {
    const { updater } = build(false);
    updater.start();
    await updater.check();
    expect(fake.calls.checks).toBe(0);
    expect(updater.getState().phase).toBe("idle");
  });

  test("a found update waits for the user, and a downloaded one installs on quit", () => {
    const { updater } = build(true);
    updater.start();
    expect(fake.autoUpdater.autoDownload).toBe(false);
    expect(fake.autoUpdater.autoInstallOnAppQuit).toBe(true);
    expect(fake.autoUpdater.allowDowngrade).toBe(false);
  });

  test("downloading an offered update runs through to ready-to-install", async () => {
    const { updater, broadcasts } = build(true);
    updater.start();
    fake.autoUpdater.emit("update-available", { version: "0.0.26", releaseNotes: null });
    const state = await updater.download();
    expect(fake.calls.downloads).toBe(1);
    expect(broadcasts).toEqual(["available", "downloading", "downloading", "downloaded"]);
    expect(state.phase).toBe("downloaded");
  });

  test("nothing downloads when no update is offered", async () => {
    const { updater } = build(true);
    updater.start();
    await updater.download();
    expect(fake.calls.downloads).toBe(0);
    expect(updater.getState().phase).toBe("idle");
  });

  test("a failed download is always shown, even without a manual check", async () => {
    const { updater } = build(true);
    updater.start();
    fake.autoUpdater.emit("update-available", { version: "0.0.26", releaseNotes: null });
    fake.calls.nextDownload = "error";
    const state = await updater.download();
    expect(state.phase).toBe("failed");
    expect(state.availableVersion).toBe("0.0.26");
  });

  test("feed events drive the state the window receives", () => {
    const { updater, broadcasts } = build(true);
    updater.start();
    fake.autoUpdater.emit("checking-for-update");
    fake.autoUpdater.emit("update-available", {
      version: "0.0.26",
      releaseNotes: [{ version: "0.0.26", note: "Usage tab" }],
    });
    fake.autoUpdater.emit("download-progress", { percent: 55.4 });
    fake.autoUpdater.emit("update-downloaded", { version: "0.0.26", releaseNotes: null });

    expect(broadcasts).toEqual(["checking", "available", "downloading", "downloaded"]);
    expect(updater.getState()).toMatchObject({
      phase: "downloaded",
      availableVersion: "0.0.26",
      progressPercent: 100,
      lastCheckedAt: NOW,
    });
  });

  test("restarting before an update is downloaded throws and does not quit the app", () => {
    const { updater } = build(true);
    updater.start();
    expect(() => updater.installAndRestart()).toThrow(/No downloaded update/);
    expect(fake.calls.quits).toEqual([]);
  });

  test("restarting after a download installs the update and quits", () => {
    const { updater } = build(true);
    updater.start();
    fake.autoUpdater.emit("update-downloaded", { version: "0.0.26", releaseNotes: null });
    updater.installAndRestart();
    expect(fake.calls.quits).toEqual([[false, true]]);
  });

  test("a background check that fails offline stays quiet", async () => {
    const { updater, broadcasts } = build(true);
    updater.start();
    fake.calls.nextCheck = "error";
    const state = await updater.check();
    expect(state.phase).toBe("idle");
    expect(state.error).toContain("ERR_INTERNET_DISCONNECTED");
    expect(broadcasts).not.toContain("failed");
  });

  test("a check the user asked for reports its failure", async () => {
    const { updater } = build(true);
    updater.start();
    fake.calls.nextCheck = "error";
    const state = await updater.check({ manual: true });
    expect(state.phase).toBe("failed");
  });

  test("a check from the menu before startup still receives its result", async () => {
    const { updater } = build(true);
    fake.calls.nextCheck = "up_to_date";
    // No start(): the menu can fire before deferred startup wires listeners.
    const state = await updater.check({ manual: true });
    expect(state.phase).toBe("up_to_date");
  });
});
