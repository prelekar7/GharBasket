// Pickups mock: the real M7 section 3.6 contract for the console's Pickups page.
//   GET /v1/hubs/{id}/pickups?date=   hub manager (the hub) and admin; no-store; date is today - 7 .. today + 1 (IST)
//     { hub_id, date, totals: { empties, donations, bags }, items: [HubPickupStop] }, by departure, vehicle label, seq
//     [] before the day's routes start; 404 hub_ops.hub_not_found; 422 for a date outside the window
// The story: today's van EV-1 is out. Sunrise Towers is done (4 of 4 crates, one donation collected, one not ready, one kept
// bag collected); Krishna Kunj has not been reached, so everything there is still expected. Yesterday's route is finished.
import { HttpResponse, http } from "msw";
import { deny, istDay } from "./adminShared.js";
import { KHARGHAR_HUB_ID } from "./hubs.js";
import { SOCIETY_ID } from "./ids.js";
import { mockUuid, problem } from "./util.js";

const HUB_ID = KHARGHAR_HUB_ID;
const READERS = ["admin", "hub_manager"];
const VEHICLE = { id: mockUuid("b400", 1), label: "EV-1", kind: "cargo_3w" };
const SUNRISE = { id: SOCIETY_ID["sunrise-towers"], name: "Sunrise Towers" };
const KRISHNA = { id: SOCIETY_ID["krishna-kunj"], name: "Krishna Kunj" };

/** The IST date `days` from today, "2026-10-06". @param {number} days */
const dateOf = (days) => istDay(days, 12, 0).slice(0, 10);

/**
 * One stop's row.
 * @param {number} n @param {number} seq @param {{ id: string, name: string }} society
 * @param {"pending" | "handed_over"} stop_status @param {number} expected @param {number | null} collected
 * @param {Record<string, any>[]} donations @param {Record<string, any>[]} bags
 */
const stopRow = (n, seq, society, stop_status, expected, collected, donations, bags) => ({
  stop_id: mockUuid("b430", 100 + n),
  route_id: mockUuid("b420", 1),
  vehicle: VEHICLE,
  seq,
  society,
  stop_status,
  empties_expected: expected,
  pickups: { empties_collected: collected, donations, bags },
});

/** @param {number} n @param {string} items @param {string} flat @param {string} status */
const donation = (n, items, flat, status) => ({
  donation_id: mockUuid("b900", n),
  items,
  flat_label: flat,
  status,
});

/** @param {string} date */
function itemsOf(date) {
  if (date === dateOf(0)) {
    return [
      stopRow(
        1,
        1,
        SUNRISE,
        "handed_over",
        4,
        4,
        [
          donation(1, "clothes 3 kg, toys 2", "B wing, 402", "collected"),
          donation(2, "books 5", "A wing, 101", "not_ready"),
        ],
        [{ order_id: mockUuid("b700", 1), flat_label: "C wing, 305", status: "collected" }],
      ),
      stopRow(
        2,
        2,
        KRISHNA,
        "pending",
        2,
        null,
        [donation(3, "clothes 2 kg", "D wing, 12", "expected")],
        [],
      ),
    ];
  }
  if (date === dateOf(-1)) {
    return [stopRow(3, 1, SUNRISE, "handed_over", 3, 3, [], [])];
  }
  return [];
}

/** The totals the way the API counts them: `expected` is only what is still waiting. @param {ReturnType<typeof itemsOf>} items */
function totalsOf(items) {
  const count = (/** @type {"donations" | "bags"} */ kind) => {
    const all = items.flatMap((i) => i.pickups[kind]);
    const by = (/** @type {string} */ s) => all.filter((x) => x.status === s).length;
    return { expected: by("expected"), collected: by("collected"), not_ready: by("not_ready") };
  };
  return {
    empties: {
      expected: items.reduce((n, i) => n + i.empties_expected, 0),
      collected: items.reduce((n, i) => n + (i.pickups.empties_collected ?? 0), 0),
    },
    donations: count("donations"),
    bags: count("bags"),
  };
}

export const pickupsHandlers = [
  http.get("*/v1/hubs/:hub/pickups", ({ request, params }) => {
    const refused = deny(request, READERS);
    if (refused) return refused;
    if (params.hub !== HUB_ID) return problem(404, "hub_ops.hub_not_found", "No such hub");
    const date = new URL(request.url).searchParams.get("date") ?? dateOf(0);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < dateOf(-7) || date > dateOf(1))
      return problem(422, "request.invalid", "Pick a day from the last week to tomorrow");
    const items = itemsOf(date);
    return HttpResponse.json(
      { hub_id: HUB_ID, date, totals: totalsOf(items), items },
      { headers: { "cache-control": "no-store" } },
    );
  }),
];
