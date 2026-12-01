import { useState } from "react";
import { ArrowClockwise, DownloadSimple, WarningCircle } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Elevated } from "@/lib/elevated";
import type { AppUpdateState } from "../../contracts/app-updates.ts";
import { updateKey, useAppUpdateStore } from "@/store/app-update-store";

/** One line per state; the notice carries no other text. */
export function appUpdateNoticeTitle(state: AppUpdateState): string {
  const version = state.availableVersion ? ` ${state.availableVersion}` : "";
  switch (state.phase) {
    case "downloading":
      return `Downloading Pipper${version}${state.progressPercent != null ? ` · ${state.progressPercent}%` : "…"}`;
    case "downloaded":
      return `Pipper${version} is ready`;
    case "failed":
      return "Pipper could not update";
    default:
      return `Pipper${version} is available`;
  }
}

export interface AppUpdateNoticeViewProps {
  state: AppUpdateState | null;
  dismissedVersion: string | null;
  onDismiss: () => void;
  onDownload: () => Promise<void>;
  onRetry: () => Promise<void>;
  /** Returns an error message when the restart could not start, otherwise null. */
  onRestart: () => Promise<string | null>;
}

/**
 * Launch-screen notice for a new release: a title and the one action that
 * moves it forward (download, restart, or retry).
 */
export function AppUpdateNoticeView({
  state,
  dismissedVersion,
  onDismiss,
  onDownload,
  onRetry,
  onRestart,
}: AppUpdateNoticeViewProps) {
  const [restartError, setRestartError] = useState<string | null>(null);

  if (!state) return null;
  const visible = ["available", "downloading", "downloaded", "failed"].includes(state.phase);
  if (!visible || updateKey(state) === dismissedVersion) return null;

  const failed = state.phase === "failed";

  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-[350] flex justify-start">
      <Elevated
        offset={2}
        role="status"
        aria-live="polite"
        data-pipper-id="app-update-notice"
        className="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border border-border/80 p-3 text-[13px]"
      >
        {failed ? (
          <WarningCircle size={18} weight="fill" className="mt-0.5 shrink-0 text-destructive" />
        ) : (
          <DownloadSimple size={18} className="mt-0.5 shrink-0 text-primary" />
        )}
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">{appUpdateNoticeTitle(state)}</p>
          {state.phase === "downloading" && state.progressPercent != null && (
            <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-200"
                style={{ width: `${state.progressPercent}%` }}
              />
            </div>
          )}
          {restartError && <p className="mt-1 text-destructive">{restartError}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {state.phase === "available" && (
              <Button
                size="sm"
                leadingIcon={DownloadSimple}
                onClick={() => void onDownload()}
                data-pipper-id="app-update-notice-download"
              >
                Download
              </Button>
            )}
            {state.phase === "downloaded" && (
              <Button size="sm" onClick={async () => setRestartError(await onRestart())}>
                Restart to update
              </Button>
            )}
            {failed && (
              <Button
                size="sm"
                variant="tertiary"
                leadingIcon={ArrowClockwise}
                onClick={() => void onRetry()}
              >
                Try again
              </Button>
            )}
            {/* A hidden notice does not stop a download already under way. */}
            <Button size="sm" variant="tertiary" onClick={onDismiss}>
              Later
            </Button>
          </div>
        </div>
      </Elevated>
    </div>
  );
}

/** Connects the notice to the app-wide update store. */
export function AppUpdateNotice() {
  const state = useAppUpdateStore((store) => store.state);
  const dismissedVersion = useAppUpdateStore((store) => store.dismissedVersion);
  const dismiss = useAppUpdateStore((store) => store.dismiss);
  const download = useAppUpdateStore((store) => store.download);
  const retry = useAppUpdateStore((store) => store.retry);
  const installAndRestart = useAppUpdateStore((store) => store.installAndRestart);
  return (
    <AppUpdateNoticeView
      state={state}
      dismissedVersion={dismissedVersion}
      onDismiss={dismiss}
      onDownload={download}
      onRetry={retry}
      onRestart={installAndRestart}
    />
  );
}
