/**
 * Application update state shared by the main process and the renderer.
 * The main process derives it from electron-updater events; the renderer reads
 * it and asks for a check, a download, or a restart. Downloads start only when
 * the user asks; a downloaded update also installs on the next quit.
 */

export const APP_UPDATE_PHASES = [
  "idle",
  "checking",
  "up_to_date",
  "available",
  "downloading",
  "downloaded",
  "failed",
] as const;

export type AppUpdatePhase = (typeof APP_UPDATE_PHASES)[number];

export interface AppUpdateState {
  phase: AppUpdatePhase;
  currentVersion: string;
  /** False in development builds, which have no update feed. */
  updatesEnabled: boolean;
  /** Version offered by the feed, set from the first "available" event onward. */
  availableVersion: string | null;
  /** Release notes for `availableVersion`, when the feed provides them. */
  releaseNotes: string | null;
  /** Download progress 0–100 while downloading; null otherwise. */
  progressPercent: number | null;
  error: string | null;
  lastCheckedAt: string | null;
}
