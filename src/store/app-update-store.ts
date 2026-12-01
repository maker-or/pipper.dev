import { create } from "zustand";
import type { AppUpdateState } from "../../contracts/app-updates.ts";

interface AppUpdateStore {
  state: AppUpdateState | null;
  /** Offer dismissed for this session (see `updateKey`). A newer version shows again. */
  dismissedVersion: string | null;
  initialize: () => Promise<() => void>;
  check: () => Promise<void>;
  /** Starts downloading the offered update. */
  download: () => Promise<void>;
  /** After a failure: download again if an update was offered, otherwise re-check. */
  retry: () => Promise<void>;
  installAndRestart: () => Promise<string | null>;
  dismiss: () => void;
}

/** Electron prefixes IPC errors with "Error invoking remote method …"; keep the reason. */
function ipcErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  return error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") || fallback;
}

/** Key for the offer on screen; a failure with no known version still has one. */
export function updateKey(state: AppUpdateState | null): string {
  return state?.availableVersion ?? "unknown";
}

export const useAppUpdateStore = create<AppUpdateStore>((set, get) => ({
  state: null,
  dismissedVersion: null,

  initialize: async () => {
    const api = window.omni?.appUpdate;
    if (!api) return () => undefined;
    set({ state: await api.getState() });
    const off = api.onStateChanged((state) => set({ state }));
    return () => off();
  },

  check: async () => {
    const api = window.omni?.appUpdate;
    if (!api) return;
    set({ state: await api.check() });
  },

  download: async () => {
    const api = window.omni?.appUpdate;
    if (!api) return;
    set({ state: await api.download() });
  },

  retry: async () => {
    if (get().state?.availableVersion) await get().download();
    else await get().check();
  },

  /** Returns an error message when the restart could not start, otherwise null. */
  installAndRestart: async () => {
    try {
      await window.omni.appUpdate.installAndRestart();
      return null;
    } catch (error) {
      return ipcErrorMessage(error, "Could not restart to install the update.");
    }
  },

  dismiss: () => set({ dismissedVersion: updateKey(get().state) }),
}));
