import type { APIRoute } from "astro";
import { fetchLatestReleaseDownloads } from "../../lib/release-downloads.ts";

// Short edge cache keeps GitHub's unauthenticated API rate limit comfortable
// while a new release still appears within minutes.
const headers = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "public, max-age=60, s-maxage=300",
} as const;

export const prerender = false;

export const GET: APIRoute = async () => {
  try {
    const downloads = await fetchLatestReleaseDownloads();
    if (!downloads) {
      return new Response(JSON.stringify({ error: "No published release found." }), {
        status: 502,
        headers,
      });
    }
    return new Response(JSON.stringify(downloads), { status: 200, headers });
  } catch {
    return new Response(JSON.stringify({ error: "Release lookup failed." }), {
      status: 502,
      headers,
    });
  }
};
