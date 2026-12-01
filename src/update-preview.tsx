import { StrictMode, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { toast as sonnerToast } from "sonner";
import "@/index.css";
import type { AppUpdateState } from "../contracts/app-updates.ts";
import { AppUpdateButtonView } from "@/components/app-update-button";
import { AppUpdateNoticeView } from "@/components/app-update-notice";
import { appUpdateToastFor } from "@/components/app-update-toasts";
import { ErrorBoundary } from "@/components/error-boundary";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { Toaster } from "@/components/ui/toaster";
import { IconProvider } from "@/lib/icon-context";
import { ShapeProvider } from "@/lib/shape-context";
import { SurfaceProvider } from "@/lib/surface-context";
import { ThemeProvider, useTheme } from "@/lib/theme";
import { UpdatesViewBody } from "@/settings/updates-view";
import {
  ArrowClockwise,
  ClockCounterClockwise,
  DownloadSimple,
  SidebarSimple,
  WarningCircle,
} from "@phosphor-icons/react";

/**
 * Dev-only preview of the application-update UI in every state, rendered with
 * the real components. Served by `bunx vite` at /update-preview.html; it is not
 * part of the app build.
 */

function updateState(overrides: Partial<AppUpdateState>): AppUpdateState {
  return {
    phase: "idle",
    currentVersion: "0.0.26",
    updatesEnabled: true,
    availableVersion: "0.0.27",
    releaseNotes: null,
    progressPercent: null,
    error: null,
    lastCheckedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const STATES: Array<{ label: string; state: AppUpdateState }> = [
  { label: "Available", state: updateState({ phase: "available" }) },
  { label: "Downloading", state: updateState({ phase: "downloading", progressPercent: 42 }) },
  { label: "Ready", state: updateState({ phase: "downloaded", progressPercent: 100 }) },
  {
    label: "Failed",
    state: updateState({ phase: "failed", availableVersion: null, error: "offline" }),
  },
];

const noop = () => undefined;
const asyncNoop = async () => undefined;

/** A window-shaped box that contains the components' fixed positioning. */
function WindowFrame({
  title,
  height = 260,
  children,
}: {
  title: string;
  height?: number;
  children: ReactNode;
}) {
  return (
    <div
      className="relative overflow-hidden rounded-xl border border-border bg-surface-1"
      style={{ transform: "translateZ(0)", height }}
    >
      <div className="flex h-8 items-center gap-1.5 border-b border-border px-3">
        <span className="size-2.5 rounded-full bg-muted" />
        <span className="size-2.5 rounded-full bg-muted" />
        <span className="size-2.5 rounded-full bg-muted" />
        <span className="ml-2 text-[11px] text-muted-foreground">{title}</span>
      </div>
      {children}
    </div>
  );
}

/** The main-window header: tabs on the left, then update, threads, and panel buttons. */
function HeaderBar({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-12 items-center gap-2 border-b border-border px-3">
      <div className="flex flex-1 items-center gap-1.5">
        <span className="rounded-full bg-muted px-3 py-1 text-[12px]">Thread</span>
        <span className="rounded-full px-3 py-1 text-[12px] text-muted-foreground">Terminal</span>
      </div>
      <div className="flex items-center gap-1">
        {children}
        <span className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground">
          <ClockCounterClockwise size={16} weight="duotone" />
        </span>
        <span className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground">
          <SidebarSimple size={16} className="-scale-x-100" />
        </span>
      </div>
    </div>
  );
}

/** Live demo: available → (click) downloading → ready → (click) restarted. */
function LiveHeaderDemo() {
  const [state, setState] = useState(() => updateState({ phase: "available" }));
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
    },
    [],
  );

  const download = () => {
    setState((s) => ({ ...s, phase: "downloading", progressPercent: 0 }));
    timer.current = setInterval(() => {
      setState((s) => {
        const next = Math.min(100, (s.progressPercent ?? 0) + 7);
        if (next >= 100) {
          if (timer.current) clearInterval(timer.current);
          return { ...s, phase: "downloaded", progressPercent: 100 };
        }
        return { ...s, progressPercent: next };
      });
    }, 220);
  };

  return (
    <div>
      <WindowFrame title="Main window · live demo" height={130}>
        <HeaderBar>
          <AppUpdateButtonView
            state={state}
            onDownload={download}
            onRestart={() => setState(updateState({ phase: "up_to_date" }))}
            onRetry={noop}
          />
        </HeaderBar>
        <p className="px-4 pt-3 text-[12px] text-muted-foreground" data-pipper-id="live-phase">
          {state.phase === "up_to_date"
            ? "Restarted on 0.0.27. The button is gone."
            : `State: ${state.phase}${state.phase === "downloading" ? ` ${state.progressPercent}%` : ""}`}
        </p>
      </WindowFrame>
      <Button
        size="sm"
        variant="tertiary"
        className="mt-2"
        onClick={() => {
          if (timer.current) clearInterval(timer.current);
          setState(updateState({ phase: "available" }));
        }}
        data-pipper-id="live-reset"
      >
        Reset demo
      </Button>
    </div>
  );
}

const TOAST_ID = "app-update";
const TOAST_ICONS = {
  available: <DownloadSimple size={18} className="text-primary" />,
  ready: <ArrowClockwise size={18} className="text-primary" />,
  failed: <WarningCircle size={18} weight="fill" className="text-destructive" />,
} as const;

function showToast(state: AppUpdateState) {
  const next = appUpdateToastFor(state);
  if (!next) return;
  sonnerToast.dismiss(TOAST_ID);
  toast({
    id: TOAST_ID,
    icon: TOAST_ICONS[next.kind],
    title: next.title,
    duration: Number.POSITIVE_INFINITY,
    action: { label: next.actionLabel, onClick: noop },
  });
}

function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="mb-10">
      <h2 className="mb-1 text-[15px] font-semibold">{title}</h2>
      <p className="mb-3 text-[12px] text-muted-foreground">{note}</p>
      {children}
    </section>
  );
}

