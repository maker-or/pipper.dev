// Builds the signed, notarized macOS release: DMG (first install) and ZIP
// (what in-app updates download). Credentials come from the environment and
// are never written to disk. Bun loads .env, so the PostHog keys can live there.
//
//   PIPPER_MAC_SIGN_IDENTITY="Developer ID Application: Name (TEAMID)" \
//   APPLE_KEYCHAIN_PROFILE=pipper-notary \
//   bun run dist:mac:release
//
//   --check        validate the environment and stop
//   --skip-checks  skip fmt, lint, and tests (the build itself still runs)
//
// Every signature is timestamped by Apple. If signing fails with "The timestamp
// service is not available", Apple's server refused a request: rerun the release.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveMacSigningConfig } from "./mac-signing.ts";

const APP_NAME = "Pipper Code (Alpha).app";

function run(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): void {
  const result = spawnSync(command, args, { stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with ${result.status}`);
  }
}

/** A shipped build must report analytics; refuse rather than ship it silently off. */
function requirePosthogConfig(env: NodeJS.ProcessEnv): { key: string; host: string } {
  const key = env.PIPPER_POSTHOG_KEY?.trim();
  const host = env.PIPPER_POSTHOG_HOST?.trim();
  if (!key || !host) {
    throw new Error(
      "PIPPER_POSTHOG_KEY and PIPPER_POSTHOG_HOST are required for a release (set them in .env).",
    );
  }
  return { key, host };
}

/** Gatekeeper must accept the app, including the copy inside the update ZIP. */
function verifyApp(app: string): void {
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  run("spctl", ["--assess", "--type", "execute", "--verbose", app]);
  run("xcrun", ["stapler", "validate", app]);
}

function main(): void {
  const checkOnly = process.argv.includes("--check");
  const skipChecks = process.argv.includes("--skip-checks");
  const config = resolveMacSigningConfig(process.env, { release: true });
  const posthog = requirePosthogConfig(process.env);
  console.log(
    `Signing with "${config.identity}", notarizing via ${config.notarization}, ` +
      `analytics to ${posthog.host}.` +
      (checkOnly ? " (check only)" : ""),
  );
  if (checkOnly) return;

  if (!skipChecks) {
    // Some app tests import marketing/ modules, whose tsconfig extends astro's.
    run("bun", ["install", "--frozen-lockfile", "--cwd", "marketing"]);
    run("bun", ["run", "fmt:check"]);
    run("bun", ["run", "lint"]);
    run("bun", ["run", "test"]);
  }

  // Never let files from an earlier build ride along into this release.
  rmSync("release", { recursive: true, force: true });

  const buildEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ANALYTICS_ENABLED: "true",
    PIPPER_REQUIRE_POSTHOG_CONFIG: "true",
    VITE_POSTHOG_KEY: posthog.key,
    VITE_POSTHOG_HOST: posthog.host,
  };
  run("bun", ["run", "build"], buildEnv);
  // Warns and continues when the PostHog CLI credentials are absent.
  run("bun", ["run", "sourcemaps:upload"], buildEnv);

  // electron-builder signs and notarizes the app, and signs the DMG
  // (dmg.sign). It reads the identity from CSC_NAME, which takes the bare
  // name: electron-builder rejects the "Developer ID Application:" prefix.
  run(
    "electron-builder",
    ["--mac", "--arm64", "--publish", "never", "-c.electronDist=node_modules/electron/dist"],
    { ...buildEnv, CSC_NAME: config.identity.replace(/^Developer ID Application:\s*/, "") },
  );

  const version = JSON.parse(readFileSync("package.json", "utf8")).version as string;
  const dmg = `release/pipper-${version}-arm64.dmg`;
  const zip = `release/pipper-${version}-arm64.zip`;

  verifyApp(path.join("release/mac-arm64", APP_NAME));

  // The ZIP is what electron-updater installs; check the app users get from it.
  const unpacked = mkdtempSync(path.join(tmpdir(), "pipper-zip-"));
  try {
    run("ditto", ["-x", "-k", zip, unpacked]);
    verifyApp(path.join(unpacked, APP_NAME));
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }

  // electron-builder notarizes the app, not the disk image. Notarize the DMG
  // and staple its ticket so it verifies offline. Stapling changes the DMG
  // bytes, which is fine: electron-updater downloads the ZIP, and the ZIP hash
  // in latest-mac.yml is unaffected.
  run("codesign", ["--verify", "--strict", "--verbose=2", dmg]);
  const notaryArgs =
    config.notarization === "keychain-profile"
      ? ["--keychain-profile", process.env.APPLE_KEYCHAIN_PROFILE as string]
      : [
          "--key",
          process.env.APPLE_API_KEY as string,
          "--key-id",
          process.env.APPLE_API_KEY_ID as string,
          "--issuer",
          process.env.APPLE_API_ISSUER as string,
        ];
  run("xcrun", ["notarytool", "submit", dmg, ...notaryArgs, "--wait"]);
  run("xcrun", ["stapler", "staple", dmg]);
  run("xcrun", ["stapler", "validate", dmg]);
  run("spctl", [
    "--assess",
    "--type",
    "open",
    "--context",
    "context:primary-signature",
    "--verbose",
    dmg,
  ]);
  console.log("Signed, notarized, and Gatekeeper-approved: app, update ZIP, and DMG.");
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
