import { tmpdir } from "node:os";
import type { AcpAgentDescriptor } from "../../../contracts/acp.ts";
import type { AccountUsageLimits, UsageWindow } from "../../../contracts/usage-limits.ts";
import { buildInstanceSpawnEnv, findExecutableOnPath } from "../../agents/registry.ts";
import { spawnProviderProcess, terminateProviderProcess } from "../../provider-processes.ts";
import { shellPathReady } from "../../shell-path.ts";
import {
  buildUnavailableLimits,
  clampPercent,
  createProbeTimeoutSignal,
  instanceDriverId,
  toIsoTimestamp,
} from "./types.ts";

/** One bucket of `agy -p /quota --output-format json`, as the CLI prints it. */
export interface AgyQuotaBucketPayload {
  id?: string;
  name?: string;
  window?: string;
  /** Fraction of the window still available, 0–1. */
  remaining_fraction?: number;
  reset_time?: string;
}

export interface AgyQuotaGroupPayload {
  name?: string;
  buckets?: AgyQuotaBucketPayload[];
}

export interface AgyQuotaPayload {
  status?: string;
  command?: { data?: { groups?: AgyQuotaGroupPayload[] } };
}

const WINDOW_MINUTES: Record<string, number> = { weekly: 10_080, "5h": 300 };

function windowKind(window: string): UsageWindow["kind"] {
  if (window === "weekly") return "weekly";
  if (window === "5h") return "session";
  return "other";
}

function windowLabel(window: string): string {
  if (window === "weekly") return "Weekly";
  if (window === "5h") return "5-hour";
  return window;
}

/**
 * Map the Antigravity CLI quota payload into usage windows. Buckets without a
 * usable `remaining_fraction` are skipped. Returns an empty list when the
 * payload has no quota buckets, so the caller can treat it as a failed probe.
 */
export function parseAgyQuotaWindows(payload: AgyQuotaPayload): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const group of payload.command?.data?.groups ?? []) {
    const groupName = group.name?.trim() || "Models";
    for (const bucket of group.buckets ?? []) {
      const remaining = bucket.remaining_fraction;
      if (typeof remaining !== "number" || !Number.isFinite(remaining)) continue;
      const window = bucket.window ?? "other";
      windows.push({
        id: bucket.id ?? `${groupName}:${window}`,
        kind: windowKind(window),
        label: `${groupName} · ${windowLabel(window)}`,
        usedPercent: clampPercent((1 - remaining) * 100),
        ...(toIsoTimestamp(bucket.reset_time)
          ? { resetsAt: toIsoTimestamp(bucket.reset_time) }
          : {}),
        ...(WINDOW_MINUTES[window] ? { windowDurationMins: WINDOW_MINUTES[window] } : {}),
      });
    }
  }
  return windows;
}

/** Parse the CLI's stdout. Returns null when it is not the expected JSON. */
export function parseAgyQuotaOutput(stdout: string): AgyQuotaPayload | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return parsed && typeof parsed === "object" ? (parsed as AgyQuotaPayload) : null;
  } catch {
    return null;
  }
}

/**
 * Antigravity quota probe. The ACP server exposes no quota read, but the
 * Antigravity CLI does: `agy -p /quota --output-format json` prints every
 * model group's weekly and 5-hour remaining fraction with reset times. When
 * the CLI is not installed or the probe fails, the account falls back to the
 * reactive "limited" state recorded when a turn hits a quota error.
 */
export async function readAntigravityUsageLimits(
  instance: AcpAgentDescriptor,
  externalSignal: AbortSignal,
): Promise<AccountUsageLimits> {
  const reactiveFallback = (message: string) =>
    buildUnavailableLimits(instance, "limitedOnly", { message });

  await shellPathReady();
  const agyBin = findExecutableOnPath("agy");
  if (!agyBin) {
    return reactiveFallback(
      "Install the Antigravity CLI to see quota. Until then, limits appear only after a quota hit.",
    );
  }

  const { signal, cleanup } = createProbeTimeoutSignal(externalSignal);
  const env = buildInstanceSpawnEnv(instance);
  let child: ReturnType<typeof spawnProviderProcess> | null = null;

  try {
    child = spawnProviderProcess(agyBin, ["-p", "/quota", "--output-format", "json"], {
      cwd: tmpdir(),
      env,
    });
    const stdout = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const onAbort = () =>
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error("Antigravity quota probe aborted"),
        );
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      child?.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      child?.on("error", reject);
      child?.on("close", (code) => {
        signal.removeEventListener("abort", onAbort);
        if (code === 0) resolve(Buffer.concat(chunks).toString("utf8"));
        else reject(new Error(`agy /quota exited with code ${code ?? "unknown"}`));
      });
    });

    const payload = parseAgyQuotaOutput(stdout);
    const windows = payload ? parseAgyQuotaWindows(payload) : [];
    if (windows.length === 0) {
      return buildUnavailableLimits(instance, "probeFailed", {
        message: "Antigravity returned no quota information.",
      });
    }
    return {
      instanceId: instance.id,
      driverId: instanceDriverId(instance),
      displayName: instance.displayName,
      windows,
      checkedAt: new Date().toISOString(),
    };
  } catch (error) {
    return buildUnavailableLimits(instance, "probeFailed", {
      message: error instanceof Error ? error.message : "Failed to read Antigravity quota.",
    });
  } finally {
    cleanup();
    if (child) await terminateProviderProcess(child).catch(() => {});
  }
}

export const antigravityUsageReader = {
  driverId: "antigravity-acp",
  read: readAntigravityUsageLimits,
};
