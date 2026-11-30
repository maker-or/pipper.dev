import { describe, expect, test } from "vitest";
import { parseAgyQuotaOutput, parseAgyQuotaWindows } from "./antigravity.ts";

const quotaOutput = JSON.stringify({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.5,
              reset_time: "2026-12-06T11:55:41Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-11-30T16:00:00Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "claude-weekly",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "2026-12-07T08:44:15Z",
            },
          ],
        },
      ],
    },
  },
});

describe("parseAgyQuotaWindows", () => {
  test("maps each bucket to a window with used percent and reset time", () => {
    const windows = parseAgyQuotaWindows(parseAgyQuotaOutput(quotaOutput)!);

    expect(windows).toEqual([
      {
        id: "gemini-weekly",
        kind: "weekly",
        label: "Gemini Models · Weekly",
        usedPercent: 50,
        resetsAt: "2026-12-06T11:55:41.000Z",
        windowDurationMins: 10_080,
      },
      {
        id: "gemini-5h",
        kind: "session",
        label: "Gemini Models · 5-hour",
        usedPercent: 100,
        resetsAt: "2026-11-30T16:00:00.000Z",
        windowDurationMins: 300,
      },
      {
        id: "claude-weekly",
        kind: "weekly",
        label: "Claude and GPT models · Weekly",
        usedPercent: 0,
        resetsAt: "2026-12-07T08:44:15.000Z",
        windowDurationMins: 10_080,
      },
    ]);
  });

  test("returns no windows for output without quota buckets", () => {
    expect(parseAgyQuotaWindows(parseAgyQuotaOutput('{"status":"SUCCESS"}')!)).toEqual([]);
    expect(parseAgyQuotaOutput("not json")).toBeNull();
  });
});
