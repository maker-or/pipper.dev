/**
 * Pure release bookkeeping shared by release-bump.ts and publish-release.ts.
 * Keeping it free of I/O makes the rules testable: what a version bump means,
 * how the changelog moves from Unreleased into a release, and which artifacts
 * a release must contain for electron-updater to find them.
 */

export const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export type BumpKind = "patch" | "minor" | "major";

function parseCore(version: string): [number, number, number] {
  const match = SEMVER_PATTERN.exec(version);
  if (!match) throw new Error(`"${version}" is not a valid semantic version (X.Y.Z).`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Next version for a bump kind, or the explicit version when it is a higher
 * release. Explicit versions must move forward so a release never reuses or
 * rewinds a number that users may already have installed.
 */
export function nextVersion(current: string, request: BumpKind | string): string {
  const [major, minor, patch] = parseCore(current);
  if (request === "major") return `${major + 1}.0.0`;
  if (request === "minor") return `${major}.${minor + 1}.0`;
  if (request === "patch") return `${major}.${minor}.${patch + 1}`;

  const requested = parseCore(request);
  if (compareCore(requested, [major, minor, patch]) <= 0) {
    throw new Error(`${request} is not newer than the current version ${current}.`);
  }
  return request;
}

function compareCore(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  }
  return 0;
}

export function releaseTag(version: string): string {
  parseCore(version);
  return `v${version}`;
}

/** Replaces the top-level `"version"` in package.json text, leaving the rest untouched. */
export function setPackageVersion(packageJson: string, version: string): string {
  parseCore(version);
  const pattern = /^  "version": "[^"]*"/m;
  if (!pattern.test(packageJson)) throw new Error("package.json has no top-level version.");
  return packageJson.replace(pattern, `  "version": "${version}"`);
}

const UNRELEASED_HEADING = /^## Unreleased\s*$/m;

/**
 * Moves the entries under `## Unreleased` into a dated `## <version>` section
 * and leaves an empty Unreleased section above it. Refuses when there is
 * nothing to release, so a version is never tagged without notes.
 */
export function promoteUnreleased(changelog: string, version: string, date: string): string {
  parseCore(version);
  const heading = UNRELEASED_HEADING.exec(changelog);
  if (!heading) throw new Error("CHANGELOG.md has no `## Unreleased` section.");

  const bodyStart = heading.index + heading[0].length;
  const nextSection = changelog.indexOf("\n## ", bodyStart);
  const bodyEnd = nextSection === -1 ? changelog.length : nextSection + 1;
  const notes = changelog.slice(bodyStart, bodyEnd).trim();
  if (!notes) throw new Error("The Unreleased section is empty. Add release notes first.");

  const before = changelog.slice(0, heading.index);
  const after = changelog.slice(bodyEnd);
  // Collapse blank runs, and end with exactly one newline as the formatter expects.
  return `${before}## Unreleased\n\n## ${version} - ${date}\n\n${notes}\n\n${after}`
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n*$/, "\n");
}

/** Notes for one released version, or null when the changelog has no such section. */
export function extractReleaseNotes(changelog: string, version: string): string | null {
  const heading = new RegExp(`^## ${version.replace(/\./g, "\\.")}(?: - .*)?\\s*$`, "m").exec(
    changelog,
  );
  if (!heading) return null;
  const bodyStart = heading.index + heading[0].length;
  const nextSection = changelog.indexOf("\n## ", bodyStart);
  const body = changelog
    .slice(bodyStart, nextSection === -1 ? changelog.length : nextSection)
    .trim();
  return body || null;
}

/**
 * Artifacts electron-builder writes for a version. The ZIP is the file
 * electron-updater downloads on macOS; the DMG is for first installs. The
 * `latest*.yml` feeds are what the updater reads from the release.
 */
export function releaseArtifactNames(version: string): { mac: string[]; windows: string[] } {
  parseCore(version);
  return {
    mac: [
      `pipper-${version}-arm64.dmg`,
      `pipper-${version}-arm64.zip`,
      `pipper-${version}-arm64.zip.blockmap`,
      "latest-mac.yml",
    ],
    windows: [
      `pipper-${version}-win-x64.exe`,
      `pipper-${version}-win-x64.exe.blockmap`,
      "latest.yml",
    ],
  };
}

/**
 * Files a platform needs before its release is usable. Blockmaps are optional:
 * they only make later updates smaller.
 */
export function requiredReleaseArtifacts(version: string): { mac: string[]; windows: string[] } {
  parseCore(version);
  return {
    mac: [`pipper-${version}-arm64.dmg`, `pipper-${version}-arm64.zip`, "latest-mac.yml"],
    windows: [`pipper-${version}-win-x64.exe`, "latest.yml"],
  };
}
