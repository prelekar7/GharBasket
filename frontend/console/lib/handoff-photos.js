// What the Hand-offs page shows for a hand-off's proof photos (M9 section 3.5).

/** The text shown when the photos exist but cannot be shown (storage down, or a link failed to load). */
export const PHOTOS_UNAVAILABLE = "The photos can't be shown right now. Try again in a moment.";

/**
 * How to show a hand-off's photos. The API mints `photo_urls` as 5-minute signed links and audit-logs every
 * mint, so the page uses what the list gave it and never re-fetches; a link that has expired or fails to load
 * falls back to the same line as an empty list (reloading the page mints new ones).
 * @param {{ photos: number, photo_urls?: { url: string, expires_at: string }[] | null }} h
 * @returns {{ state: "none" | "links" | "unavailable", links: { url: string, alt: string }[] }}
 */
export function photoView(h) {
  const urls = h.photo_urls ?? [];
  if (h.photos <= 0) return { state: "none", links: [] };
  if (urls.length === 0) return { state: "unavailable", links: [] };
  return {
    state: "links",
    links: urls.map((p, i) => ({ url: p.url, alt: `Hand-off photo ${i + 1} of ${urls.length}` })),
  };
}
