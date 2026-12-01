import { describe, expect, test } from "vitest";
import {
  classifyUsageLimitError,
  classifyUsageLimitReplyText,
  extractUsageLimitResetAt,
} from "./limit-errors.ts";

describe("classifyUsageLimitError", () => {
  test("classifies HTTP 429, rate_limit, RESOURCE_EXHAUSTED, QUOTA_EXHAUSTED, and quota text", () => {
    expect(classifyUsageLimitError({ status: 429, message: "Too Many Requests" })).toBe(
      "usage_limit",
    );
    expect(classifyUsageLimitError(new Error("RESOURCE_EXHAUSTED: quota exceeded"))).toBe(
      "usage_limit",
    );
    expect(classifyUsageLimitError(new Error("QUOTA_EXHAUSTED"))).toBe("usage_limit");
    expect(
      classifyUsageLimitError(
        new Error("You have reached your Antigravity quota for this period."),
      ),
    ).toBe("usage_limit");
    expect(classifyUsageLimitError(new Error("usage limit reached. Try again at 3:37 PM."))).toBe(
      "usage_limit",
    );
    expect(classifyUsageLimitError({ code: -32000, data: { error: "rate_limit" } })).toBe(
      "usage_limit",
    );
  });

  test("finds quota text under keys and wrappers the classifier does not name", () => {
    // Generic JSON-RPC message, quota text only inside a nested details array.
    const wrapped = Object.assign(new Error("Internal error"), {
      code: -32603,
      data: { details: [{ reason: "RESOURCE_EXHAUSTED", message: "Quota reached." }] },
    });
    expect(classifyUsageLimitError(wrapped)).toBe("usage_limit");

    // Quota text inside a JSON-encoded string message.
    expect(
      classifyUsageLimitError(
        new Error('{"error":{"status":"RESOURCE_EXHAUSTED","message":"Quota exhausted"}}'),
      ),
    ).toBe("usage_limit");

    // Quota text on a cause chain.
    expect(
      classifyUsageLimitError(
        Object.assign(new Error("Prompt failed"), { cause: new Error("429 Too Many Requests") }),
      ),
    ).toBe("usage_limit");
  });

  test("returns null for ordinary errors", () => {
    expect(classifyUsageLimitError(new Error("ENOENT: file not found"))).toBeNull();
    expect(classifyUsageLimitError(new Error("Authentication required"))).toBeNull();
    expect(classifyUsageLimitError(null)).toBeNull();
  });
});

describe("extractUsageLimitResetAt", () => {
  test("extracts Codex local time, dated local time, ISO timestamps, and relative durations", () => {
    const now = new Date(2026, 10, 30, 14, 0, 0, 0).getTime();
    expect(extractUsageLimitResetAt(new Error("Rate limit hit. Try again at 3:37 PM."), now)).toBe(
      new Date(2026, 10, 30, 15, 37, 0, 0).toISOString(),
    );

    expect(extractUsageLimitResetAt(new Error("Quota exceeded. Resets in 2h 14m."), now)).toBe(
      new Date(now + (2 * 60 + 14) * 60_000).toISOString(),
    );

    expect(
      extractUsageLimitResetAt(new Error("RESOURCE_EXHAUSTED until 2026-12-01T00:00:00.000Z"), now),
    ).toBe("2026-12-01T00:00:00.000Z");

    expect(extractUsageLimitResetAt({ resetsAt: "2026-12-02T12:00:00.000Z" }, now)).toBe(
      "2026-12-02T12:00:00.000Z",
    );
  });
});

describe("classifyUsageLimitReplyText", () => {
  test("classifies the Antigravity quota notice that ends a turn normally", () => {
    expect(
      classifyUsageLimitReplyText(
        "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h0m20s.",
      ),
    ).toBe("usage_limit");
    expect(classifyUsageLimitReplyText("You have hit your usage limit.")).toBe("usage_limit");
  });

  test("ignores ordinary replies, including long answers that mention a limit", () => {
    expect(classifyUsageLimitReplyText("PONG")).toBeNull();
    expect(classifyUsageLimitReplyText("")).toBeNull();
    expect(
      classifyUsageLimitReplyText(
        `Here is the explanation of quota reached conditions. ${"Detail. ".repeat(60)}`,
      ),
    ).toBeNull();
  });

  test("extracts the reset time from the notice", () => {
    const now = Date.UTC(2026, 10, 30, 12, 0, 0);
    expect(extractUsageLimitResetAt("⚠ Individual quota reached. Resets in 2h0m20s.", now)).toBe(
      new Date(now + (2 * 3600 + 20) * 1000).toISOString(),
    );
  });
});
