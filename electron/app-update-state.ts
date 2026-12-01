import type { AppUpdateState } from "../contracts/app-updates.ts";

/** Events emitted by electron-updater, reduced to the state the UI shows. */
export type AppUpdateEvent =
  | { type: "checking"; at: string }
  | { type: "up_to_date"; at: string }
  | { type: "available"; version: string; releaseNotes: string | null; at: string }
  /** The user asked to download the offered update. */
  | { type: "download_started" }
  | { type: "progress"; percent: number }
  | { type: "downloaded"; version: string; releaseNotes: string | null; at: string }
  /**
   * `quiet` marks a failure nobody asked about: a background check while
   * offline, or against a feed with no release yet. It is recorded, not shown,
   * unless an update was already on its way.
   */
  | { type: "failed"; message: string; at: string; quiet?: boolean };

/** Phases where an update is on its way; a re-check must not interrupt them. */
function isUpdateInProgress(state: AppUpdateState): boolean {
  return (
    state.phase === "available" || state.phase === "downloading" || state.phase === "downloaded"
  );
}

export function createIdleAppUpdateState(
  currentVersion: string,
  updatesEnabled = true,
): AppUpdateState {
  return {
    phase: "idle",
    currentVersion,
    updatesEnabled,
    availableVersion: null,
    releaseNotes: null,
    progressPercent: null,
    error: null,
    lastCheckedAt: null,
  };
}

/** Failure text that is safe to show: one line, bounded, no stack traces. */
export function summarizeUpdateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/\s+/g, " ").trim().slice(0, 300) || "The update failed.";
}

/**
 * Pure transition from an updater event to the next state.
 *
 * An update that is available, downloading, or downloaded is kept while the
 * feed is re-checked, so a periodic check cannot hide it.
 */
export function reduceAppUpdateEvent(state: AppUpdateState, event: AppUpdateEvent): AppUpdateState {
  switch (event.type) {
    case "checking":
      if (isUpdateInProgress(state)) return { ...state, lastCheckedAt: event.at };
      return { ...state, phase: "checking", error: null, lastCheckedAt: event.at };

    case "up_to_date":
      // Nothing newer while an offer is open means the release was pulled, so
      // the offer clears; an update already on disk still installs.
      if (state.phase === "downloaded") return { ...state, lastCheckedAt: event.at };
      return {
        ...state,
        phase: "up_to_date",
        availableVersion: null,
        releaseNotes: null,
        progressPercent: null,
        error: null,
        lastCheckedAt: event.at,
      };

    case "available":
      // A re-check that finds the same release must not reset a download that
      // is running or finished.
      if (
        (state.phase === "downloading" || state.phase === "downloaded") &&
        state.availableVersion === event.version
      ) {
        return { ...state, lastCheckedAt: event.at };
      }
      return {
        ...state,
        phase: "available",
        availableVersion: event.version,
        releaseNotes: event.releaseNotes,
        progressPercent: null,
        error: null,
        lastCheckedAt: event.at,
      };

    case "download_started":
      // Only an offered update (or one whose download failed) can start.
      if (!state.availableVersion) return state;
      if (state.phase !== "available" && state.phase !== "failed") return state;
      return { ...state, phase: "downloading", progressPercent: 0, error: null };

    case "progress":
      if (state.phase !== "available" && state.phase !== "downloading") return state;
      return {
        ...state,
        phase: "downloading",
        progressPercent: Math.min(100, Math.max(0, Math.round(event.percent))),
      };

    case "downloaded":
      return {
        ...state,
        phase: "downloaded",
        availableVersion: event.version,
        releaseNotes: event.releaseNotes,
        progressPercent: 100,
        error: null,
        lastCheckedAt: event.at,
      };

    case "failed":
      // A failed re-check must not discard an update that is ready to install.
      if (state.phase === "downloaded") return { ...state, lastCheckedAt: event.at };
      // A background failure with nothing on its way stays out of sight.
      if (event.quiet && !isUpdateInProgress(state)) {
        return {
          ...state,
          phase: "idle",
          progressPercent: null,
          error: event.message,
          lastCheckedAt: event.at,
        };
      }
      return {
        ...state,
        phase: "failed",
        progressPercent: null,
        error: event.message,
        lastCheckedAt: event.at,
      };
  }
}
