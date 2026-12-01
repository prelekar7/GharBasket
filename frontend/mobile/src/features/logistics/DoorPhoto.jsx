import { Skeleton } from "@gharbasket/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { clockTime, istClock } from "@/features/subscriptions/format.js";

/**
 * The household's own door photo (M7 §3.5): when a delivery was proven with a photo, the delivery
 * card carries `proof.photo_url`, a link that lasts 5 minutes. If the picture does not load (the
 * link ran out), the card is fetched once more for a fresh link; if that fails too, or storage is
 * down and there is no link, a short line says so. Scan and code proofs show nothing here.
 * @param {{ orderId: string, proof: import("./tracking.js").Delivery["proof"] | undefined }} props
 */
export function DoorPhoto({ orderId, proof }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const url = proof?.photo_url ?? null;
  // The link that failed to load, and whether the fresh one is still on its way.
  const [failed, setFailed] = useState(
    /** @type {{ url: string, refetching: boolean } | null} */ (null),
  );
  const [retried, setRetried] = useState(false);
  if (proof?.kind !== "photo") return null;

  /** The photo did not load: fetch the card once more, then give up. */
  const onError = () => {
    if (retried) {
      setFailed({ url: url ?? "", refetching: false });
      return;
    }
    setRetried(true);
    setFailed({ url: url ?? "", refetching: true });
    queryClient
      .invalidateQueries({ queryKey: ["delivery", orderId] })
      .catch(() => {})
      .finally(() => setFailed((f) => f && { ...f, refetching: false }));
  };

  const broken = !url || failed?.url === url;
  const time = clockTime(istClock(proof.at), i18n.resolvedLanguage ?? "en-IN");
  return (
    <section className="flex flex-col gap-2 rounded-md bg-surface px-3.5 py-3">
      <strong>{t("track.photoTitle")}</strong>
      {!broken && (
        <img
          src={url}
          alt={t("track.photoTitle")}
          loading="lazy"
          onError={onError}
          className="max-h-[320px] w-full rounded-md object-cover"
        />
      )}
      {broken && failed?.refetching && <Skeleton className="h-[180px] w-full" />}
      {broken && !failed?.refetching && (
        <p className="m-0 text-sm leading-5 text-fg-secondary">{t("track.photoGone")}</p>
      )}
      {!broken && (
        <span className="text-sm leading-5 text-fg-secondary">{t("track.photoAt", { time })}</span>
      )}
    </section>
  );
}
