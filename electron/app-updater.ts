import { autoUpdater, type UpdateInfo } from "electron-updater";
import type { AppUpdateState } from "../contracts/app-updates.ts";
import {
  createIdleAppUpdateState,
  reduceAppUpdateEvent,
  summarizeUpdateError,
  type AppUpdateEvent,
} from "./app-update-state.ts";

const CHECK_INTERVAL_MS = 5 * 60 * 60 * 1000;

function releaseNotesText(info: UpdateInfo): string | null {
  const notes = info.releaseNotes;
  if (typeof notes === "string") return notes.trim() || null;
  if (Array.isArray(notes)) {
    const joined = notes
      .map((note) => note.note?.trim())
      .filter(Boolean)
      .join("\n\n");
    return joined || null;
  }
  return null;
}

export interface AppUpdaterOptions {
  currentVersion: string;
  /** False for unpackaged builds: electron-updater has no feed to read. */
  enabled: boolean;
  broadcast: (state: AppUpdateState) => void;
  now?: () => string;
}

/**
 * Owns the application's update lifecycle on top of electron-updater.
 *
 * Feed, signature checks, delta downloads, and the install step all come from
 * electron-updater and the publish settings in electron-builder.yml. A found
 * update waits for the user to download it; once downloaded it installs when
 * the user restarts, or on the next normal quit.
 */
export class AppUpdater {
  private readonly options: AppUpdaterOptions;
  private state: AppUpdateState;
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  /** Checks a user started and that are still running. Their failures are shown. */
  private manualChecksInFlight = 0;
  /** A user-started download; its failure is always shown. */
  private downloadInFlight: Promise<AppUpdateState> | null = null;

  constructor(options: AppUpdaterOptions) {
    this.options = options;
    this.state = createIdleAppUpdateState(options.currentVersion, options.enabled);
  }

  getState(): AppUpdateState {
    return structuredClone(this.state);
  }

  start(): void {
    if (this.started || !this.options.enabled) return;
    this.started = true;

    // The user starts downloads (tab bar, launch notice, Settings).
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.logger = console;

    autoUpdater.on("checking-for-update", () =>
      this.dispatch({ type: "checking", at: this.now() }),
    );
    autoUpdater.on("update-not-available", () =>
      this.dispatch({ type: "up_to_date", at: this.now() }),
    );
    autoUpdater.on("update-available", (info: UpdateInfo) =>
      this.dispatch({
        type: "available",
        version: info.version,
        releaseNotes: releaseNotesText(info),
        at: this.now(),
      }),
    );
    autoUpdater.on("download-progress", (progress) =>
      this.dispatch({ type: "progress", percent: progress.percent }),
    );
    autoUpdater.on("update-downloaded", (info: UpdateInfo) =>
      this.dispatch({
        type: "downloaded",
        version: info.version,
        releaseNotes: releaseNotesText(info),
        at: this.now(),
      }),
    );
    autoUpdater.on("error", (error: Error) =>
      this.dispatch({
        type: "failed",
        message: summarizeUpdateError(error),
        at: this.now(),
        // Offline launches and background checks must not nag; a check the
        // user started, or a download already under way, still reports.
        quiet: this.manualChecksInFlight === 0 && !this.downloadInFlight,
      }),
    );

    this.timer = setInterval(() => void this.check(), CHECK_INTERVAL_MS);
  }

  /**
   * Asks the feed for a newer release. Results arrive as events, and
   * electron-updater emits them before this resolves, so the returned state
   * already reflects the check. `manual` marks a check the user asked for.
   */
  async check(options: { manual?: boolean } = {}): Promise<AppUpdateState> {
    if (!this.options.enabled) return this.getState();
    // A check can come from the menu before deferred startup wires the
    // listeners; without them its result would be lost.
    this.start();
    if (options.manual) this.manualChecksInFlight += 1;
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      // electron-updater also emits "error"; the event carries the UI message.
      console.warn("[AppUpdate] Check failed:", error);
    } finally {
      if (options.manual) this.manualChecksInFlight -= 1;
    }
    return this.getState();
  }

  /**
   * Downloads the offered update. Progress and completion arrive as events.
   * A second call while one is running returns the same download.
   */
  download(): Promise<AppUpdateState> {
    if (!this.options.enabled) return Promise.resolve(this.getState());
    if (this.downloadInFlight) return this.downloadInFlight;
    const { phase, availableVersion } = this.state;
    if (!availableVersion || (phase !== "available" && phase !== "failed")) {
      return Promise.resolve(this.getState());
    }
    this.dispatch({ type: "download_started" });
    this.downloadInFlight = (async () => {
      try {
        await autoUpdater.downloadUpdate();
      } catch (error) {
        // electron-updater also emits "error"; the event carries the UI message.
        console.warn("[AppUpdate] Download failed:", error);
      } finally {
        this.downloadInFlight = null;
      }
      return this.getState();
    })();
    return this.downloadInFlight;
  }

  /**
   * Quits and installs a downloaded update. Throws when nothing is ready, so
   * the caller never quits the app for an update that is not on disk.
   */
  installAndRestart(): void {
    if (this.state.phase !== "downloaded") {
      throw new Error("No downloaded update is ready to install.");
    }
    autoUpdater.quitAndInstall(false, true);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private dispatch(event: AppUpdateEvent): void {
    this.state = reduceAppUpdateEvent(this.state, event);
    this.options.broadcast(this.getState());
  }

  private now(): string {
    return this.options.now?.() ?? new Date().toISOString();
  }
}
