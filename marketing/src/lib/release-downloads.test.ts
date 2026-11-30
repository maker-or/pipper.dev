import { describe, expect, test } from "vitest";
import {
  isTrustedDownloadUrl,
  selectReleaseDownloads,
  type GithubRelease,
} from "./release-downloads.ts";

const asset = (name: string) => ({
  name,
  browser_download_url: `https://github.com/maker-or/pipper.dev/releases/download/v0.0.26/${name}`,
  size: 1234,
});

function release(overrides: Partial<GithubRelease> = {}): GithubRelease {
  return {
    tag_name: "v0.0.26",
    name: "Pipper 0.0.26",
    html_url: "https://github.com/maker-or/pipper.dev/releases/tag/v0.0.26",
    published_at: "2026-12-01T10:00:00Z",
    draft: false,
    prerelease: false,
    assets: [
      asset("pipper-0.0.26-arm64.dmg"),
      asset("pipper-0.0.26-arm64.zip"),
      asset("latest-mac.yml"),
      asset("pipper-0.0.26-win-x64.exe"),
      asset("latest.yml"),
    ],
    ...overrides,
  };
}

describe("selectReleaseDownloads", () => {
  test("offers the Mac DMG and Windows installer for the release", () => {
    const downloads = selectReleaseDownloads(release());
    expect(downloads).toMatchObject({
      version: "0.0.26",
      platforms: {
        mac: { name: "pipper-0.0.26-arm64.dmg", size: 1234 },
        windows: { name: "pipper-0.0.26-win-x64.exe", size: 1234 },
      },
    });
  });

  test("never offers a draft or prerelease", () => {
    expect(selectReleaseDownloads(release({ draft: true }))).toBeNull();
    expect(selectReleaseDownloads(release({ prerelease: true }))).toBeNull();
  });

  test("ignores a tag that is not a plain version", () => {
    expect(selectReleaseDownloads(release({ tag_name: "win/v0.0.26" }))).toBeNull();
  });

  test("does not offer a file from a different version than the tag", () => {
    const downloads = selectReleaseDownloads(
      release({ assets: [asset("pipper-0.0.25-arm64.dmg")] }),
    );
    expect(downloads?.platforms.mac).toBeUndefined();
  });

  test("a platform without an installer is simply absent", () => {
    const downloads = selectReleaseDownloads(release({ assets: [asset("latest-mac.yml")] }));
    expect(downloads?.platforms).toEqual({});
  });
});

describe("isTrustedDownloadUrl", () => {
  test("accepts only this repository's GitHub release downloads", () => {
    expect(
      isTrustedDownloadUrl(
        "https://github.com/maker-or/pipper.dev/releases/download/v0.0.26/pipper-0.0.26-arm64.dmg",
      ),
    ).toBe(true);
    expect(isTrustedDownloadUrl("https://evil.example/pipper-0.0.26-arm64.dmg")).toBe(false);
    expect(isTrustedDownloadUrl("http://github.com/maker-or/pipper.dev/releases/download/x")).toBe(
      false,
    );
  });
});
