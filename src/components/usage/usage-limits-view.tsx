import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowsClockwise } from "@phosphor-icons/react";
import type { UsageLimitsSnapshot } from "../../../contracts/usage-limits.ts";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TabItem, Tabs, TabsList } from "@/components/ui/tabs";
import {
  driverDisplayName,
  formatUpdatedAgo,
  groupAccountsByDriver,
  USAGE_DRIVER_ORDER,
  type DriverUsageGroup,
} from "@/lib/usage-limits";
import { useUsageLimitsStore } from "@/store/usage-limits-store";
import { UsageUnavailableRow } from "./usage-unavailable-row";
import { UsageWindowCard } from "./usage-window-card";
import { useUsageClock } from "./use-usage-clock";

export interface UsageLimitsViewProps {
  /** Snapshot override for tests; bypasses the store. */
  snapshotOverride?: UsageLimitsSnapshot | null;
  refreshingOverride?: boolean;
  onRefreshOverride?: () => void;
  nowOverride?: number;
  /** Provider tab to open first. Defaults to Claude. */
  defaultDriverId?: string;
}

/** Every provider gets a tab, even with no accounts, so the set is always visible. */
function providerGroups(accounts: UsageLimitsSnapshot["accounts"] | undefined): DriverUsageGroup[] {
  const byDriver = new Map(
    groupAccountsByDriver(accounts ?? []).map((group) => [group.driverId, group]),
  );
  return USAGE_DRIVER_ORDER.map(
    (driverId) =>
      byDriver.get(driverId) ?? {
        driverId,
        displayName: driverDisplayName(driverId),
        accounts: [],
        pooledWindows: [],
        unavailableAccounts: [],
      },
  );
}

export function UsageLimitsView({
  snapshotOverride,
  refreshingOverride,
  onRefreshOverride,
  nowOverride,
  defaultDriverId,
}: UsageLimitsViewProps = {}) {
  const storeSnapshot = useUsageLimitsStore((state) => state.snapshot);
  const storeRefreshing = useUsageLimitsStore((state) => state.refreshing);
  const storeLoading = useUsageLimitsStore((state) => state.loading);
  const storeError = useUsageLimitsStore((state) => state.error);
  const load = useUsageLimitsStore((state) => state.load);
  const refresh = useUsageLimitsStore((state) => state.refresh);

  const snapshot = snapshotOverride !== undefined ? snapshotOverride : storeSnapshot;
  const refreshing = refreshingOverride ?? storeRefreshing;
  const handleRefresh = useCallback(
    () => (onRefreshOverride ? onRefreshOverride() : void refresh()),
    [onRefreshOverride, refresh],
  );

  const nowMs = useUsageClock({
    snapshot,
    nowOverride,
    onWindowRollover: handleRefresh,
  });

  useEffect(() => {
    if (snapshotOverride !== undefined) return;
    void load();
  }, [load, snapshotOverride]);

  const providers = useMemo(() => providerGroups(snapshot?.accounts), [snapshot?.accounts]);
  const [selectedDriverId, setSelectedDriverId] = useState(
    defaultDriverId ?? USAGE_DRIVER_ORDER[0]!,
  );
  const active = providers.find((p) => p.driverId === selectedDriverId) ?? providers[0]!;

  return (
    <ScrollArea className="h-full min-h-0 flex-1" scrollFade cueSize="tight">
      <main
        className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6 pb-12"
        data-pipper-id="usage-limits-view"
      >
        <header className="flex items-center gap-3">
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-foreground">
            Usage limit
          </h1>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={refreshing}
            onClick={handleRefresh}
            aria-label={refreshing ? "Refreshing usage limits" : "Refresh usage limits"}
            title={snapshot ? formatUpdatedAgo(snapshot.refreshedAt, nowMs) : undefined}
            data-pipper-id="usage-refresh-button"
          >
            <ArrowsClockwise size={15} className={refreshing ? "animate-spin" : undefined} />
          </Button>
        </header>

        <Tabs value={active.driverId} onValueChange={setSelectedDriverId}>
          <TabsList aria-label="Providers">
            {providers.map((provider) => (
              <TabItem
                key={provider.driverId}
                value={provider.driverId}
                label={provider.displayName}
                data-pipper-id={`usage-provider-tab-${provider.driverId}`}
              />
            ))}
          </TabsList>
        </Tabs>

        {storeError && (
          <p className="text-[12px] text-destructive" role="alert">
            {storeError}
          </p>
        )}

        {storeLoading && !snapshot ? (
          <p className="py-12 text-center text-[13px] text-muted-foreground">
            Loading usage limits…
          </p>
        ) : (
          <section
            aria-label={active.displayName}
            data-pipper-id={`usage-section-${active.driverId}`}
            className="flex flex-col gap-3"
          >
            {active.pooledWindows.map((win) => (
              <UsageWindowCard key={win.windowId} win={win} nowMs={nowMs} />
            ))}

            {active.unavailableAccounts.map((account) => (
              <UsageUnavailableRow key={account.instanceId} account={account} nowMs={nowMs} />
            ))}

            {active.pooledWindows.length === 0 && active.unavailableAccounts.length === 0 && (
              <p className="py-8 text-center text-[13px] text-muted-foreground">
                No {active.displayName} accounts found.
              </p>
            )}
          </section>
        )}
      </main>
    </ScrollArea>
  );
}
