import { useEffect, useRef } from "react";
import { ArrowClockwise, DownloadSimple, WarningCircle } from "@phosphor-icons/react";
import type { AppUpdateState } from "../../contracts/app-updates.ts";
import { toast } from "@/components/ui/toast";
import { useAppUpdateStore } from "@/store/app-update-store";

export interface AppUpdateToast {
  /** Identifies this toast; a change means a new toast is due. */
  key: string;
  kind: "available" | "ready" | "failed";
  title: string;
  actionLabel: string;
}

/**
 * The toast the main window shows for an update, or null. It announces each
 * moment once; the tab-bar update button stays visible afterward, so a missed
 * toast never hides an update. Background failures never reach "failed"
 * (see app-update-state.ts).
 */
export function appUpdateToastFor(state: AppUpdateState | null): AppUpdateToast | null {
  if (!state) return null;
  const version = state.availableVersion;
  if (state.phase === "available" && version) {
    return {
      key: `available:${version}`,
      kind: "available",
      title: `Pipper ${version} is available`,
      actionLabel: "Download",
    };
  }
  if (state.phase === "downloaded" && version) {
    return {
      key: `ready:${version}`,
      kind: "ready",
      title: `Pipper ${version} is ready`,
      actionLabel: "Restart",
    };
  }
  if (state.phase === "failed") {
    return {
      key: `failed:${state.lastCheckedAt ?? ""}`,
      kind: "failed",
      title: "Pipper could not update",
      actionLabel: "Try again",
    };
  }
  return null;
}

const TOAST_ID = "app-update";
/** The tab-bar button persists, so toasts can step aside. */
const TOAST_DURATION_MS = 10_000;

const TOAST_ICONS = {
  available: <DownloadSimple size={18} className="text-primary" />,
  ready: <ArrowClockwise size={18} className="text-primary" />,
  failed: <WarningCircle size={18} weight="fill" className="text-destructive" />,
} as const;

/**
 * Main-window update announcements through the app's toaster. The persistent
 * control is AppUpdateButton in the header; the launch window has its own
 * notice (app-update-notice.tsx).
 */
export function AppUpdateToasts() {
  const state = useAppUpdateStore((store) => store.state);
  const download = useAppUpdateStore((store) => store.download);
  const retry = useAppUpdateStore((store) => store.retry);
  const installAndRestart = useAppUpdateStore((store) => store.installAndRestart);
  const shownKey = useRef<string | null>(null);

  useEffect(() => {
    const next = appUpdateToastFor(state);
    if (!next || next.key === shownKey.current) return;
    shownKey.current = next.key;
    toast({
      id: TOAST_ID,
      icon: TOAST_ICONS[next.kind],
      title: next.title,
      duration: TOAST_DURATION_MS,
      action: {
        label: next.actionLabel,
        onClick: () => {
          if (next.kind === "available") return void download();
          if (next.kind === "failed") return void retry();
          void installAndRestart().then((error) => {
            if (!error) return;
            toast({
              id: TOAST_ID,
              icon: TOAST_ICONS.failed,
              title: "Pipper could not restart to update",
              duration: TOAST_DURATION_MS,
            });
          });
        },
      },
    });
  }, [state, download, retry, installAndRestart]);

  return null;
}