function Preview() {
  const { resolvedTheme, setTheme } = useTheme();

  useEffect(() => {
    showToast(STATES[0]!.state);
  }, []);

  return (
    <div className="min-h-screen bg-surface-1 px-8 py-8 text-foreground">
      <header className="mb-6 flex items-center justify-between gap-4">
        <h1 className="text-[20px] font-semibold tracking-[-0.02em]">Update UI</h1>
        <Button
          size="sm"
          variant="tertiary"
          onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
          data-pipper-id="preview-theme"
        >
          {resolvedTheme === "dark" ? "Light" : "Dark"}
        </Button>
      </header>

      <Section
        title="Main window header"
        note="Beside the recent-threads button. Stays until the update is installed."
      >
        <LiveHeaderDemo />
        <div className="mt-4 grid grid-cols-4 gap-3">
          {STATES.map(({ label, state }) => (
            <div key={label} data-pipper-id={`header-${label.toLowerCase()}`}>
              <WindowFrame title={label} height={88}>
                <HeaderBar>
                  <AppUpdateButtonView
                    state={state}
                    onDownload={noop}
                    onRestart={noop}
                    onRetry={noop}
                  />
                </HeaderBar>
              </WindowFrame>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Launch screen" note="Bottom left of the project picker.">
        <div className="grid grid-cols-2 gap-4">
          {STATES.map(({ label, state }) => (
            <div key={label} data-pipper-id={`launch-${label.toLowerCase()}`}>
              <WindowFrame title={`Launch screen · ${label}`} height={200}>
                <div className="flex h-[calc(100%-2rem)] items-start justify-center pt-8 text-[15px] font-semibold">
                  pipper code
                </div>
                <AppUpdateNoticeView
                  state={state}
                  dismissedVersion={null}
                  onDismiss={noop}
                  onDownload={asyncNoop}
                  onRetry={asyncNoop}
                  onRestart={async () => null}
                />
              </WindowFrame>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Settings → Updates" note="A new section in Settings.">
        <div className="grid grid-cols-2 gap-4">
          {[updateState({ phase: "up_to_date" }), ...STATES.map((s) => s.state)].map((state) => (
            <div key={state.phase} data-pipper-id={`settings-${state.phase}`}>
              <UpdatesViewBody
                state={state}
                onCheck={asyncNoop}
                onDownload={asyncNoop}
                onRestart={async () => null}
              />
            </div>
          ))}
        </div>
      </Section>

      <Section title="Main window toast" note="Announces each moment once, for 10 seconds.">
        <div className="mb-3 flex gap-2">
          {STATES.filter((s) => s.label !== "Downloading").map(({ label, state }) => (
            <Button
              key={label}
              size="sm"
              variant="tertiary"
              onClick={() => showToast(state)}
              data-pipper-id={`toast-${label.toLowerCase()}`}
            >
              {label}
            </Button>
          ))}
        </div>
        <div data-pipper-id="main-window">
          <WindowFrame title="Main window" height={220}>
            <Toaster />
          </WindowFrame>
        </div>
      </Section>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <ThemeProvider>
        <SurfaceProvider value={1}>
          <ShapeProvider defaultShape="pill">
            <IconProvider defaultLibrary="phosphor">
              <Preview />
            </IconProvider>
          </ShapeProvider>
        </SurfaceProvider>
      </ThemeProvider>
    </ErrorBoundary>
  </StrictMode>,
);
