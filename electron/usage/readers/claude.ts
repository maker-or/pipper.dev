import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import type { AcpAgentDescriptor } from "../../../contracts/acp.ts";
import type { AccountUsageLimits, UsageWindow } from "../../../contracts/usage-limits.ts";
import { buildInstanceSpawnEnv, findExecutableOnPath } from "../../agents/registry.ts";
import { spawnProviderProcess, terminateProviderProcess } from "../../provider-processes.ts";
import { shellPathReady } from "../../shell-path.ts";
import {
  buildUnavailableLimits,
  clampPercent,
  createProbeTimeoutSignal,
  formatPlanLabel,
  instanceDriverId,
  toIsoTimestamp,
} from "./types.ts";

export interface ClaudeUsageWindowPayload {
  utilization?: number | null;
  resets_at?: string | null;
}

export interface ClaudeModelScopedWindowPayload {
  display_name?: string;
  utilization?: number | null;
  resets_at?: string | null;
}

export interface ClaudeExtraUsagePayload {
  is_enabled?: boolean;
  monthly_limit?: number | null;
  used_credits?: number | null;
  utilization?: number | null;
  currency?: string | null;
  limit_currency?: string | null;
  exponent?: number | null;
  limit_exponent?: number | null;
}

export interface ClaudeSpendPayload {
  used?: number | null;
  limit?: number | null;
  currency?: string | null;
  limit_currency?: string | null;
  exponent?: number | null;
  limit_exponent?: number | null;
  utilization?: number | null;
  resets_at?: string | null;
}

export interface ClaudeGetUsageResponsePayload {
  subscription_type?: string | null;
  rate_limits_available?: boolean;
  rate_limits?: {
    five_hour?: ClaudeUsageWindowPayload | null;
    seven_day?: ClaudeUsageWindowPayload | null;
    seven_day_oauth_apps?: ClaudeUsageWindowPayload | null;
    seven_day_opus?: ClaudeUsageWindowPayload | null;
    seven_day_sonnet?: ClaudeUsageWindowPayload | null;
    model_scoped?: ClaudeModelScopedWindowPayload[] | null;
    extra_usage?: ClaudeExtraUsagePayload | null;
    spend?: ClaudeSpendPayload | null;
  } | null;
  spend?: ClaudeSpendPayload | null;
}

export interface ClaudeConversionMeta {
  instanceId: string;
  driverId: string;
  displayName?: string;
  accountLabel?: string;
  checkedAt?: string;
}

function modelToken(displayName: string): string {
  const token = displayName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return token || "model";
}

function pushWindow(
  windows: UsageWindow[],
  id: string,
  kind: UsageWindow["kind"],
  label: string,
  raw: ClaudeUsageWindowPayload | null | undefined,
  windowDurationMins?: number,
): void {
  if (!raw || typeof raw.utilization !== "number" || !Number.isFinite(raw.utilization)) return;
  windows.push({
    id,
    kind,
    label,
    usedPercent: clampPercent(raw.utilization),
    ...(toIsoTimestamp(raw.resets_at) ? { resetsAt: toIsoTimestamp(raw.resets_at) } : {}),
    ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
  });
}

function spendUsedPercent(
  spend: ClaudeExtraUsagePayload | ClaudeSpendPayload | null | undefined,
): number | undefined {
  if (!spend) return undefined;
  if (typeof spend.utilization === "number" && Number.isFinite(spend.utilization)) {
    return clampPercent(spend.utilization);
  }
  const used =
    "used_credits" in spend && typeof spend.used_credits === "number"
      ? spend.used_credits
      : "used" in spend && typeof spend.used === "number"
        ? spend.used
        : undefined;
  const limit =
    "monthly_limit" in spend && typeof spend.monthly_limit === "number"
      ? spend.monthly_limit
      : "limit" in spend && typeof spend.limit === "number"
        ? spend.limit
        : undefined;
  if (used === undefined || limit === undefined || limit <= 0) return undefined;
  if (
    spend.limit_currency !== undefined &&
    spend.currency !== undefined &&
    spend.limit_currency !== spend.currency
  ) {
    return undefined;
  }
  if (
    spend.limit_exponent !== undefined &&
    spend.exponent !== undefined &&
    spend.limit_exponent !== spend.exponent
  ) {
    return undefined;
  }
  return clampPercent((used / limit) * 100);
}

/**
 * Pure conversion from Claude SDK `get_usage` response to normalized AccountUsageLimits.
 */
