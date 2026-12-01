import { describe, expect, test } from "vitest";
import type { AppUpdateState } from "../../contracts/app-updates.ts";
import { appUpdateToastFor } from "./app-update-toasts";

function state(overrides: Partial<AppUpdateState>): AppUpdateState {
  return {
    phase: "idle",
    currentVersion: "0.0.26",
    updatesEnabled: true,
    availableVersion: null,
    releaseNotes: null,
    progressPercent: null,
    error: null,
    lastCheckedAt: null,
    ...overrides,
  };
}

describe("appUpdateToastFor", () => {
  test("an available release offers a download", () => {
    expect(
      appUpdateToastFor(state({ phase: "available", availableVersion: "0.0.27" })),
    ).toMatchObject({
      kind: "available",
      title: "Pipper 0.0.27 is available",
      actionLabel: "Download",
    });
  });

  test("a downloaded release asks for a restart", () => {
    expect(
      appUpdateToastFor(state({ phase: "downloaded", availableVersion: "0.0.27" })),
    ).toMatchObject({ kind: "ready", title: "Pipper 0.0.27 is ready", actionLabel: "Restart" });
  });

  test("a failure the user is waiting on offers a retry", () => {
    expect(
      appUpdateToastFor(state({ phase: "failed", error: "offline", lastCheckedAt: "t1" })),
    ).toMatchObject({ kind: "failed", title: "Pipper could not update", actionLabel: "Try again" });
  });

  test("checking, downloading, idle, and up to date stay silent in the main window", () => {
    for (const phase of ["idle", "checking", "up_to_date", "downloading"] as const) {
      expect(appUpdateToastFor(state({ phase, availableVersion: "0.0.27" }))).toBeNull();
    }
  });

  test("the same moment keeps the same key, so repeated broadcasts do not re-toast", () => {
    const a = appUpdateToastFor(state({ phase: "downloaded", availableVersion: "0.0.27" }));
    const b = appUpdateToastFor(
      state({ phase: "downloaded", availableVersion: "0.0.27", lastCheckedAt: "later" }),
    );
    expect(a?.key).toBe(b?.key);
  });

  test("a new failure gets a new key, so a later failure is shown again", () => {
    const first = appUpdateToastFor(state({ phase: "failed", lastCheckedAt: "t1" }));
    const second = appUpdateToastFor(state({ phase: "failed", lastCheckedAt: "t2" }));
    expect(first?.key).not.toBe(second?.key);
  });
});
