import { lazy, Suspense, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { surfaceBgClass } from "@/lib/surface-classes";
import { useSurface } from "@/lib/surface-context";
import { useUsageLimitsStore } from "@/store/usage-limits-store";
import { useWorkspaceViewStore } from "@/store/workspace-view-store";

const UsageLimitsView = lazy(() =>
  import("@/components/usage/usage-limits-view").then((m) => ({ default: m.UsageLimitsView })),
);

/**
 * Global Usage limits tab layer, mounted while open and hidden when another tab
 * is active so scroll position and cached readings remain instant.
 */
export function UsageLayer() {
  const surface = useSurface();
  const usageOpen = useWorkspaceViewStore((state) => state.usageOpen);
  const visible = useWorkspaceViewStore((state) => state.mode === "usage");
  const setViewOpen = useUsageLimitsStore((state) => state.setViewOpen);
  const trackOpened = useUsageLimitsStore((state) => state.trackOpened);
  const wasVisibleRef = useRef(false);

  useEffect(() => {
    setViewOpen(visible);
    if (visible && !wasVisibleRef.current) {
      trackOpened();
    }
    wasVisibleRef.current = visible;
    return () => {
      setViewOpen(false);
    };
  }, [visible, setViewOpen, trackOpened]);

  if (!usageOpen) return null;

  return (
    <section
      className={cn(
        "absolute inset-0 flex flex-col overflow-hidden",
        surfaceBgClass(surface),
        visible ? "z-30 visible" : "-z-10 invisible pointer-events-none",
      )}
      aria-hidden={!visible}
      inert={!visible}
      data-pipper-id="usage-panel"
      data-visible={visible ? "true" : "false"}
    >
      <Suspense fallback={null}>
        <UsageLimitsView />
      </Suspense>
    </section>
  );
}
