/**
 * The newest Android app (APK) for the homepage's "get the app" block (components/public/GetTheApp.jsx)
 * and its permanent link (/download/android). Each version is a GitHub release of this repository tagged `android-v<x.y.z>`
 * with one asset, `GharBasket.apk` (handbook 12.10). The repository's own "latest" release is the
 * handbook, so the Android ones are found by their tag, never by GitHub's "latest".
 *
 * @typedef {{ version: string, url: string, sizeBytes: number, publishedAt: string }} AndroidRelease
 */

export const RELEASES_API =
  "https://api.github.com/repos/prelekar7/GharBasket/releases?per_page=30";
const TAG = /^android-v(\d+)\.(\d+)\.(\d+)$/;
export const APK_NAME = "GharBasket.apk";

/** Used when GitHub cannot be asked (rate limit, outage): the newest release when this was written. */
export const FALLBACK = /** @type {AndroidRelease} */ ({
  version: "0.1.1",
  url: "https://github.com/prelekar7/GharBasket/releases/download/android-v0.1.1/GharBasket.apk",
  sizeBytes: 33586581,
  publishedAt: "2026-12-01T16:10:00Z",
});

/** Orders two [major, minor, patch] versions. @param {number[]} a @param {number[]} b */
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * The highest `android-v` version among published releases that carry the APK, or null.
 * @param {Array<{ tag_name: string, draft?: boolean, prerelease?: boolean, published_at?: string | null, assets?: Array<{ name: string, browser_download_url: string, size: number }> }>} releases
 * @returns {AndroidRelease | null}
 */
export function pickLatestAndroid(releases) {
  /** @type {{ rank: number[], release: AndroidRelease } | null} */
  let best = null;
  for (const r of releases) {
    const m = TAG.exec(r.tag_name);
    const apk = r.assets?.find((a) => a.name === APK_NAME);
    if (!m || r.draft || r.prerelease || !apk) continue;
    const rank = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!best || compare(rank, best.rank) > 0)
      best = {
        rank,
        release: {
          version: `${m[1]}.${m[2]}.${m[3]}`,
          url: apk.browser_download_url,
          sizeBytes: apk.size,
          publishedAt: r.published_at ?? "",
        },
      };
  }
  return best?.release ?? null;
}

/**
 * Asks GitHub for the releases and picks the newest Android one; FALLBACK when that fails.
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<AndroidRelease>}
 */
export async function fetchLatestAndroid(fetchImpl = fetch) {
  try {
    const response = await fetchImpl(RELEASES_API, {
      headers: { accept: "application/vnd.github+json", "user-agent": "gharbasket-site" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return FALLBACK;
    return pickLatestAndroid(await response.json()) ?? FALLBACK;
  } catch {
    return FALLBACK;
  }
}
