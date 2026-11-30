import { apiGet } from "@/lib/api.js";
import { currentHub } from "@/lib/hub.js";
import { istDate } from "@/lib/payout-weeks.js";
import { dayOptions, pickDate } from "./pickups.js";

/**
 * The hub's pickups for one day (`GET /v1/hubs/{id}/pickups?date=`, M7 section 3.6): the answer plus the days to pick from.
 * @param {string | undefined} requested `?date=` from the URL
 */
export async function getPickups(requested) {
  const hub = await currentHub();
  const today = istDate(Date.now()); // after the cookies are read, as cacheComponents requires
  const date = pickDate(requested, today);
  /** @type {import("./pickups.js").HubPickups} */
  const pickups = await apiGet(`/v1/hubs/${encodeURIComponent(hub.id)}/pickups`, {
    searchParams: { date },
  });
  return { date, days: dayOptions(today), pickups };
}
