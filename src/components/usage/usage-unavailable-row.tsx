import { Clock, WarningCircle } from "@phosphor-icons/react";
import type { AccountUsageLimits } from "../../../contracts/usage-limits.ts";
import { formatResetCountdown, unavailableReasonText } from "@/lib/usage-limits";
import { HEADER_TONE_COLOR } from "@/lib/workspace-tone";
import { cn } from "@/lib/utils";

/** An account with no readable windows: either limited, or why it can't be read. */
export function UsageUnavailableRow({
  account,
  nowMs,
}: {
  account: AccountUsageLimits;
  nowMs: number;
}) {
  const title = account.displayName || account.accountLabel || account.instanceId;
  const limited = account.limited;
  const limitedReset = limited?.resetsAt ? formatResetCountdown(limited.resetsAt, nowMs) : null;

  return (
    <div
      data-pipper-id={`usage-unavailable-${account.instanceId}`}
      className={cn(
        "flex items-center justify-between gap-3 border border-border/50 px-3.5 py-2.5 text-[12px] text-muted-foreground",
        "rounded-2xl",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {limited ? (
          <WarningCircle
            size={15}
            weight="fill"
            className="shrink-0"
            style={{ color: HEADER_TONE_COLOR.action }}
            aria-hidden="true"
          />
        ) : (
          <Clock size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <span className="truncate font-medium text-foreground">{title}</span>
        {account.accountLabel && account.accountLabel !== title && (
          <span className="truncate">({account.accountLabel})</span>
        )}
      </div>
      <div className="shrink-0 text-right">
        {limited ? (
          <span className="font-medium" style={{ color: HEADER_TONE_COLOR.action }}>
            Limited{limitedReset ? ` · ${limitedReset}` : ""}
          </span>
        ) : (
          <span>{unavailableReasonText(account)}</span>
        )}
      </div>
    </div>
  );
}
