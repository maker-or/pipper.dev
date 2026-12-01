import { cn } from "@/lib/utils";

interface UsageMeterProps {
  /** Quota left, 0–100. */
  remainingPercent: number;
  /** Share of the window still left in wall-clock time, 0–100. Omit when unknown. */
  timeLeftPercent: number | null;
  /** CSS color for the filled portion. */
  accent: string;
  /** Accessible name, e.g. "Session, Work: 62% left". */
  label: string;
  className?: string;
}

/**
 * Quota meter. The fill is quota left; the tick marks where even pace sits,
 * so a fill that stops short of the tick means the account is burning fast.
 */
export function UsageMeter({
  remainingPercent,
  timeLeftPercent,
  accent,
  label,
  className,
}: UsageMeterProps) {
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={remainingPercent}
      className={cn("relative h-2 w-full overflow-hidden rounded-full bg-muted", className)}
    >
      <div
        className="h-full rounded-full transition-[width] duration-200"
        style={{ width: `${remainingPercent}%`, backgroundColor: accent }}
      />
      {timeLeftPercent !== null && (
        <span
          aria-hidden="true"
          className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground/70"
          style={{ left: `${timeLeftPercent}%` }}
        />
      )}
    </div>
  );
}
