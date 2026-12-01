import { getLatestAndroid } from "@/lib/app-release-cache.js";

/**
 * The permanent link to the newest Android APK: gharbasket.co.in/download/android redirects to the
 * newest `android-v*` release's GharBasket.apk (lib/app-release.js), so it can be shared once and
 * never changes. A temporary (302) redirect, as the target moves with every release.
 */
export async function GET() {
  const apk = await getLatestAndroid();
  return Response.redirect(apk.url, 302);
}