export function claudeUsageResponseToLimits(
  raw: ClaudeGetUsageResponsePayload,
  meta: ClaudeConversionMeta,
): AccountUsageLimits {
  const checkedAt = meta.checkedAt ?? new Date().toISOString();
  const plan = formatPlanLabel(raw.subscription_type);

  if (raw.rate_limits_available === false) {
    return buildUnavailableLimits(
      { id: meta.instanceId, driverId: meta.driverId, displayName: meta.displayName ?? "" },
      "unsupported",
      {
        message: "Limits not reported for API-key or third-party sign-in.",
        accountLabel: meta.accountLabel,
        plan,
        checkedAt,
      },
    );
  }

  if (!raw.rate_limits) {
    return buildUnavailableLimits(
      { id: meta.instanceId, driverId: meta.driverId, displayName: meta.displayName ?? "" },
      "probeFailed",
      {
        message: "Claude did not return usage limit windows.",
        accountLabel: meta.accountLabel,
        plan,
        checkedAt,
      },
    );
  }

  const windows: UsageWindow[] = [];
  const limits = raw.rate_limits;

  pushWindow(windows, "five_hour", "session", "Session", limits.five_hour, 300);
  pushWindow(windows, "seven_day", "weekly", "Weekly", limits.seven_day, 10_080);

  const modelScoped = Array.isArray(limits.model_scoped) ? limits.model_scoped : [];
  let addedModelScoped = false;
  for (const item of modelScoped) {
    if (!item || typeof item !== "object") continue;
    const displayName = typeof item.display_name === "string" ? item.display_name.trim() : "";
    if (!displayName) continue;
    if (typeof item.utilization !== "number" || !Number.isFinite(item.utilization)) continue;
    addedModelScoped = true;
    windows.push({
      id: `seven_day_${modelToken(displayName)}`,
      kind: "weekly",
      label: `Weekly · ${displayName}`,
      usedPercent: clampPercent(item.utilization),
      ...(toIsoTimestamp(item.resets_at) ? { resetsAt: toIsoTimestamp(item.resets_at) } : {}),
      windowDurationMins: 10_080,
    });
  }

  if (!addedModelScoped) {
    pushWindow(windows, "seven_day_opus", "weekly", "Weekly · Opus", limits.seven_day_opus, 10_080);
    pushWindow(
      windows,
      "seven_day_sonnet",
      "weekly",
      "Weekly · Sonnet",
      limits.seven_day_sonnet,
      10_080,
    );
    pushWindow(
      windows,
      "seven_day_oauth_apps",
      "weekly",
      "Weekly · OAuth apps",
      limits.seven_day_oauth_apps,
      10_080,
    );
  }

  const extraUsage = limits.extra_usage;
  const spendSource =
    extraUsage && extraUsage.is_enabled ? extraUsage : (limits.spend ?? raw.spend ?? null);
  const spendPercent = spendUsedPercent(spendSource);
  if (spendPercent !== undefined) {
    const spendReset =
      spendSource && "resets_at" in spendSource ? toIsoTimestamp(spendSource.resets_at) : undefined;
    windows.push({
      id: "monthly_spend",
      kind: "monthly",
      label: "Monthly spend",
      usedPercent: spendPercent,
      ...(spendReset ? { resetsAt: spendReset } : {}),
    });
  }

  return {
    instanceId: meta.instanceId,
    driverId: meta.driverId,
    ...(meta.displayName ? { displayName: meta.displayName } : {}),
    ...(meta.accountLabel ? { accountLabel: meta.accountLabel } : {}),
    ...(plan ? { plan } : {}),
    windows,
    checkedAt,
  };
}

interface ClaudeControlResponse {
  type?: string;
  response?: {
    subtype?: string;
    request_id?: string;
    error?: string;
    response?: Record<string, unknown>;
  };
}

function isAuthErrorText(text: string): boolean {
  return /not logged in|please run.*login|authentication|unauthorized|invalid api key|sign in/i.test(
    text,
  );
}

/**
 * Passive Claude usage probe: spawns `claude` in stream-json mode with
 * `--setting-sources ""`, `--strict-mcp-config`, empty MCP config, and
 * `--no-session-persistence`, then sends `initialize` + `get_usage`.
 */
