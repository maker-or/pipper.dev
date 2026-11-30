import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowClockwise, ArrowDown, DownloadSimple, WarningCircle } from "@phosphor-icons/react";
import type { AppUpdateState } from "../../contracts/app-updates.ts";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { springs } from "@/lib/springs";
import { HEADER_TONE_COLOR } from "@/lib/workspace-tone";
import { cn } from "@/lib/utils";
import { useAppUpdateStore } from "@/store/app-update-store";

export type AppUpdateButtonKind = "available" | "downloading" | "ready" | "failed";

export interface AppUpdateButtonModel {
  kind: AppUpdateButtonKind;
  /** Tooltip and accessible name. */
  label: string;
  /** Theme color for the icon, ring, and tint. */
  color: string;
  /** 0–100 while downloading. */
  progress: number | null;
}

/** The header button for an update, or null when there is nothing to act on. */
export function appUpdateButtonFor(state: AppUpdateState | null): AppUpdateButtonModel | null {
  if (!state) return null;
  const version = state.availableVersion ? ` ${state.availableVersion}` : "";
  switch (state.phase) {
    case "available":
      return {
        kind: "available",
        label: `Download Pipper${version}`,
        color: HEADER_TONE_COLOR.stale,
        progress: null,
      };
    case "downloading":
      return {
        kind: "downloading",
        label: `Downloading Pipper${version} · ${state.progressPercent ?? 0}%`,
        color: HEADER_TONE_COLOR.stale,
        progress: state.progressPercent ?? 0,
      };
    case "downloaded":
      return {
        kind: "ready",
        label: `Restart to update to Pipper${version}`,
        color: HEADER_TONE_COLOR.ready,
        progress: null,
      };
    case "failed":
      return {
        kind: "failed",
        label: "Pipper could not update. Try again",
        color: "var(--destructive)",
        progress: null,
      };
    default:
      return null;
  }
}

const RING_SIZE = 22;
const RING_STROKE = 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** Download progress drawn around the icon. */
function ProgressRing({ progress, color }: { progress: number; color: string }) {
  return (
    <svg
      aria-hidden="true"
      width={RING_SIZE}
      height={RING_SIZE}
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      className="absolute -rotate-90"
    >
      <circle
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_RADIUS}
        fill="none"
        stroke={color}
        strokeOpacity={0.22}
        strokeWidth={RING_STROKE}
      />
      <motion.circle
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_RADIUS}
        fill="none"
        stroke={color}
        strokeWidth={RING_STROKE}
        strokeLinecap="round"
        strokeDasharray={RING_CIRCUMFERENCE}
        initial={false}
        animate={{ strokeDashoffset: RING_CIRCUMFERENCE * (1 - progress / 100) }}
        transition={springs.moderate}
      />
    </svg>
  );
}

function ButtonGlyph({ model }: { model: AppUpdateButtonModel }) {
  const reduceMotion = useReducedMotion();

  if (model.kind === "downloading") {
    return (
      <>
        <ProgressRing progress={model.progress ?? 0} color={model.color} />
        {/* The arrow keeps falling while bytes arrive. */}
        <motion.span
          className="flex"
          animate={reduceMotion ? undefined : { y: [-2, 2, -2] }}
          transition={
            reduceMotion ? undefined : { duration: 1.1, repeat: Infinity, ease: "easeInOut" }
          }
        >
          <ArrowDown size={11} weight="bold" />
        </motion.span>
      </>
    );
  }
  if (model.kind === "ready") return <ArrowClockwise size={15} weight="bold" />;
  if (model.kind === "failed") return <WarningCircle size={16} weight="fill" />;
  return <DownloadSimple size={16} weight="bold" />;
}

export interface AppUpdateButtonViewProps {
  state: AppUpdateState | null;
  onDownload: () => void;
  onRestart: () => void;
  onRetry: () => void;
}

/**
 * Persistent header control for an update, beside the project-threads button.
 * It stays until the update is installed, so a missed toast never hides one.
 */
export function AppUpdateButtonView({
  state,
  onDownload,
  onRestart,
  onRetry,
}: AppUpdateButtonViewProps) {
  const reduceMotion = useReducedMotion();
  const model = appUpdateButtonFor(state);

  const onClick = () => {
    if (!model) return;
    if (model.kind === "available") onDownload();
    else if (model.kind === "ready") onRestart();
    else if (model.kind === "failed") onRetry();
  };

  return (
    <AnimatePresence initial={false}>
      {model && (
        <motion.div
          key="app-update-button"
          className="relative"
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
          transition={springs.moderate}
        >
          <Tooltip content={model.label} side="bottom">
            <button
              type="button"
              onClick={onClick}
              aria-label={model.label}
              aria-busy={model.kind === "downloading"}
              data-pipper-id="app-update-button"
              data-update-state={model.kind}
              className={cn(
                "relative inline-flex size-8 items-center justify-center rounded-md outline-none transition-[background-color,filter] focus-visible:ring-2 focus-visible:ring-ring",
                model.kind === "downloading" ? "cursor-default" : "hover:brightness-110",
              )}
              style={{
                color: model.color,
                backgroundColor: `color-mix(in oklab, ${model.color} 16%, transparent)`,
              }}
            >
              {/* The glyph morphs between states rather than jumping. */}
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={model.kind}
                  className="relative flex items-center justify-center"
                  initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.5, rotate: -45 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0 }}
                  exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.5, rotate: 45 }}
                  transition={springs.fast}
                >
                  <ButtonGlyph model={model} />
                </motion.span>
              </AnimatePresence>

              {/* One pulse when the update becomes ready to install. */}
              {model.kind === "ready" && !reduceMotion && (
                <motion.span
                  key="ready-pulse"
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-md"
                  style={{ boxShadow: `0 0 0 2px ${model.color}` }}
                  initial={{ opacity: 0.9, scale: 1 }}
                  animate={{ opacity: 0, scale: 1.6 }}
                  transition={{ duration: 0.9, ease: "easeOut" }}
                />
              )}

              {/* A dot marks an update waiting to be downloaded. */}
              {model.kind === "available" && (
                <span
                  aria-hidden="true"
                  className="absolute right-1 top-1 size-1.5 rounded-full"
                  style={{ backgroundColor: model.color }}
                />
              )}
            </button>
          </Tooltip>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Connects the header button to the app-wide update store. */
export function AppUpdateButton() {
  const state = useAppUpdateStore((store) => store.state);
  const download = useAppUpdateStore((store) => store.download);
  const retry = useAppUpdateStore((store) => store.retry);
  const installAndRestart = useAppUpdateStore((store) => store.installAndRestart);

  const restart = async () => {
    const error = await installAndRestart();
    if (!error) return;
    toast({
      id: "app-update",
      icon: <WarningCircle size={18} weight="fill" className="text-destructive" />,
      title: "Pipper could not restart to update",
      duration: 10_000,
    });
  };

  return (
    <AppUpdateButtonView
      state={state}
      onDownload={() => void download()}
      onRetry={() => void retry()}
      onRestart={() => void restart()}
    />
  );
}
