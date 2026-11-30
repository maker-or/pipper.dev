// Uploads the built artifacts for the current version to a GitHub release as a
// DRAFT. Nothing is published here: check the draft on GitHub, then publish it.
// Only a published release is what electron-updater (releases/latest) sees, so
// a draft cannot reach users by accident.
//
//   bun run release:publish
//
// Requires: a clean tree, the tag v<version> at HEAD and already pushed, and an
// authenticated `gh` CLI.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PIPPER_RELEASE_REPOSITORY } from "../contracts/launcher-release-urls.ts";
import {
  extractReleaseNotes,
  releaseArtifactNames,
  releaseTag,
  requiredReleaseArtifacts,
} from "./release-version.ts";

const RELEASE_DIR = "release";

function run(command: string, args: string[], options: { capture?: boolean } = {}): string {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = options.capture ? `: ${result.stderr?.trim() ?? ""}` : "";
    throw new Error(`${command} ${args[0] ?? ""} failed${detail}`);
  }
  return result.stdout ?? "";
}

function tryRun(command: string, args: string[]): boolean {
  return spawnSync(command, args, { stdio: "ignore" }).status === 0;
}

function main(): void {
  const version = JSON.parse(readFileSync("package.json", "utf8")).version as string;
  const tag = releaseTag(version);
  const repo = PIPPER_RELEASE_REPOSITORY;

  if (run("git", ["status", "--porcelain"], { capture: true }).trim()) {
    throw new Error("Working tree is not clean. Commit before publishing.");
  }
  const head = run("git", ["rev-parse", "HEAD"], { capture: true }).trim();
  const tagged = run("git", ["rev-list", "-n", "1", tag], { capture: true }).trim();
  if (tagged !== head) {
    throw new Error(`${tag} does not point at HEAD. Check out the release commit first.`);
  }
  const pushed = run("git", ["ls-remote", "--tags", "origin", tag], { capture: true }).trim();
  if (!pushed) {
    throw new Error(`${tag} is not pushed. Run: git push origin ${tag}`);
  }
  run("gh", ["auth", "status"]);

  const required = requiredReleaseArtifacts(version);
  const names = releaseArtifactNames(version);
  const present = (name: string) => existsSync(path.join(RELEASE_DIR, name));
  const macReady = required.mac.every(present);
  const windowsReady = required.windows.every(present);
  if (!macReady && !windowsReady) {
    throw new Error(`No complete build for ${version} in ${RELEASE_DIR}/. Run the build first.`);
  }
  // A platform ships all of its files or none: a DMG without its ZIP and feed
  // would be offered on the website while the in-app updater has nothing to read.
  const macPresent = macReady ? names.mac.filter(present) : [];
  const windowsPresent = windowsReady ? names.windows.filter(present) : [];

  const latestMac = path.join(RELEASE_DIR, "latest-mac.yml");
  if (existsSync(latestMac)) {
    const feedVersion = /^version:\s*(\S+)/m.exec(readFileSync(latestMac, "utf8"))?.[1];
    if (feedVersion !== version) {
      throw new Error(`latest-mac.yml is for ${feedVersion}, not ${version}. Rebuild.`);
    }
  }

  const changelog = readFileSync("CHANGELOG.md", "utf8");
  const notes = extractReleaseNotes(changelog, version);
  if (!notes) throw new Error(`CHANGELOG.md has no notes for ${version}.`);
  mkdirSync(RELEASE_DIR, { recursive: true });
  const notesFile = path.join(RELEASE_DIR, `RELEASE_NOTES-${version}.md`);
  writeFileSync(notesFile, `${notes}\n`);

  const files = [...macPresent, ...windowsPresent].map((name) => path.join(RELEASE_DIR, name));
  const exists = tryRun("gh", ["release", "view", tag, "--repo", repo]);
  if (exists) {
    // A published release is live for users and for the in-app updater; its
    // files must never be replaced in place. Ship a new version instead.
    const isDraft = run(
      "gh",
      ["release", "view", tag, "--repo", repo, "--json", "isDraft", "--jq", ".isDraft"],
      {
        capture: true,
      },
    ).trim();
    if (isDraft !== "true") {
      throw new Error(
        `${tag} is already published. Bump the version instead of replacing its files.`,
      );
    }
    run("gh", ["release", "upload", tag, ...files, "--clobber", "--repo", repo]);
    run("gh", ["release", "edit", tag, "--notes-file", notesFile, "--repo", repo]);
    console.log(`Updated the draft for ${tag} with ${files.length} files.`);
  } else {
    run("gh", [
      "release",
      "create",
      tag,
      ...files,
      "--draft",
      "--verify-tag",
      "--title",
      `Pipper ${version}`,
      "--notes-file",
      notesFile,
      "--repo",
      repo,
    ]);
    console.log(`Created a draft release for ${tag} with ${files.length} files.`);
  }
  console.log(`Review it at https://github.com/${repo}/releases and publish when ready.`);
}

try {
  main();
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
