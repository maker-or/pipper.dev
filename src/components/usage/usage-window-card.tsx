import { Gauge, TrendDown, TrendUp } from "@phosphor-icons/react";
import { Tooltip } from "@/components/ui/tooltip";
import { Elevated } from "@/lib/elevated";
import { fontWeights } from "@/lib/font-weight";
import { HEADER_TONE_COLOR } from "@/lib/workspace-tone";
import { cn } from "@/lib/utils";
import {
  buildWindowAriaLabel,
  driverAccentToken,
  formatResetCountdown,
  formatUpdatedAgo,
  paceDescription,
  paceLabel,
  paceRemainingPercent,
  paceStateFor,
  paceTone,
  type PaceState,
  type PooledSegment,
  type PooledWindow,
} from "@/lib/usage-limits";
import { UsageMeter } from "./usage-meter";

function PaceChip({ state }: { state: PaceState }) {
  const Icon = state === "ahead" ? TrendDown : state === "under" ? TrendUp : Gauge;
  return (
    <Tooltip content={paceDescription(state)} side="top">
      <span
        tabIndex={0}
        className="inline-flex items-center gap-1 rounded-sm text-[12px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
        style={{ color: HEADER_TONE_COLOR[paceTone(state)] }}
      >
        <Icon size={14} weight="bold" aria-hidden="true" />
        <span style={{ fontVariationSettings: fontWeights.medium }}>{paceLabel(state)}</span>
      </span>
    </Tooltip>
  );
}

/** One account's share of a pooled window: label, meter, and quota left. */
function SegmentRow({
  segment,
  accent,
  nowMs,
  showReset,
}: {
  segment: PooledSegment;
  accent: string;
  nowMs: number;
  showReset: boolean;
}) {
  const timeLeft = paceRemainingPercent(segment.resetsAt, segment.windowDurationMins, nowMs);
  const detail = [
    segment.plan,
    segment.accountLabel !== segment.accountTitle ? segment.accountLabel : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // The card headline already shows the reset for a single account; per-account
  // resets only add information when several accounts share the window.
  const resetText = showReset ? formatResetCountdown(segment.resetsAt, nowMs) : null;
  const limitedReset = segment.limited?.resetsAt
    ? formatResetCountdown(segment.limited.resetsAt, nowMs)
    : null;

  return (
    <div className="flex items-center gap-3">
      <div className="w-40 min-w-0 shrink-0">
        <p className="truncate text-[12px] font-medium text-foreground">{segment.accountTitle}</p>
        {detail && <p className="truncate text-[11px] text-muted-foreground">{detail}</p>}
      </div>
      <UsageMeter
        className="min-w-0 flex-1"
        remainingPercent={segment.remainingPercent}
        timeLeftPercent={timeLeft}
        accent={accent}
        label={`${segment.accountTitle}: ${segment.remainingPercent}% left`}
      />
      <div className="w-28 shrink-0 text-right">
        <p className="text-[12px] font-medium tabular-nums text-foreground">
          {segment.remainingPercent}% left
        </p>
        {segment.limited ? (
          <p className="truncate text-[11px]" style={{ color: HEADER_TONE_COLOR.action }}>
            Limited{limitedReset ? ` · ${limitedReset}` : ""}
          </p>
        ) : (
          resetText && <p className="truncate text-[11px] text-muted-foreground">{resetText}</p>
        )}
      </div>
    </div>
  );
}

export function UsageWindowCard({ win, nowMs }: { win: PooledWindow; nowMs: number }) {
  const accent = driverAccentToken(win.driverId);
  const timeLeft = paceRemainingPercent(win.resetsAt, win.windowDurationMins, nowMs);
  const pace = paceStateFor(win.pooledRemainingPercent, timeLeft);
  const pooled = win.segments.length > 1;
  const resetText = formatResetCountdown(win.resetsAt, nowMs);

  return (
    <Elevated
      offset={1}
      shadowLevel={1}
      data-pipper-id={`usage-window-${win.driverId}-${win.windowId}`}
      role="group"
      aria-label={buildWindowAriaLabel(win, nowMs)}
      className={cn("flex flex-col gap-4 rounded-2xl border border-border/70 p-4")}
    >
      <header className="flex items-center justify-between gap-3">
        <h3 className="text-[13px] font-medium text-muted-foreground">{win.label}</h3>
        {pace && <PaceChip state={pace} />}
      </header>

      <div className="flex items-baseline justify-between gap-3">
        <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
          {win.pooledRemainingPercent}%{" "}
          <span className="text-[13px] font-normal tracking-normal text-muted-foreground">
            {pooled ? "average left" : "left"}
          </span>
        </p>
        {resetText && <p className="text-[12px] text-muted-foreground">{resetText}</p>}
      </div>

      <div className="flex flex-col gap-3">
        {win.segments.map((segment) => (
          <SegmentRow
            key={segment.instanceId}
            segment={segment}
            accent={accent}
            nowMs={nowMs}
            showReset={pooled}
          />
        ))}
      </div>

      {win.segments.every((segment) => segment.stale) && (
        <p className="text-[11px] text-muted-foreground">
          {formatUpdatedAgo(win.segments[0]?.checkedAt, nowMs)} · last reading kept
        </p>
      )}
    </Elevated>
  );
}
