import { codexMessageResetAt } from "./readers/codex.ts";
import { toIsoTimestamp } from "./readers/types.ts";

/** Depth bound for error graphs; ACP/provider errors nest a few levels at most. */
const MAX_ERROR_TEXT_DEPTH = 5;

/**
 * Collect every string reachable from an error: its message, nested `data`,
 * `cause`/`errors`, and any string field at any key. Providers wrap quota
 * text under keys we cannot enumerate (Antigravity's RESOURCE_EXHAUSTED shape
 * is not pinned down), so the classifier must not depend on a fixed key list.
 * JSON-encoded strings are parsed so their contents are searched too.
 */
function collectErrorText(error: unknown, depth = 0): string {
  if (error == null || depth > MAX_ERROR_TEXT_DEPTH) return "";
  if (typeof error === "string") {
    const parts = [error];
    const trimmed = error.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        parts.push(collectErrorText(JSON.parse(trimmed), depth + 1));
      } catch {
        // Not JSON after all; the raw string is already collected.
      }
    }
    return parts.filter(Boolean).join(" ");
  }
  if (Array.isArray(error)) {
    return error
      .map((item) => collectErrorText(item, depth + 1))
      .filter(Boolean)
      .join(" ");
  }
  if (typeof error === "object") {
    const parts: string[] = [];
    if (error instanceof Error) parts.push(error.message);
    for (const value of Object.values(error as Record<string, unknown>)) {
      if (value === error) continue;
      parts.push(collectErrorText(value, depth + 1));
    }
    return parts.filter(Boolean).join(" ");
  }
  return typeof error === "number" || typeof error === "boolean" ? String(error) : "";
}

function extractNumericStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const record = error as Record<string, unknown>;
  for (const key of ["status", "statusCode", "code"]) {
    if (typeof record[key] === "number") return record[key] as number;
  }
  if (record.data && typeof record.data === "object") {
    return extractNumericStatus(record.data);
  }
  return null;
}

const USAGE_LIMIT_PATTERN =
  /\b(?:429|rate[_\s-]*limit(?:ed)?|resource[_\s-]*exhausted|quota[_\s-]*exhausted|usage[_\s-]*limit|too many requests)\b|reached your .*?(?:quota|limit)|hit your .*?(?:quota|limit)/i;

/** Longest reply that can be a bare quota notice; longer text is ordinary chat. */
const MAX_LIMIT_NOTICE_LENGTH = 400;

const LIMIT_NOTICE_PATTERN =
  /\b(?:quota|usage limit|limit) reached\b|\breached your .{0,40}?(?:quota|limit)\b|\bhit your .{0,40}?(?:quota|limit)\b/i;

/**
 * Classify whether an agent's reply text is a quota notice. Some agents (the
 * Antigravity CLI) report an exhausted quota as a normal reply and end the
 * turn with `end_turn`, so there is no error to classify. Short replies only,
 * so a long answer that merely mentions a limit is not treated as a hit.
 */
export function classifyUsageLimitReplyText(text: string): "usage_limit" | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_LIMIT_NOTICE_LENGTH) return null;
  return LIMIT_NOTICE_PATTERN.test(trimmed) ? "usage_limit" : null;
}

/**
 * Classify whether a prompt turn error represents a subscription quota or rate limit.
 */
export function classifyUsageLimitError(error: unknown): "usage_limit" | null {
  const status = extractNumericStatus(error);
  if (status === 429) return "usage_limit";
  const text = collectErrorText(error);
  if (!text) return null;
  return USAGE_LIMIT_PATTERN.test(text) ? "usage_limit" : null;
}

/**
 * Extract a reset timestamp (ISO 8601) from a quota/rate-limit error when present.
 */
export function extractUsageLimitResetAt(
  error: unknown,
  nowMs: number = Date.now(),
): string | undefined {
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    for (const key of ["resetsAt", "resets_at", "resetAt", "reset_at"]) {
      const iso = toIsoTimestamp(record[key] as string | number | undefined);
      if (iso) return iso;
    }
    if (record.data && typeof record.data === "object") {
      const nested = extractUsageLimitResetAt(record.data, nowMs);
      if (nested) return nested;
    }
  }

  const text = collectErrorText(error);
  if (!text) return undefined;

  const codexReset = codexMessageResetAt(text, nowMs);
  if (codexReset) return codexReset;

  const isoMatch = text.match(
    /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\b/,
  );
  if (isoMatch) {
    const parsed = toIsoTimestamp(isoMatch[1]);
    if (parsed) return parsed;
  }

  const relativeMatch = text.match(
    /(?:resets?|try again|available)\s+in\s+(?:(\d+)\s*d(?:ays?)?)?\s*(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?|s)?)?)?\s*(?:(\d+)\s*s(?:ec(?:onds?|s)?)?)?/i,
  );
  if (relativeMatch) {
    const days = Number.parseInt(relativeMatch[1] ?? "0", 10) || 0;
    const hours = Number.parseInt(relativeMatch[2] ?? "0", 10) || 0;
    const mins = Number.parseInt(relativeMatch[3] ?? "0", 10) || 0;
    const secs = Number.parseInt(relativeMatch[4] ?? "0", 10) || 0;
    const totalMs = (((days * 24 + hours) * 60 + mins) * 60 + secs) * 1000;
    if (totalMs > 0) {
      return new Date(nowMs + totalMs).toISOString();
    }
  }

  return undefined;
}
