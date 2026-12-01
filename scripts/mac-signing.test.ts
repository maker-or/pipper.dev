import { describe, expect, test } from "vitest";
import { resolveMacSigningConfig } from "./mac-signing.ts";

const developerId = "Developer ID Application: Harshith Pasupuleti (ABCDE12345)";
const notaryKey = {
  APPLE_API_KEY: "/secure/AuthKey.p8",
  APPLE_API_KEY_ID: "KEYID123",
  APPLE_API_ISSUER: "issuer-uuid",
};

describe("resolveMacSigningConfig", () => {
  test("local builds stay ad-hoc and need no credentials", () => {
    expect(resolveMacSigningConfig({}, { release: false })).toEqual({
      identity: "-",
      releaseSigned: false,
      notarization: null,
    });
  });

  test("a release signs with Developer ID and notarizes with an API key", () => {
    expect(
      resolveMacSigningConfig(
        { PIPPER_MAC_SIGN_IDENTITY: developerId, ...notaryKey },
        { release: true },
      ),
    ).toEqual({ identity: developerId, releaseSigned: true, notarization: "api-key" });
  });

  test("a stored notarytool keychain profile is accepted", () => {
    expect(
      resolveMacSigningConfig(
        { PIPPER_MAC_SIGN_IDENTITY: developerId, APPLE_KEYCHAIN_PROFILE: "pipper-notary" },
        { release: true },
      ).notarization,
    ).toBe("keychain-profile");
  });

  test("a release refuses to build without a Developer ID identity", () => {
    expect(() => resolveMacSigningConfig({ ...notaryKey }, { release: true })).toThrow(
      /PIPPER_MAC_SIGN_IDENTITY is required/,
    );
  });

  test("an Apple Development certificate cannot be used for a release", () => {
    expect(() =>
      resolveMacSigningConfig(
        { PIPPER_MAC_SIGN_IDENTITY: "Apple Development: someone@example.com (XYZ)", ...notaryKey },
        { release: true },
      ),
    ).toThrow(/Developer ID Application/);
  });

  test("a release refuses to ship unnotarized", () => {
    expect(() =>
      resolveMacSigningConfig({ PIPPER_MAC_SIGN_IDENTITY: developerId }, { release: true }),
    ).toThrow(/Notarization credentials are required/);
    // A partial API key set is not enough.
    expect(() =>
      resolveMacSigningConfig(
        { PIPPER_MAC_SIGN_IDENTITY: developerId, APPLE_API_KEY_ID: "KEYID123" },
        { release: true },
      ),
    ).toThrow(/Notarization credentials are required/);
  });
});
