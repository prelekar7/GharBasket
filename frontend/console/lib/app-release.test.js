import assert from "node:assert/strict";
import { test } from "node:test";
import { APK_NAME, FALLBACK, fetchLatestAndroid, pickLatestAndroid } from "./app-release.js";

/** @param {string} tag @param {object} [extra] */
const release = (tag, extra = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: "2026-12-01T00:00:00Z",
  assets: [
    {
      name: APK_NAME,
      browser_download_url: `https://github.com/x/y/releases/download/${tag}/${APK_NAME}`,
      size: 100,
    },
  ],
  ...extra,
});

test("picks the highest android version, by number, not by list order or GitHub's latest", () => {
  const latest = pickLatestAndroid([
    release("handbook-v1.0"),
    release("android-v0.1.1"),
    release("android-v0.10.0"),
    release("android-v0.9.9"),
  ]);
  assert.equal(latest?.version, "0.10.0");
  assert.equal(
    latest?.url,
    "https://github.com/x/y/releases/download/android-v0.10.0/GharBasket.apk",
  );
});

test("skips drafts, pre-releases and releases without the APK", () => {
  const latest = pickLatestAndroid([
    release("android-v0.1.0"),
    release("android-v0.3.0", { draft: true }),
    release("android-v0.2.0", { prerelease: true }),
    release("android-v0.1.5", {
      assets: [{ name: "notes.txt", browser_download_url: "", size: 1 }],
    }),
  ]);
  assert.equal(latest?.version, "0.1.0");
  assert.equal(pickLatestAndroid([release("handbook-v1.0")]), null);
});

test("the fallback is a real download link", () => {
  assert.match(
    FALLBACK.url,
    /^https:\/\/github\.com\/prelekar7\/GharBasket\/releases\/download\/android-v\d+\.\d+\.\d+\/GharBasket\.apk$/,
  );
});

test("falls back to the known release when GitHub fails or answers badly", async () => {
  const down = /** @type {typeof fetch} */ (
    async () => {
      throw new Error("offline");
    }
  );
  const limited = /** @type {typeof fetch} */ (async () => new Response("{}", { status: 403 }));
  const ok = /** @type {typeof fetch} */ (
    async () => Response.json([release("android-v0.2.0"), release("android-v0.1.1")])
  );
  assert.deepEqual(await fetchLatestAndroid(down), FALLBACK);
  assert.deepEqual(await fetchLatestAndroid(limited), FALLBACK);
  assert.equal((await fetchLatestAndroid(ok)).version, "0.2.0");
});
