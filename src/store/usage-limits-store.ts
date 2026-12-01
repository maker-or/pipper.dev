import { create } from "zustand";
import type { UsageLimitsSnapshot } from "../../contracts/usage-limits.ts";

interface UsageLimitsState {
  snapshot: UsageLimitsSnapshot | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  load: () => Promise<void>;
  refresh: (instanceId?: string) => Promise<void>;
  setViewOpen: (open: boolean) => void;
  trackOpened: () => void;
}

export const useUsageLimitsStore = create<UsageLimitsState>((set, get) => ({
  snapshot: null,
  loading: false,
  refreshing: false,
  error: null,

  load: async () => {
    const api = window.omni?.usageLimits;
    if (!api) return;
    if (!get().snapshot) set({ loading: true, error: null });
    try {
      const snapshot = await api.getSnapshot();
      set({ snapshot, loading: false, error: null });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : "Could not load usage limits.",
      });
    }
  },

  refresh: async (instanceId) => {
    const api = window.omni?.usageLimits;
    if (!api) return;
    set({ refreshing: true, error: null });
    try {
      await api.refresh(instanceId);
      const snapshot = await api.getSnapshot();
      set({ snapshot, refreshing: false, error: null });
    } catch (err) {
      set({
        refreshing: false,
        error: err instanceof Error ? err.message : "Could not refresh usage limits.",
      });
    }
  },

  setViewOpen: (open) => {
    void window.omni?.usageLimits?.setViewOpen?.(open);
  },

  trackOpened: () => {
    void window.omni?.usageLimits?.trackOpened?.();
  },
}));

if (typeof window !== "undefined" && window.omni?.usageLimits?.onChange) {
  window.omni.usageLimits.onChange((snapshot) => {
    useUsageLimitsStore.setState({ snapshot, loading: false, error: null });
  });
}
