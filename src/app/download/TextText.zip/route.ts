// Stable app-zip URL: redirects to the current immutable TextText release.

import { getAdvertisedVersion, releaseZipUrl } from "@/lib/app-release";

export const dynamic = "force-dynamic";

export async function GET() {
  const url = releaseZipUrl();
  if (!url || !await getAdvertisedVersion()) {
    return new Response("The public Mac download is currently unavailable. Open /download for the web workspace.", {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
  return Response.redirect(url, 302);
}
