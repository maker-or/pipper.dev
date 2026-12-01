import { useEffect, useState } from "react";
import type { AppUpdateState } from "../../contracts/app-updates.ts";
import { Button } from "@/components/ui/button";
import { Elevated } from "@/lib/elevated";
import { SettingRow } from "@/settings/setting-row";
import { useAppUpdateStore } from "@/store/app-update-store";

export type UpdatesAction = "check" | "download" | "restart" | "none";

export interface UpdatesSettingsModel {
  /** Line under "Pipper <version>". */
  status: string;
  action: UpdatesAction;
  actionLabel: string;
  /** The action is under way; the button shows it and is disabled. */
  busy: boolean;
}

/** What the Updates section says and offers, for each update state. */
export function updatesSettingsFor(state: AppUpdateState | null): UpdatesSettingsModel {
  if (!state) {
    return { status: "Loading…", action: "none", actionLabel: "", busy: false };
  }
  if (!state.updatesEnabled) {
    return {
      status: "Updates are off in development builds.",
      action: "none",
      actionLabel: "",
      busy: false,
    };
  }
  const version = state.availableVersion ? ` ${state.availableVersion}` : "";
  switch (state.phase) {
    case "checking":
      return {
        status: "Checking for updates…",
        action: "check",
        actionLabel: "Checking…",
        busy: true,
      };
    case "available":
      return {
        status: `Pipper${version} is available.`,
        action: "download",
        actionLabel: "Download",
        busy: false,
      };
    case "downloading":
      return {
        status: `Downloading Pipper${version} · ${state.progressPercent ?? 0}%`,
        action: "download",
        actionLabel: "Downloading…",
        busy: true,
      };
    case "downloaded":
      return {
        status: `Pipper${version} is ready. Restart to install it.`,
        action: "restart",
        actionLabel: "Restart to update",
        busy: false,
      };
    case "failed":
      return {
        status: "Pipper could not update.",
        action: state.availableVersion ? "download" : "check",
        actionLabel: "Try again",
        busy: false,
      };
    case "up_to_date":
      return {
        status: "You have the latest version.",
        action: "check",
        actionLabel: "Check for updates",
        busy: false,
      };
    default:
      return {
        status: "Updates are checked automatically.",
        action: "check",
        actionLabel: "Check for updates",
        busy: false,
      };
  }
}

export interface UpdatesViewBodyProps {
  state: AppUpdateState | null;
  onCheck: () => Promise<void>;
  onDownload: () => Promise<void>;
  /** Returns an error message when the restart could not start, otherwise null. */
  onRestart: () => Promise<string | null>;
}

export function UpdatesViewBody({ state, onCheck, onDownload, onRestart }: UpdatesViewBodyProps) {
  const [restartError, setRestartError] = useState<string | null>(null);
  const model = updatesSettingsFor(state);

  const run = async () => {
    if (model.action === "check") await onCheck();
    else if (model.action === "download") await onDownload();
    else if (model.action === "restart") setRestartError(await onRestart());
  };

  return (
    <>
      <Elevated offset={1} className="overflow-hidden rounded-xl border border-border/70">
        <SettingRow
          title={state ? `Pipper ${state.currentVersion}` : "Pipper"}
          description={model.status}
        >
          {model.action !== "none" && (
            <Button
              size="sm"
              variant={model.action === "check" ? "secondary" : undefined}
              disabled={model.busy}
              onClick={() => void run()}
              data-pipper-id="settings-update-action"
            >
              {model.actionLabel}
            </Button>
          )}
        </SettingRow>
        {state?.phase === "downloading" && (
          <div className="px-4 pb-4">
            <div className="h-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-200"
                style={{ width: `${state.progressPercent ?? 0}%` }}
              />
            </div>
          </div>
        )}
      </Elevated>
      {restartError && (
        <p className="mt-2 text-[11px] text-destructive" role="alert">
          {restartError}
        </p>
      )}
    </>
  );
}

/** Settings → Updates. Settings is its own window, so it subscribes here. */
export function UpdatesView() {
  const state = useAppUpdateStore((store) => store.state);
  const initialize = useAppUpdateStore((store) => store.initialize);
  const check = useAppUpdateStore((store) => store.check);
  const download = useAppUpdateStore((store) => store.download);
  const installAndRestart = useAppUpdateStore((store) => store.installAndRestart);

  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    void initialize().then((off) => {
      if (cancelled) off();
      else dispose = off;
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [initialize]);

  return (
    <UpdatesViewBody
      state={state}
      onCheck={check}
      onDownload={download}
      onRestart={installAndRestart}
    />
  );
}
