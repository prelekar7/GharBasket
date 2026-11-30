import { apiGet } from "@/lib/api.js";
import { apiAll } from "@/lib/api-pages.js";
import { getRole } from "@/lib/auth.js";
import { currentHub } from "@/lib/hub.js";
import { istDate } from "@/lib/payout-weeks.js";

/**
 * The hub's review queues and its partners (docs/modules/M8-partners.md §3.1 and §3.3). Applications whose documents are
 * all in wait in `kyc_pending` (the API's review queue); `applied` ones are still missing a document. Partners come as
 * `PartnerStaff`, any kind and status. Numbers on a document arrive masked; the console never sees a full one. The hub's
 * rate card (§3.6) comes with them; only an admin may change it.
 * @returns {Promise<{ applications: import("@/lib/partners.js").ApplicationReview[], partners: import("@/lib/partners.js").PartnerStaff[],
 *   now: number, rates: import("@/lib/rate-card.js").Rate[], hubId: string, today: string, canEditRates: boolean }>}
 */
export async function getPartnerLists() {
  const [hub, role] = await Promise.all([currentHub(), getRole()]);
  const base = `/v1/hubs/${encodeURIComponent(hub.id)}`;
  const [waiting, missing, partners, card] = await Promise.all([
    apiAll(`${base}/partner-applications`, { status: "kyc_pending" }),
    apiAll(`${base}/partner-applications`, { status: "applied" }),
    apiAll(`${base}/partners`),
    apiGet(`${base}/partner-rates`),
  ]);
  const now = Date.now(); // after the cookies are read, as cacheComponents requires
  return {
    applications: [...waiting.items, ...missing.items],
    partners: partners.items,
    now,
    rates: card.rates,
    hubId: hub.id,
    today: istDate(now),
    canEditRates: role === "admin",
  };
}
