import { cacheLife } from "next/cache";
import { fetchLatestAndroid } from "./app-release.js";

/**
 * The newest Android release (lib/app-release.js), asked of GitHub at most about once an hour: its
 * unauthenticated API allows 60 calls an hour per address, shared on Vercel.
 * @returns {Promise<import("./app-release.js").AndroidRelease>}
 */
export async function getLatestAndroid() {
  "use cache";
  cacheLife("hours");
  return fetchLatestAndroid();
}
