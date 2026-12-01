import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PHOTOS_UNAVAILABLE, photoView } from "./handoff-photos.js";

const link = (/** @type {string} */ url) => ({ url, expires_at: "2026-10-06T11:15:00+05:30" });

describe("photoView", () => {
  test("no photos: nothing to show", () => {
    assert.deepEqual(photoView({ photos: 0, photo_urls: [] }), { state: "none", links: [] });
  });

  test("links come with alt text that counts them", () => {
    const v = photoView({ photos: 2, photo_urls: [link("https://s/a"), link("https://s/b")] });
    assert.equal(v.state, "links");
    assert.deepEqual(v.links, [
      { url: "https://s/a", alt: "Hand-off photo 1 of 2" },
      { url: "https://s/b", alt: "Hand-off photo 2 of 2" },
    ]);
  });

  test("photos but no links (storage down) is unavailable, not empty", () => {
    assert.equal(photoView({ photos: 3, photo_urls: [] }).state, "unavailable");
    assert.equal(photoView({ photos: 1 }).state, "unavailable");
    assert.match(PHOTOS_UNAVAILABLE, /can't be shown right now/);
  });
});
