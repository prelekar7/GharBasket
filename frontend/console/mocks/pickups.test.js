// The pickups mock answers with the real M7 section 3.6 shape and rules; the page's helpers read it.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dayOptions,
  emptiesText,
  pickDate,
  tileTexts,
} from "../app/(console)/(hub)/pickups/pickups.js";
import { istDay } from "./adminShared.js";
import { getResponse } from "./contract.js";
import { KHARGHAR_HUB_ID } from "./hubs.js";
import { pickupsHandlers } from "./pickups.js";

const TODAY = istDay(0, 12, 0).slice(0, 10);

/** @param {string} path @param {string | null} [role] */
async function get(path, role = "hub_manager") {
  const response = await getResponse(
    pickupsHandlers,
    new Request(`http://mock.gharbasket.local${path}`, {
      headers: role ? { "x-gb-role": role } : {},
    }),
  );
  assert.ok(response, `no handler for ${path}`);
  return { status: response.status, body: /** @type {any} */ (await response.json()), response };
}

test("today's pickups: totals count what is still expected, collected and not ready, and stops keep flat labels", async () => {
  const { status, body, response } = await get(`/v1/hubs/${KHARGHAR_HUB_ID}/pickups`);
  assert.equal(status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.date, TODAY);
  assert.deepEqual(body.totals.empties, { expected: 6, collected: 4 });
  assert.deepEqual(body.totals.donations, { expected: 1, collected: 1, not_ready: 1 });
  assert.deepEqual(body.totals.bags, { expected: 0, collected: 1, not_ready: 0 });
  assert.deepEqual(
    body.items.map((/** @type {any} */ i) => [i.vehicle.label, i.seq]),
    [
      ["EV-1", 1],
      ["EV-1", 2],
    ],
  );
  assert.equal(body.items[0].pickups.donations[0].flat_label, "B wing, 402");
  assert.equal(body.items[1].pickups.empties_collected, null, "not reported yet");
});

test("a day before the routes start is an empty list; a day outside the window is refused", async () => {
  const tomorrow = istDay(1, 12, 0).slice(0, 10);
  const empty = await get(`/v1/hubs/${KHARGHAR_HUB_ID}/pickups?date=${tomorrow}`);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.items, []);
  assert.deepEqual(empty.body.totals.empties, { expected: 0, collected: 0 });
  const old = istDay(-9, 12, 0).slice(0, 10);
  assert.equal((await get(`/v1/hubs/${KHARGHAR_HUB_ID}/pickups?date=${old}`)).status, 422);
});

test("hub staff and admins only; another hub is not found", async () => {
  assert.equal((await get(`/v1/hubs/${KHARGHAR_HUB_ID}/pickups`, "admin")).status, 200);
  assert.equal((await get(`/v1/hubs/${KHARGHAR_HUB_ID}/pickups`, "franchise_owner")).status, 403);
  assert.equal((await get(`/v1/hubs/${KHARGHAR_HUB_ID}/pickups`, null)).status, 403);
  assert.equal((await get("/v1/hubs/0199a000-0000-7000-8000-00000000ffff/pickups")).status, 404);
});

test("the day picker runs from tomorrow back a week and ignores a date outside that", () => {
  const days = dayOptions("2026-10-06");
  assert.equal(days.length, 9);
  assert.deepEqual(days[0], { value: "2026-10-07", label: "Tomorrow · Wed 7 Oct" });
  assert.equal(days[1].label, "Today · Tue 6 Oct");
  assert.equal(days[2].label, "Yesterday · Mon 5 Oct");
  assert.equal(days[8].value, "2026-09-29");
  assert.equal(pickDate("2026-10-03", "2026-10-06"), "2026-10-03");
  assert.equal(pickDate("2026-09-01", "2026-10-06"), "2026-10-06");
  assert.equal(pickDate("nonsense", "2026-10-06"), "2026-10-06");
  assert.equal(pickDate(undefined, "2026-10-06"), "2026-10-06");
});

test("the tiles and the empties line say what is missing in words", async () => {
  const { body } = await get(`/v1/hubs/${KHARGHAR_HUB_ID}/pickups`);
  const t = tileTexts(body.totals);
  assert.equal(t.empties.value, "4 of 6");
  assert.equal(t.donations.hint, "1 still expected · 1 not ready");
  assert.equal(emptiesText(body.items[0]), "4 of 4 collected");
  assert.equal(emptiesText(body.items[1]), "2 expected, not reported yet");
  const none = tileTexts({
    empties: { expected: 0, collected: 0 },
    donations: { expected: 0, collected: 0, not_ready: 0 },
    bags: { expected: 0, collected: 0, not_ready: 0 },
  });
  assert.equal(none.bags.hint, "No bags for this day");
});
