// GET /v1/hubs/{id}/pickups?date= (M7 section 3.6, hub manager and admin): what the vans bring back from the societies on one day,
// as the hub counts it. Pure helpers for the page; no imports, so server and client code can both use them.

/**
 * @typedef {"expected" | "collected" | "not_ready"} PickupStatus
 * @typedef {{ donation_id: string, items: string | null, flat_label: string | null, status: PickupStatus }} DonationPickup
 * @typedef {{ order_id: string, flat_label: string | null, status: PickupStatus }} BagPickup
 * @typedef {{ stop_id: string, route_id: string, vehicle: { id: string, label: string, kind: string }, seq: number,
 *   society: { id: string, name: string | null }, stop_status: "pending" | "arrived" | "handed_over" | "skipped",
 *   empties_expected: number,
 *   pickups: { empties_collected: number | null, donations: DonationPickup[], bags: BagPickup[] } }} PickupStop
 * @typedef {{ hub_id: string, date: string, items: PickupStop[], totals: {
 *   empties: { expected: number, collected: number },
 *   donations: { expected: number, collected: number, not_ready: number },
 *   bags: { expected: number, collected: number, not_ready: number } } }} HubPickups
 */

const DAY = 86_400_000;

/** The days the API accepts: a week back to tomorrow (IST). */
export const DAYS_BACK = 7;

/**
 * The days to choose from, tomorrow first: "Tomorrow", "Today", "Yesterday", then a weekday and date.
 * @param {string} today IST date
 * @returns {{ value: string, label: string }[]}
 */
export function dayOptions(today) {
  const base = new Date(`${today}T00:00:00Z`).getTime();
  return Array.from({ length: DAYS_BACK + 2 }, (_, i) => {
    const offset = 1 - i;
    const value = new Date(base + offset * DAY).toISOString().slice(0, 10);
    const text = new Intl.DateTimeFormat("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    })
      .format(new Date(`${value}T00:00:00Z`))
      .replace(",", ""); // "Tue 6 Oct", as the other pages write a day
    const name =
      offset === 1 ? "Tomorrow" : offset === 0 ? "Today" : offset === -1 ? "Yesterday" : "";
    return { value, label: name ? `${name} · ${text}` : text };
  });
}

/**
 * The date to show: the one in the URL when it is a day the API accepts, else today.
 * @param {string | undefined} value `?date=`
 * @param {string} today IST "2026-10-06"
 */
export function pickDate(value, today) {
  return value && dayOptions(today).some((d) => d.value === value) ? value : today;
}

/** @type {Record<PickupStatus, { tone: "neutral" | "primary" | "danger", label: string }>} */
export const STATUS = {
  expected: { tone: "neutral", label: "Expected" },
  collected: { tone: "primary", label: "Collected" },
  not_ready: { tone: "danger", label: "Not ready" },
};

/**
 * The empties line of a stop: what the rider reported against what was expected.
 * @param {PickupStop} stop
 */
export function emptiesText(stop) {
  const got = stop.pickups.empties_collected;
  if (got == null) return `${stop.empties_expected} expected, not reported yet`;
  return `${got} of ${stop.empties_expected} collected`;
}

/**
 * The tiles' figures: a headline and a hint for each of empties, donations and bags.
 * @param {HubPickups["totals"]} t
 */
export function tileTexts(t) {
  /** @param {{ expected: number, collected: number, not_ready: number }} c @param {string} unit */
  const counted = (c, unit) => ({
    value: String(c.collected),
    hint:
      c.expected + c.collected + c.not_ready === 0
        ? `No ${unit} for this day`
        : `${c.expected} still expected · ${c.not_ready} not ready`,
  });
  return {
    empties: {
      value: `${t.empties.collected} of ${t.empties.expected}`,
      hint: t.empties.expected === 0 ? "No crates to take back" : "Crates the vans took back",
    },
    donations: counted(t.donations, "donations"),
    bags: counted(t.bags, "bags"),
  };
}
