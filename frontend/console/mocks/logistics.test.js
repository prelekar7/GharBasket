// The logistics mocks answer with the real M7 shapes and rules (docs/modules/M7-logistics.md §3.1 to §3.4).
import assert from "node:assert/strict";
import { test } from "node:test";
import { getResponse } from "msw";
import { firstEvent } from "../lib/sse.js";
import { istDay } from "./adminShared.js";
import { KHARGHAR_HUB_ID } from "./hubs.js";
import { logisticsHandlers } from "./logistics.js";

const HUB = `/v1/hubs/${KHARGHAR_HUB_ID}`;
const TODAY = istDay(0, 0, 0).slice(0, 10);
const TOMORROW = istDay(1, 0, 0).slice(0, 10);
let keyCount = 0;

/**
 * @param {string} method @param {string} path
 * @param {{ body?: unknown, role?: string, key?: string, version?: number | null }} [options] `version` is sent as If-Match
 */
async function send(method, path, { body, role = "hub_manager", key, version } = {}) {
  const headers = /** @type {Record<string, string>} */ ({ "x-gb-role": role });
  if (body !== undefined) headers["content-type"] = "application/json";
  if (version != null) headers["if-match"] = `"${version}"`;
  if (method === "POST") headers["idempotency-key"] = key ?? `k${++keyCount}`;
  const response = await getResponse(
    logisticsHandlers,
    new Request(`http://mock.gharbasket.local${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  assert.ok(response, `no handler for ${method} ${path}`);
  return response;
}

/** @param {Parameters<typeof send>} args */
async function call(...args) {
  const response = await send(...args);
  return { status: response.status, body: /** @type {any} */ (await response.json()), response };
}

test("vehicles list by label and a new one takes the defaults of its kind", async () => {
  const list = await call("GET", `${HUB}/vehicles`);
  const labels = /** @type {any[]} */ (list.body.items).map((v) => v.label);
  assert.deepEqual(
    labels,
    [...labels].sort((a, b) => a.localeCompare(b, "en", { numeric: true })),
  );
  assert.equal((await call("GET", `${HUB}/vehicles?active=false`)).body.items.length, 1);
  const made = await call("POST", `${HUB}/vehicles`, {
    body: { label: "TW-2", kind: "two_wheeler" },
  });
  assert.equal(made.status, 201);
  assert.deepEqual(
    [
      made.body.capacity_kg,
      made.body.capacity_crates,
      made.body.capacity_tiffins,
      made.body.active,
    ],
    [40, 0, 30, true],
  );
});

test("a vehicle needs a free label, sane limits and a rider of the hub", async () => {
  const dup = await call("POST", `${HUB}/vehicles`, { body: { label: "ev-1", kind: "cargo_3w" } });
  assert.equal(dup.status, 409);
  const bad = await call("POST", `${HUB}/vehicles`, {
    body: { label: "EV-9", kind: "cargo_3w", capacity_kg: 5, capacity_crates: 400 },
  });
  assert.equal(bad.status, 422);
  assert.deepEqual(/** @type {any[]} */ (bad.body.errors).map((e) => e.loc.at(-1)).sort(), [
    "capacity_crates",
    "capacity_kg",
  ]);
  const rider = await call("POST", `${HUB}/vehicles`, {
    body: {
      label: "EV-9",
      kind: "cargo_3w",
      default_rider_user_id: "0199b310-0000-7000-8000-0000000000ff",
    },
  });
  assert.equal(rider.body.code, "logistics.rider_invalid");
  assert.equal(
    (await send("POST", `${HUB}/vehicles`, { body: {}, role: "franchise_owner" })).status,
    403,
  );
  assert.equal(
    (await send("POST", `${HUB}/vehicles`, { body: { label: "x" }, key: "" })).status,
    400,
  );
});

test("today's route is out with stops that carry the society's position, and its live snapshot comes first", async () => {
  const routes = await call("GET", `${HUB}/routes?date=${TODAY}`);
  assert.equal(routes.body.items.length, 1);
  const [summary] = routes.body.items;
  assert.equal(summary.status, "in_progress");
  assert.equal(summary.stops_done, 1);
  const detail = await call("GET", `/v1/routes/${summary.id}`);
  assert.equal(detail.response.headers.get("etag"), `"${summary.version}"`);
  assert.equal(detail.body.stops[0].society.location.lat > 0, true);
  assert.match(detail.body.stops[0].navigate_url, /google\.com\/maps/);
  const live = await send("GET", `/v1/routes/${summary.id}/live`);
  assert.match(live.headers.get("content-type") ?? "", /text\/event-stream/);
  const snapshot = await firstEvent(
    /** @type {ReadableStream<Uint8Array>} */ (live.body),
    "snapshot",
  );
  assert.equal(snapshot.route_id, summary.id);
  assert.ok(snapshot.position.lat && snapshot.position.age_s >= 0);
  assert.equal(snapshot.stops.length, 2);
  assert.equal((await call("GET", "/v1/routes/nope")).body.code, "logistics.route_not_found");
});

test("tomorrow's plan has problems: publishing needs them accepted, then it replaces nothing and its routes publish", async () => {
  const plans = await call("GET", `${HUB}/route-plans?date=${TOMORROW}&kind=box`);
  const [plan] = plans.body.items;
  assert.equal(plan.status, "solved");
  assert.equal(plan.routes, undefined);
  assert.ok(plan.summary.problems.length > 0);
  const refused = await call("POST", `/v1/route-plans/${plan.id}/publish`, { body: {} });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "logistics.plan_has_problems");
  const ok = await call("POST", `/v1/route-plans/${plan.id}/publish`, {
    body: { accept_problems: true },
  });
  assert.equal(ok.body.status, "published");
  assert.ok(ok.body.published_at);
  assert.ok(/** @type {any[]} */ (ok.body.routes).every((r) => r.status === "published"));
  assert.equal(
    (await call("POST", `/v1/route-plans/${plan.id}/publish`, { body: {} })).body.code,
    "logistics.plan_not_solved",
  );
});

test("a solve is accepted at once, only one runs at a time, and polling finishes it", async () => {
  const bad = await call("POST", `${HUB}/route-plans`, {
    body: { date: "2020-01-01", kind: "box" },
  });
  assert.equal(bad.body.code, "logistics.date_out_of_range");
  const started = await call("POST", `${HUB}/route-plans`, {
    body: { date: TOMORROW, kind: "box" },
  });
  assert.equal(started.status, 202);
  assert.equal(started.body.status, "queued");
  assert.equal(started.body.summary, null);
  const again = await call("POST", `${HUB}/route-plans`, { body: { date: TOMORROW, kind: "box" } });
  assert.equal(again.body.code, "logistics.solve_running");
  assert.equal((await call("GET", `/v1/route-plans/${started.body.id}`)).body.status, "solving");
  const done = await call("GET", `/v1/route-plans/${started.body.id}`);
  assert.equal(done.body.status, "solved");
  assert.ok(done.body.source && done.body.summary.km > 0);
  assert.equal(
    (
      await send("POST", `${HUB}/route-plans`, {
        body: { date: TOMORROW, kind: "box" },
        role: "admin",
      })
    ).status,
    403,
  );
});

test("deliveries are a page of Delivery rows, and a hub manager settles an order that waits", async () => {
  const list = await call("GET", `${HUB}/deliveries?date=${TODAY}`);
  assert.equal(list.body.next_cursor, null);
  const items = /** @type {any[]} */ (list.body.items);
  assert.ok(items.length > 50);
  assert.ok(items.every((d) => d.order_id && d.society_id && !("flat" in d) && !("name" in d)));
  const triage = items.find((d) => d.status === "triage");
  const delivered = items.find((d) => d.status === "delivered");
  const url = (/** @type {string} */ id) => `/v1/deliveries/${id}/resolve`;
  assert.equal(
    (await call("POST", url(delivered.order_id), { body: { outcome: "refund", note: "x" } })).body
      .code,
    "logistics.not_undelivered",
  );
  const noNote = await call("POST", url(triage.order_id), { body: { outcome: "refund" } });
  assert.equal(noNote.status, 422);
  assert.equal(noNote.body.errors[0].loc.at(-1), "note");
  const tooMuch = await call("POST", url(triage.order_id), {
    body: { outcome: "refund", refund_paise: 10_000_000, note: "x" },
  });
  assert.equal(tooMuch.body.code, "logistics.refund_invalid");
  assert.ok(tooMuch.body.max_paise > 0);
  const redeliver = await call("POST", url(triage.order_id), {
    body: { outcome: "redeliver", note: "family agreed" },
  });
  assert.deepEqual(
    [redeliver.body.status, redeliver.body.attempt, redeliver.body.by],
    ["redelivery", 2, "hub"],
  );
  assert.equal(
    (await call("POST", url(triage.order_id), { body: { outcome: "refund", note: "x" } })).body
      .code,
    "logistics.not_undelivered",
  );
  assert.equal(
    (await call("GET", `${HUB}/deliveries?date=${TODAY}&status=redelivery`)).body.items.length,
    1,
  );
});

const SUNIL = "0199b310-0000-7000-8000-000000000006";
const STRANGER = "0199b310-0000-7000-8000-0000000000ff";

test("a vehicle is edited, deactivated and activated with If-Match; only a change raises the version", async () => {
  const list = await call("GET", `${HUB}/vehicles`);
  const ev2 = list.body.items.find((/** @type {any} */ v) => v.label === "EV-2");
  const v0 = ev2.version;
  const patch = (/** @type {object} */ body, /** @type {number | null} */ version) =>
    call("PATCH", `/v1/vehicles/${ev2.id}`, { body, version });

  assert.equal((await patch({ active: false }, null)).status, 428);
  const stale = await patch({ active: false }, v0 + 5);
  assert.deepEqual([stale.status, stale.body.code], [412, "request.version_mismatch"]);

  const off = await patch({ active: false }, v0);
  assert.deepEqual([off.status, off.body.active, off.body.version], [200, false, v0 + 1]);
  assert.equal(off.response.headers.get("etag"), `"${v0 + 1}"`);
  const active = (await call("GET", `${HUB}/vehicles?active=true`)).body.items;
  assert.ok(!active.some((/** @type {any} */ v) => v.id === ev2.id));
  assert.equal((await patch({ active: false }, v0 + 1)).body.version, v0 + 1);

  const renamed = await patch({ label: "EV-2B", capacity_kg: 380, registration: null }, v0 + 1);
  assert.deepEqual(
    [renamed.body.label, renamed.body.capacity_kg, renamed.body.registration, renamed.body.version],
    ["EV-2B", 380, null, v0 + 2],
  );
  assert.equal((await patch({ label: "ev-1" }, v0 + 2)).body.code, "logistics.vehicle_label_taken");
  const bad = await patch({ registration: "mh 46", capacity_crates: 400 }, v0 + 2);
  assert.equal(bad.status, 422);
  assert.deepEqual(/** @type {any[]} */ (bad.body.errors).map((e) => e.loc.at(-1)).sort(), [
    "capacity_crates",
    "registration",
  ]);
  assert.equal(
    (await patch({ capacity_crates: 0 }, v0 + 2)).body.code,
    "logistics.capacity_invalid",
  );
  const stranger = await patch({ default_rider_user_id: STRANGER }, v0 + 2);
  assert.equal(stranger.body.code, "logistics.rider_invalid");
  const rider = await patch({ default_rider_user_id: SUNIL }, v0 + 2);
  assert.equal(rider.body.default_rider.name, "Sunil Gaikwad");
  assert.equal((await patch({ default_rider_user_id: null }, v0 + 3)).body.default_rider, null);
  const back = await patch({ active: true, label: "EV-2" }, v0 + 4);
  assert.deepEqual([back.body.active, back.body.label], [true, "EV-2"]);

  const franchise = await call("PATCH", `/v1/vehicles/${ev2.id}`, {
    body: { active: false },
    version: back.body.version,
    role: "franchise_owner",
  });
  assert.equal(franchise.status, 403);
  const gone = await call("PATCH", "/v1/vehicles/nope", { body: {}, version: 1 });
  assert.equal(gone.body.code, "logistics.vehicle_not_found");
});

test("a route's rider and van change before the route starts, with If-Match, and not after", async () => {
  const day = await call("GET", `${HUB}/routes?date=${TOMORROW}`);
  const [first, second] = /** @type {any[]} */ (day.body.items);
  assert.equal(second.rider, null);
  const v0 = second.version;
  const vehicles = (await call("GET", `${HUB}/vehicles`)).body.items;
  const twoWheeler = vehicles.find((/** @type {any} */ v) => v.kind === "two_wheeler");
  const patch = (/** @type {object} */ body, /** @type {number | null} */ version) =>
    call("PATCH", `/v1/routes/${second.id}`, { body, version });

  assert.equal((await patch({ rider_user_id: SUNIL }, null)).status, 428);
  assert.equal((await patch({ rider_user_id: SUNIL }, v0 + 1)).status, 412);
  const set = await patch({ rider_user_id: SUNIL }, v0);
  assert.deepEqual(
    [set.status, set.body.rider.name, set.body.version],
    [200, "Sunil Gaikwad", v0 + 1],
  );
  assert.equal(set.response.headers.get("etag"), `"${v0 + 1}"`);
  assert.equal((await call("GET", `/v1/routes/${second.id}`)).body.rider.user_id, SUNIL);

  assert.equal(
    (await patch({ rider_user_id: STRANGER }, v0 + 1)).body.code,
    "logistics.rider_invalid",
  );
  const taken = await patch({ vehicle_id: first.vehicle.id }, v0 + 1);
  assert.deepEqual([taken.status, taken.body.code], [422, "request.invalid"]);
  assert.equal((await patch({ vehicle_id: twoWheeler.id }, v0 + 1)).status, 422);
  assert.equal(
    (await patch({ vehicle_id: STRANGER }, v0 + 1)).body.code,
    "logistics.vehicle_not_found",
  );

  const off = await patch({ rider_user_id: null }, v0 + 1);
  assert.deepEqual([off.body.rider, off.body.version], [null, v0 + 2]);

  // The route that is out cannot change; neither can a role that is not the hub manager.
  const out = (await call("GET", `${HUB}/routes?date=${TODAY}`)).body.items[0];
  const started = await call("PATCH", `/v1/routes/${out.id}`, {
    body: { rider_user_id: SUNIL },
    version: out.version,
  });
  assert.equal(started.body.code, "logistics.routes_started");
  const admin = await call("PATCH", `/v1/routes/${second.id}`, {
    body: {},
    version: off.body.version,
    role: "admin",
  });
  assert.equal(admin.status, 403);
  assert.equal((await call("PATCH", "/v1/routes/nope", { body: {}, version: 1 })).status, 404);
});

test("a hub manager switches a stop to rider mode for the day, unless it was handed over", async () => {
  const [route] = (await call("GET", `${HUB}/routes?date=${TOMORROW}`)).body.items;
  const detail = (await call("GET", `/v1/routes/${route.id}`)).body;
  const stop = detail.stops[0];
  assert.equal(stop.rider_mode, false);
  const patch = (
    /** @type {string} */ stopId,
    /** @type {number | null} */ version,
    role = "hub_manager",
  ) => call("PATCH", `/v1/stops/${stopId}`, { body: { rider_mode: true }, version, role });

  assert.equal((await patch(stop.id, null)).status, 428);
  assert.equal((await patch(stop.id, detail.version + 1)).body.code, "request.version_mismatch");
  assert.equal((await patch(stop.id, detail.version, "admin")).status, 403);
  const done = await patch(stop.id, detail.version);
  assert.deepEqual([done.status, done.body.rider_mode], [200, true]);
  const after = (await call("GET", `/v1/routes/${route.id}`)).body;
  assert.deepEqual(
    [after.stops[0].rider_mode, after.stops[1].rider_mode, after.version],
    [true, detail.stops[1].rider_mode, detail.version],
  );

  const today = (await call("GET", `${HUB}/routes?date=${TODAY}`)).body.items[0];
  const out = (await call("GET", `/v1/routes/${today.id}`)).body;
  const handed = out.stops.find((/** @type {any} */ s) => s.status === "handed_over");
  assert.equal((await patch(handed.id, out.version)).body.code, "logistics.already_handed_over");
  assert.equal((await patch("nope", 1)).body.code, "logistics.stop_not_found");
});
