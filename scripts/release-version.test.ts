import { describe, expect, test } from "vitest";
import {
  extractReleaseNotes,
  nextVersion,
  promoteUnreleased,
  releaseArtifactNames,
  releaseTag,
  setPackageVersion,
} from "./release-version.ts";

describe("nextVersion", () => {
  test("bumps patch, minor, and major and resets the lower parts", () => {
    expect(nextVersion("0.0.25", "patch")).toBe("0.0.26");
    expect(nextVersion("0.0.25", "minor")).toBe("0.1.0");
    expect(nextVersion("0.4.9", "major")).toBe("1.0.0");
  });

  test("accepts an explicit version only when it is newer", () => {
    expect(nextVersion("0.0.25", "0.1.0")).toBe("0.1.0");
    expect(() => nextVersion("0.0.25", "0.0.25")).toThrow(/not newer/);
    expect(() => nextVersion("0.0.25", "0.0.24")).toThrow(/not newer/);
  });

  test("rejects anything that is not X.Y.Z", () => {
    expect(() => nextVersion("0.0.25", "v0.0.26")).toThrow(/not a valid semantic version/);
    expect(() => nextVersion("0.0.25", "1.2")).toThrow(/not a valid semantic version/);
  });
});

describe("releaseTag", () => {
  test("uses one tag per version for every platform", () => {
    expect(releaseTag("0.1.0")).toBe("v0.1.0");
  });
});

describe("setPackageVersion", () => {
  test("changes only the top-level version, not dependency versions", () => {
    const pkg =
      '{\n  "name": "pipper",\n  "version": "0.0.25",\n  "dependencies": {\n    "x": {\n      "version": "1.3.14"\n    }\n  }\n}\n';
    const next = setPackageVersion(pkg, "0.1.0");
    expect(next).toContain('  "version": "0.1.0"');
    expect(next).toContain('"version": "1.3.14"');
  });
});

describe("promoteUnreleased", () => {
  const changelog = [
    "# Changelog",
    "",
    "## Unreleased",
    "",
    "- Usage limits tab redesign",
    "- Signed and notarized macOS builds",
    "",
    "## 0.0.24 - 2026-11-11",
    "",
    "- Earlier release",
    "",
  ].join("\n");

  test("moves Unreleased notes into a dated version section and leaves Unreleased empty", () => {
    const next = promoteUnreleased(changelog, "0.1.0", "2026-12-01");
    expect(next).toContain("## Unreleased\n\n## 0.1.0 - 2026-12-01");
    expect(extractReleaseNotes(next, "0.1.0")).toBe(
      "- Usage limits tab redesign\n- Signed and notarized macOS builds",
    );
    expect(extractReleaseNotes(next, "0.0.24")).toBe("- Earlier release");
  });

  test("ends with exactly one newline when the released section is the last one", () => {
    const onlyUnreleased = "# Changelog\n\n## Unreleased\n\n- First release note\n";
    const next = promoteUnreleased(onlyUnreleased, "0.0.26", "2026-12-01");
    expect(next.endsWith("- First release note\n")).toBe(true);
    expect(next.endsWith("\n\n")).toBe(false);
  });

  test("refuses to release a version with no notes", () => {
    const empty = "# Changelog\n\n## Unreleased\n\n## 0.0.24 - 2026-11-11\n\n- Earlier\n";
    expect(() => promoteUnreleased(empty, "0.1.0", "2026-12-01")).toThrow(/empty/);
  });
});

describe("extractReleaseNotes", () => {
  test("returns null for a version that was never written down", () => {
    expect(
      extractReleaseNotes("# Changelog\n\n## 0.0.24 - 2026-11-11\n\n- x\n", "9.9.9"),
    ).toBeNull();
  });
});

describe("releaseArtifactNames", () => {
  test("names the files electron-updater needs on each platform", () => {
    const names = releaseArtifactNames("0.1.0");
    expect(names.mac).toContain("pipper-0.1.0-arm64.zip");
    expect(names.mac).toContain("latest-mac.yml");
    expect(names.windows).toContain("latest.yml");
    expect(names.windows).toContain("pipper-0.1.0-win-x64.exe");
  });
});
