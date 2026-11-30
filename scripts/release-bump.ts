// Bumps the application version for a release.
//
//   bun run release:bump patch        # 0.0.25 -> 0.0.26
//   bun run release:bump minor        # 0.0.25 -> 0.1.0
//   bun run release:bump 0.2.0        # explicit, must be newer
//
// It moves the CHANGELOG "Unreleased" notes into a dated version section,
// sets package.json, commits, and creates the local tag v<version>. It does
// not push: pushing the tag and publishing are separate, deliberate steps.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import {
  nextVersion,
  promoteUnreleased,
  releaseTag,
  setPackageVersion,
} from "./release-version.ts";

function git(args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

function main(): void {
  const request = process.argv[2];
  if (!request) {
    throw new Error("Usage: bun run release:bump <patch|minor|major|X.Y.Z>");
  }
  if (git(["status", "--porcelain"]).trim()) {
    throw new Error("Working tree is not clean. Commit or stash changes before bumping.");
  }

  const packageJsonPath = "package.json";
  const current = JSON.parse(readFileSync(packageJsonPath, "utf8")).version as string;
  const version = nextVersion(current, request);
  const tag = releaseTag(version);
  if (git(["tag", "--list", tag]).trim()) {
    throw new Error(`Tag ${tag} already exists.`);
  }

  const changelogPath = "CHANGELOG.md";
  const date = new Date().toISOString().slice(0, 10);
  const changelog = promoteUnreleased(readFileSync(changelogPath, "utf8"), version, date);
  writeFileSync(packageJsonPath, setPackageVersion(readFileSync(packageJsonPath, "utf8"), version));
  writeFileSync(changelogPath, changelog);

  git(["add", packageJsonPath, changelogPath]);
  git(["commit", "-m", `chore(release): ${tag}`]);
  git(["tag", "-a", tag, "-m", `Pipper ${version}`]);

  console.log(`Bumped ${current} -> ${version} and tagged ${tag} (not pushed).`);
  console.log("Next: bun run dist:mac:release, then bun run release:publish.");
}

try {
  main();
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
