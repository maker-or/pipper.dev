/**
 * macOS release signing configuration, read from the environment so no
 * certificate name, Apple ID, or API key is ever committed.
 *
 * - Local development builds stay ad-hoc (`-`): they run on this Mac but are
 *   not Gatekeeper-approved and their keychain access is not stable.
 * - Release builds need a "Developer ID Application" identity and notarization
 *   credentials. Notarization uses either an App Store Connect API key
 *   (APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER) or a stored notarytool
 *   keychain profile (APPLE_KEYCHAIN_PROFILE), which electron-builder reads.
 */

export interface MacSigningConfig {
  /** Value passed to electron-builder's `mac.identity`; "-" means ad-hoc. */
  identity: string;
  /** True when the build is Developer ID signed and must be notarized. */
  releaseSigned: boolean;
  /** Notarization credential source, or null when none is configured. */
  notarization: "api-key" | "keychain-profile" | null;
}

const DEVELOPER_ID_PREFIX = "Developer ID Application:";

const API_KEY_VARS = ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"] as const;

function present(env: NodeJS.ProcessEnv, name: string): boolean {
  return Boolean(env[name]?.trim());
}

/**
 * Resolve the signing setup for a release. Throws with a specific message when
 * a release is requested without a Developer ID identity or without notarization
 * credentials, so a build cannot silently ship unnotarized.
 */
export function resolveMacSigningConfig(
  env: NodeJS.ProcessEnv,
  options: { release: boolean },
): MacSigningConfig {
  const identity = env.PIPPER_MAC_SIGN_IDENTITY?.trim() ?? "";
  const hasNotaryKey = API_KEY_VARS.every((name) => present(env, name));
  const hasNotaryProfile = present(env, "APPLE_KEYCHAIN_PROFILE");
  const notarization = hasNotaryKey ? "api-key" : hasNotaryProfile ? "keychain-profile" : null;

  if (!options.release) {
    return { identity: "-", releaseSigned: false, notarization: null };
  }

  if (!identity) {
    throw new Error(
      "PIPPER_MAC_SIGN_IDENTITY is required for a release. Set it to your " +
        `"${DEVELOPER_ID_PREFIX} <Name> (<TeamID>)" certificate name.`,
    );
  }
  if (!identity.startsWith(DEVELOPER_ID_PREFIX)) {
    throw new Error(
      `PIPPER_MAC_SIGN_IDENTITY must be a "${DEVELOPER_ID_PREFIX}" certificate. ` +
        "Apple Development certificates cannot be notarized for distribution.",
    );
  }
  if (!notarization) {
    throw new Error(
      "Notarization credentials are required for a release. Set APPLE_KEYCHAIN_PROFILE, " +
        "or APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER.",
    );
  }

  return { identity, releaseSigned: true, notarization };
}
