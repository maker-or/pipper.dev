import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { AppUpdateState } from "../../contracts/app-updates.ts";
import { AppUpdateButtonView, appUpdateButtonFor } from "./app-update-button";

function state(overrides: Partial<AppUpdateState>): AppUpdateState {
  return {
    phase: "idle",
    currentVersion: "0.0.26",
    updatesEnabled: true,
    availableVersion: "0.0.27",
    releaseNotes: null,
    progressPercent: null,
    error: null,
    lastCheckedAt: null,
    ...overrides,
  };
}

describe("appUpdateButtonFor", () => {
  test("is absent when there is nothing to act on", () => {
    for (const phase of ["idle", "checking", "up_to_date"] as const) {
      expect(appUpdateButtonFor(state({ phase }))).toBeNull();
    }
    expect(appUpdateButtonFor(null)).toBeNull();
  });

  test("offers the download, then shows progress, then the restart", () => {
    expect(appUpdateButtonFor(state({ phase: "available" }))).toMatchObject({
      kind: "available",
      label: "Download Pipper 0.0.27",
    });
    expect(appUpdateButtonFor(state({ phase: "downloading", progressPercent: 42 }))).toMatchObject({
      kind: "downloading",
      label: "Downloading Pipper 0.0.27 · 42%",
      progress: 42,
    });
    expect(appUpdateButtonFor(state({ phase: "downloaded" }))).toMatchObject({
      kind: "ready",
      label: "Restart to update to Pipper 0.0.27",
    });
  });

  test("ready uses a different color from download, so the change is noticed", () => {
    const available = appUpdateButtonFor(state({ phase: "available" }));
    const ready = appUpdateButtonFor(state({ phase: "downloaded" }));
    expect(available?.color).not.toBe(ready?.color);
  });

  test("a failure offers a retry", () => {
    expect(appUpdateButtonFor(state({ phase: "failed" }))).toMatchObject({ kind: "failed" });
  });
});

describe("AppUpdateButtonView", () => {
  const render = (overrides: Partial<AppUpdateState>) =>
    renderToStaticMarkup(
      <AppUpdateButtonView
        state={state(overrides)}
        onDownload={() => undefined}
        onRestart={() => undefined}
        onRetry={() => undefined}
      />,
    );

  test("renders nothing when up to date", () => {
    expect(render({ phase: "up_to_date" })).toBe("");
  });

  test("exposes its state and label to assistive tech", () => {
    const html = render({ phase: "downloading", progressPercent: 42 });
    expect(html).toContain('data-update-state="downloading"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Downloading Pipper 0.0.27 · 42%"');
  });
});
