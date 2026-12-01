"use client";

import { useState } from "react";
import { PHOTOS_UNAVAILABLE, photoView } from "@/lib/handoff-photos.js";

/**
 * The proof photos of one hand-off, as thumbnails that open the full image in a new tab. The links are 5-minute
 * signed URLs minted (and audit-logged) when the list loaded, so they are not re-fetched here: if one fails to
 * load, the set shows the "can't be shown" line instead of a broken image.
 * @param {{ handoff: { photos: number, photo_urls?: { url: string, expires_at: string }[] } }} props
 */
export function HandoffPhotos({ handoff }) {
  const [failed, setFailed] = useState(false);
  const view = photoView(handoff);
  if (view.state === "none")
    return <p className="text-sm leading-5 text-fg-secondary">No photos.</p>;
  if (view.state === "unavailable" || failed)
    return <p className="text-sm leading-5 text-fg-secondary">{PHOTOS_UNAVAILABLE}</p>;
  return (
    <div className="grid grid-cols-3 gap-2">
      {view.links.map((p) => (
        <a key={p.url} href={p.url} target="_blank" rel="noreferrer">
          {/* biome-ignore lint/performance/noImgElement: a 5-minute signed link, not an optimisable asset */}
          <img
            src={p.url}
            alt={p.alt}
            onError={() => setFailed(true)}
            className="aspect-square w-full rounded-sm object-cover"
          />
        </a>
      ))}
    </div>
  );
}