export async function readClaudeUsageLimits(
  instance: AcpAgentDescriptor,
  externalSignal: AbortSignal,
): Promise<AccountUsageLimits> {
  const driverId = instanceDriverId(instance);
  await shellPathReady();

  const claudeBin = findExecutableOnPath("claude");
  if (!claudeBin) {
    return buildUnavailableLimits(instance, "notSignedIn", {
      message: instance.installHint ?? "Install Claude Code to view usage limits.",
    });
  }

  const env = buildInstanceSpawnEnv(instance);
  delete env.CLAUDECODE;

  // If this instance has an explicit ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN and
  // no OAuth credentials, Claude itself will report rate_limits_available: false.
  const { signal, cleanup } = createProbeTimeoutSignal(externalSignal);

  let child: ReturnType<typeof spawnProviderProcess> | null = null;
  let stderrText = "";

  try {
    child = spawnProviderProcess(
      claudeBin,
      [
        "-p",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--strict-mcp-config",
        "--mcp-config",
        '{"mcpServers":{}}',
        "--setting-sources",
        "",
        "--no-session-persistence",
      ],
      { cwd: tmpdir(), env },
    );

    child.stderr.on("data", (chunk: Buffer) => {
      stderrText = (stderrText + chunk.toString("utf8")).slice(-2000);
    });

    const result = await new Promise<AccountUsageLimits>((resolve, reject) => {
      if (!child) return reject(new Error("Claude process did not start"));
      let settled = false;
      let accountLabel: string | undefined;
      let subscriptionType: string | undefined;
      let usageSent = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        rl.close();
        fn();
      };

      const onAbort = () => {
        finish(() =>
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new Error("Claude usage probe aborted"),
          ),
        );
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });

      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        let msg: ClaudeControlResponse;
        try {
          msg = JSON.parse(line) as ClaudeControlResponse;
        } catch {
          return;
        }
        if (msg.type !== "control_response" || !msg.response) return;

        if (msg.response.request_id === "init-1") {
          if (msg.response.subtype === "error") {
            const errMsg = msg.response.error ?? "Claude initialize failed";
            finish(() =>
              resolve(
                buildUnavailableLimits(
                  instance,
                  isAuthErrorText(errMsg) ? "notSignedIn" : "probeFailed",
                  { message: errMsg },
                ),
              ),
            );
            return;
          }
          const initBody = msg.response.response ?? {};
          const acct = initBody.account as
            | {
                email?: string;
                organization?: string;
                subscriptionType?: string;
                apiProvider?: string;
              }
            | undefined;
          if (acct) {
            accountLabel = acct.email || acct.organization || undefined;
            subscriptionType = acct.subscriptionType || undefined;
          }
          if (!usageSent && child && !child.killed) {
            usageSent = true;
            child.stdin.write(
              `${JSON.stringify({
                type: "control_request",
                request_id: "usage-1",
                request: { subtype: "get_usage", skip_behaviors: true },
              })}\n`,
            );
          }
          return;
        }

        if (msg.response.request_id === "usage-1") {
          if (msg.response.subtype === "error") {
            const errMsg = msg.response.error ?? "Claude get_usage failed";
            finish(() =>
              resolve(
                buildUnavailableLimits(
                  instance,
                  isAuthErrorText(errMsg) ? "notSignedIn" : "probeFailed",
                  { message: errMsg, accountLabel, plan: formatPlanLabel(subscriptionType) },
                ),
              ),
            );
            return;
          }
          const payload = (msg.response.response ?? {}) as ClaudeGetUsageResponsePayload;
          if (!payload.subscription_type && subscriptionType) {
            payload.subscription_type = subscriptionType;
          }
          // If neither account nor subscription nor rate limits exist, treat as not signed in.
          if (
            !accountLabel &&
            !payload.subscription_type &&
            payload.rate_limits_available === false
          ) {
            const hasApiKey = Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
            finish(() =>
              resolve(
                buildUnavailableLimits(instance, hasApiKey ? "unsupported" : "notSignedIn", {
                  message: hasApiKey
                    ? "Limits not reported for API-key sign-in."
                    : (instance.authHint ?? "Run `claude auth login` to view limits."),
                }),
              ),
            );
            return;
          }
          finish(() =>
            resolve(
              claudeUsageResponseToLimits(payload, {
                instanceId: instance.id,
                driverId,
                displayName: instance.displayName,
                accountLabel,
              }),
            ),
          );
        }
      });

      child.once("error", (err) => {
        finish(() => reject(err));
      });
      child.once("exit", (code) => {
        finish(() => {
          const detail = stderrText.trim();
          if (detail && isAuthErrorText(detail)) {
            resolve(
              buildUnavailableLimits(instance, "notSignedIn", {
                message: instance.authHint ?? detail,
              }),
            );
          } else {
            reject(new Error(detail || `Claude probe exited with code ${code ?? "null"}`));
          }
        });
      });

      child.stdin.write(
        `${JSON.stringify({
          type: "control_request",
          request_id: "init-1",
          request: { subtype: "initialize" },
        })}\n`,
      );
    });

    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isAuthErrorText(message) || isAuthErrorText(stderrText)) {
      return buildUnavailableLimits(instance, "notSignedIn", {
        message: instance.authHint ?? message,
      });
    }
    return buildUnavailableLimits(instance, "probeFailed", {
      message: message || "Failed to read Claude usage limits.",
    });
  } finally {
    cleanup();
    if (child) {
      await terminateProviderProcess(child).catch(() => {});
    }
  }
}

export const claudeUsageReader = {
  driverId: "claude-agent-acp",
  read: readClaudeUsageLimits,
};
