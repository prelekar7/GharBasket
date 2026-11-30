import { shortDate } from "@/features/subscriptions/format.js";
import { istDate } from "./entries.js";

/**
 * Words for a Kindness history line (M5 §3.6). Points that came from a donation say so; a kind the
 * app doesn't know yet gets a generic label.
 * @param {import("i18next").TFunction} t
 * @param {import("./queries.js").PointsEntry} e
 */
export function pointsLabel(t, e) {
  if (e.kind === "points_earned")
    return t(
      e.ref?.type === "donation" ? "kindness.entries.fromDonation" : "kindness.entries.earned",
    );
  if (e.kind === "points_expired") return t("kindness.entries.expired");
  if (e.kind === "points_donated") return t("kindness.entries.donated");
  return t("kindness.entries.generic");
}

/**
 * The small line under a history row: the day it happened, and for earned points the day they run
 * out (an IST date).
 * @param {import("i18next").TFunction} t
 * @param {import("./queries.js").PointsEntry} e
 * @param {string} lang
 */
export function pointsDetail(t, e, lang) {
  const day = shortDate(istDate(e.at), lang);
  return e.kind === "points_earned" && e.expires_on
    ? t("kindness.entries.detailExpires", { day, date: shortDate(e.expires_on, lang) })
    : day;
}
