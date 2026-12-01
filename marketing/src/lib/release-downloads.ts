import { PIPPER_RELEASE_REPOSITORY } from "../../../contracts/launcher-release-urls.ts";

/**
 * Download links for the newest published release. "Latest" here is GitHub's
 * own definition (non-draft, non-prerelease), the same release electron-updater
 * reads, so the website and the in-app updater always agree on the version.
 */

export type DownloadPlatform = "mac" | "windows";

export interface DownloadFile {
  name: string;
  url: string;
  size: number;
}

export interface ReleaseDownloads {
  version: string;
  publishedAt: string;
  htmlUrl: string;
  platforms: Partial<Record<DownloadPlatform, DownloadFile>>;
}

interface GithubAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

export interface GithubRelease {
  tag_name: string;
  name: string | null;
  html_url: string;
  published_at: string | null;
  draft: boolean;
  prerelease: boolean;
  assets: GithubAsset[];
}

const MAC_DMG = /^pipper-(\d+\.\d+\.\d+)-arm64\.dmg$/;
const WINDOWS_EXE = /^pipper-(\d+\.\d+\.\d+)-win-x64\.exe$/;
const TAG = /^v(\d+\.\d+\.\d+)$/;

/** Picks the installer files for a release. Returns null when the tag is not a version. */
export function selectReleaseDownloads(release: GithubRelease): ReleaseDownloads | null {
  if (release.draft || release.prerelease) return null;
  const tagVersion = TAG.exec(release.tag_name)?.[1];
  if (!tagVersion) return null;

  const platforms: ReleaseDownloads["platforms"] = {};
  for (const asset of release.assets) {
    const dmg = MAC_DMG.exec(asset.name);
    const exe = WINDOWS_EXE.exec(asset.name);
    if (dmg?.[1] === tagVersion && !platforms.mac) {
      platforms.mac = toFile(asset);
    } else if (exe?.[1] === tagVersion && !platforms.windows) {
      platforms.windows = toFile(asset);
    }
  }

  return {
    version: tagVersion,
    publishedAt: release.published_at ?? "",
    htmlUrl: release.html_url,
    platforms,
  };
}

function toFile(asset: GithubAsset): DownloadFile {
  return { name: asset.name, url: asset.browser_download_url, size: asset.size };
}

/** True when a URL is a GitHub download for this repository's releases. */
export function isTrustedDownloadUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "github.com" &&
      url.pathname.startsWith(`/${PIPPER_RELEASE_REPOSITORY}/releases/download/`)
    );
  } catch {
    return false;
  }
}

/**
 * Fetches the latest published release. GitHub's "latest" endpoint already
 * skips drafts and prereleases, so this returns the same release electron-updater reads.
 */
export async function fetchLatestReleaseDownloads(): Promise<ReleaseDownloads | null> {
  const response = await fetch(
    `https://api.github.com/repos/${PIPPER_RELEASE_REPOSITORY}/releases/latest`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "Pipper-Website",
      },
    },
  );
  if (!response.ok) return null;
  const release = (await response.json()) as GithubRelease;
  return selectReleaseDownloads(release);
}
