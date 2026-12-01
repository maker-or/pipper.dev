import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { AppUpdateState } from "../../contracts/app-updates.ts";
import { UpdatesViewBody, updatesSettingsFor } from "./updates-view";

function state(overrides: Partial<AppUpdateState>): AppUpdateState {
  return {
    phase: "idle",
    currentVersion: "0.0.26",
    updatesEnabled: true,
    availableVersion: null,
    releaseNotes: null,
    progressPercent: null,
    error: null,
    lastCheckedAt: null,
    ...overrides,
  };
}

describe("updatesSettingsFor", () => {
  test("offers a check when nothing is pending", () => {
    expect(updatesSettingsFor(state({ phase: "up_to_date" }))).toMatchObject({
      status: "You have the latest version.",
      action: "check",
      actionLabel: "Check for updates",
    });
  });

  test("walks through download and restart", () => {
    expect(
      updatesSettingsFor(state({ phase: "available", availableVersion: "0.0.27" })),
    ).toMatchObject({ action: "download", actionLabel: "Download" });
    expect(
      updatesSettingsFor(
        state({ phase: "downloading", availableVersion: "0.0.27", progressPercent: 30 }),
      ),
    ).toMatchObject({ status: "Downloading Pipper 0.0.27 · 30%", busy: true });
    expect(
      updatesSettingsFor(state({ phase: "downloaded", availableVersion: "0.0.27" })),
    ).toMatchObject({ action: "restart", actionLabel: "Restart to update" });
  });

  test("a failed download retries the download; a failed check retries the check", () => {
    expect(updatesSettingsFor(state({ phase: "failed", availableVersion: "0.0.27" })).action).toBe(
      "download",
    );
    expect(updatesSettingsFor(state({ phase: "failed" })).action).toBe("check");
  });

  test("development builds explain why there is nothing to do", () => {
    expect(updatesSettingsFor(state({ updatesEnabled: false }))).toMatchObject({
      status: "Updates are off in development builds.",
      action: "none",
    });
  });
});

describe("UpdatesViewBody", () => {
  test("shows the installed version and the next action", () => {
    const html = renderToStaticMarkup(
      <UpdatesViewBody
        state={state({ phase: "available", availableVersion: "0.0.27" })}
        onCheck={async () => undefined}
        onDownload={async () => undefined}
        onRestart={async () => null}
      />,
    );
    expect(html).toContain("Pipper 0.0.26");
    expect(html).toContain("Pipper 0.0.27 is available.");
    expect(html).toContain("Download");
  });
});
