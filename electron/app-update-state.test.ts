import { describe, expect, test } from "vitest";
import {
  createIdleAppUpdateState,
  reduceAppUpdateEvent,
  summarizeUpdateError,
} from "./app-update-state.ts";

const AT = "2026-11-30T12:00:00.000Z";
const start = () => createIdleAppUpdateState("0.0.25");

describe("reduceAppUpdateEvent", () => {
  test("walks from an available release through download to ready-to-install", () => {
    let state = reduceAppUpdateEvent(start(), { type: "checking", at: AT });
    expect(state.phase).toBe("checking");

    state = reduceAppUpdateEvent(state, {
      type: "available",
      version: "0.0.26",
      releaseNotes: "Usage tab redesign",
      at: AT,
    });
    expect(state).toMatchObject({ phase: "available", availableVersion: "0.0.26" });

    state = reduceAppUpdateEvent(state, { type: "progress", percent: 41.6 });
    expect(state).toMatchObject({ phase: "downloading", progressPercent: 42 });

    state = reduceAppUpdateEvent(state, {
      type: "downloaded",
      version: "0.0.26",
      releaseNotes: "Usage tab redesign",
      at: AT,
    });
    expect(state).toMatchObject({ phase: "downloaded", progressPercent: 100, error: null });
  });

  test("a background re-check keeps a downloaded update instead of hiding it", () => {
    let state = reduceAppUpdateEvent(start(), {
      type: "downloaded",
      version: "0.0.26",
      releaseNotes: null,
      at: AT,
    });
    state = reduceAppUpdateEvent(state, { type: "checking", at: AT });
    expect(state.phase).toBe("downloaded");
    state = reduceAppUpdateEvent(state, { type: "up_to_date", at: AT });
    expect(state.phase).toBe("downloaded");
    expect(state.availableVersion).toBe("0.0.26");
  });

  test("a feed that reports nothing newer clears a stale offer", () => {
    let state = reduceAppUpdateEvent(start(), {
      type: "available",
      version: "0.0.26",
      releaseNotes: "notes",
      at: AT,
    });
    state = reduceAppUpdateEvent(state, { type: "up_to_date", at: AT });
    expect(state).toMatchObject({
      phase: "up_to_date",
      availableVersion: null,
      releaseNotes: null,
    });
  });

  test("a failed check reports one bounded line and keeps the current version", () => {
    const state = reduceAppUpdateEvent(start(), {
      type: "failed",
      message: summarizeUpdateError(new Error("code signature\n invalid ".repeat(40))),
      at: AT,
    });
    expect(state.phase).toBe("failed");
    expect(state.currentVersion).toBe("0.0.25");
    expect(state.error).not.toContain("\n");
    expect(state.error!.length).toBeLessThanOrEqual(300);
  });

  test("a background failure with nothing on its way is recorded but not shown", () => {
    const state = reduceAppUpdateEvent(start(), {
      type: "failed",
      message: "net::ERR_INTERNET_DISCONNECTED",
      at: AT,
      quiet: true,
    });
    expect(state.phase).toBe("idle");
    expect(state.error).toBe("net::ERR_INTERNET_DISCONNECTED");
  });

  test("a failure during a download is shown even if it came from a background check", () => {
    let state = reduceAppUpdateEvent(start(), {
      type: "available",
      version: "0.0.26",
      releaseNotes: null,
      at: AT,
    });
    state = reduceAppUpdateEvent(state, { type: "progress", percent: 30 });
    state = reduceAppUpdateEvent(state, {
      type: "failed",
      message: "sha512 checksum mismatch",
      at: AT,
      quiet: true,
    });
    expect(state.phase).toBe("failed");
  });

  test("a periodic re-check does not interrupt a download in progress", () => {
    let state = reduceAppUpdateEvent(start(), {
      type: "available",
      version: "0.0.26",
      releaseNotes: null,
      at: AT,
    });
    state = reduceAppUpdateEvent(state, { type: "progress", percent: 30 });
    state = reduceAppUpdateEvent(state, { type: "checking", at: AT });
    expect(state).toMatchObject({ phase: "downloading", progressPercent: 30 });
  });

  test("a failed re-check never discards an update that is ready to install", () => {
    let state = reduceAppUpdateEvent(start(), {
      type: "downloaded",
      version: "0.0.26",
      releaseNotes: null,
      at: AT,
    });
    state = reduceAppUpdateEvent(state, { type: "failed", message: "offline", at: AT });
    expect(state.phase).toBe("downloaded");
  });

  test("starting a download needs an offered version", () => {
    expect(reduceAppUpdateEvent(start(), { type: "download_started" }).phase).toBe("idle");
    const offered = reduceAppUpdateEvent(start(), {
      type: "available",
      version: "0.0.26",
      releaseNotes: null,
      at: AT,
    });
    expect(reduceAppUpdateEvent(offered, { type: "download_started" })).toMatchObject({
      phase: "downloading",
      progressPercent: 0,
    });
  });

  test("a re-check that finds the same release keeps a running download", () => {
    let state = reduceAppUpdateEvent(start(), {
      type: "available",
      version: "0.0.26",
      releaseNotes: null,
      at: AT,
    });
    state = reduceAppUpdateEvent(state, { type: "download_started" });
    state = reduceAppUpdateEvent(state, { type: "progress", percent: 60 });
    state = reduceAppUpdateEvent(state, {
      type: "available",
      version: "0.0.26",
      releaseNotes: null,
      at: AT,
    });
    expect(state).toMatchObject({ phase: "downloading", progressPercent: 60 });
  });

  test("development builds say so in their state", () => {
    expect(createIdleAppUpdateState("0.0.26", false).updatesEnabled).toBe(false);
  });

  test("progress events outside a download do not change the phase", () => {
    const state = reduceAppUpdateEvent(start(), { type: "progress", percent: 10 });
    expect(state.phase).toBe("idle");
    expect(state.progressPercent).toBeNull();
  });
});

describe("summarizeUpdateError", () => {
  test("gives a readable fallback for an empty error", () => {
    expect(summarizeUpdateError("")).toBe("The update failed.");
  });
});
