import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { AppUpdateState } from "../../contracts/app-updates.ts";
import { AppUpdateNoticeView } from "./app-update-notice";

function state(overrides: Partial<AppUpdateState>): AppUpdateState {
  return {
    phase: "idle",
    currentVersion: "0.0.26",
    updatesEnabled: true,
    availableVersion: null,
    releaseNotes: "Usage limits tab redesign",
    progressPercent: null,
    error: null,
    lastCheckedAt: null,
    ...overrides,
  };
}

function render(overrides: Partial<AppUpdateState>, dismissedVersion: string | null = null) {
  return renderToStaticMarkup(
    <AppUpdateNoticeView
      state={state(overrides)}
      dismissedVersion={dismissedVersion}
      onDismiss={() => undefined}
      onDownload={async () => undefined}
      onRetry={async () => undefined}
      onRestart={async () => null}
    />,
  );
}

describe("AppUpdateNotice", () => {
  test("an available update offers a download and nothing else to read", () => {
    const html = render({ phase: "available", availableVersion: "0.0.27" });
    expect(html).toContain("Pipper 0.0.27 is available");
    expect(html).toContain("Download");
    expect(html).not.toContain("Usage limits tab redesign");
  });

  test("a download shows its progress in the title", () => {
    const html = render({ phase: "downloading", availableVersion: "0.0.27", progressPercent: 42 });
    expect(html).toContain("Downloading Pipper 0.0.27 · 42%");
    expect(html).not.toContain("Restart to update");
  });

  test("a downloaded update offers the restart", () => {
    const html = render({ phase: "downloaded", availableVersion: "0.0.27", progressPercent: 100 });
    expect(html).toContain("Pipper 0.0.27 is ready");
    expect(html).toContain("Restart to update");
  });

  test("a failure offers a retry without repeating the error text", () => {
    const html = render({ phase: "failed", error: "Code signature could not be verified." });
    expect(html).toContain("Pipper could not update");
    expect(html).toContain("Try again");
    expect(html).not.toContain("Code signature could not be verified.");
  });

  test("stays hidden when nothing is available or the user dismissed this release", () => {
    expect(render({ phase: "up_to_date" })).toBe("");
    expect(render({ phase: "available", availableVersion: "0.0.27" }, "0.0.27")).toBe("");
  });

  test("shows a newer release again after the earlier one was dismissed", () => {
    expect(render({ phase: "available", availableVersion: "0.0.28" }, "0.0.27")).toContain(
      "Pipper 0.0.28 is available",
    );
  });
});
