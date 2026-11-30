// The hubs: the mocks answer with the real contract's shapes and rules (M6 §3.1: HubsOut, HubOut, HubPatch
// + If-Match).
import assert from "node:assert/strict";
import { test } from "node:test";
import { getResponse, invalidOnPurpose } from "./contract.js";
import { hubadminHandlers } from "./hubadmin.js";
import { hubsHandlers, KHARGHAR_HUB_ID, TALOJA_HUB_ID } from "./hubs.js";

const handlers = [...hubsHandlers, ...hubadminHandlers];

/**
 * @param {string} method @param {string} path
 * @param {{ body?: unknown, role?: string, headers?: Record<string, string> }} [options]
 */
async function call(method, path, { body, role = "admin", headers = {} } = {}) {
  const h = /** @type {Record<string, string>} */ ({ "x-gb-role": role, ...headers });
  if (body !== undefined) h["content-type"] = "application/json";
  const response = await getResponse(
    handlers,
    new Request(`http://mock.gharbasket.local${path}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  assert.ok(response, `no handler for ${method} ${path}`);
  return {
    status: response.status,
    body: await response.json(),
    etag: response.headers.get("etag"),
  };
}

test("GET /v1/hubs is HubsOut: an admin sees every hub, a hub manager their own", async () => {
  const admin = await call("GET", "/v1/hubs");
  assert.deepEqual(Object.keys(admin.body), ["items"]);
  assert.deepEqual(Object.keys(admin.body.items[0]).sort(), ["id", "name", "slug", "status"]);
  assert.deepEqual(
    admin.body.items.map((/** @type {{ id: string }} */ h) => h.id),
    [KHARGHAR_HUB_ID, TALOJA_HUB_ID],
  );
  const manager = await call("GET", "/v1/hubs", { role: "hub_manager" });
  assert.deepEqual(
    manager.body.items.map((/** @type {{ id: string }} */ h) => h.id),
    [KHARGHAR_HUB_ID],
  );
});

test("an NGO coordinator and a catalog editor do not hold hubs:read", async () => {
  for (const role of ["ngo_coordinator", "catalog_editor"]) {
    assert.equal((await call("GET", "/v1/hubs", { role })).status, 403);
    assert.equal((await call("GET", `/v1/hubs/${KHARGHAR_HUB_ID}`, { role })).status, 403);
  }
});

test("GET /v1/hubs/{id} is HubOut with an ETag; an unknown hub is hub_ops.hub_not_found", async () => {
  const hub = await call("GET", `/v1/hubs/${KHARGHAR_HUB_ID}`);
  assert.equal(hub.status, 200);
  assert.deepEqual(Object.keys(hub.body).sort(), [
    "address",
    "created_at",
    "green_saving_max_paise",
    "green_saving_share_pct",
    "id",
    "location",
    "name",
    "pre_live_box_fee_paise",
    "procurement_buffer_pct",
    "service_area",
    "slug",
    "status",
    "timings",
    "updated_at",
    "version",
  ]);
  assert.equal(hub.etag, `"${hub.body.version}"`);
  const missing = await call("GET", "/v1/hubs/0199a000-0000-7000-8000-0000000000ff");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, "hub_ops.hub_not_found");
  // A hub manager does not read the second hub.
  assert.equal(
    (await call("GET", `/v1/hubs/${TALOJA_HUB_ID}`, { role: "hub_manager" })).status,
    403,
  );
});

test("PATCH /v1/admin/hubs/{id} needs If-Match and moves the version", async () => {
  const path = `/v1/admin/hubs/${TALOJA_HUB_ID}`;
  const area = {
    type: "Polygon",
    coordinates: [
      [
        [73.0, 19.0],
        [73.1, 19.0],
        [73.1, 19.1],
        [73.0, 19.0],
      ],
    ],
  };
  const before = (await call("GET", `/v1/hubs/${TALOJA_HUB_ID}`)).body.version;
  assert.equal(
    (await invalidOnPurpose(() => call("PATCH", path, { body: { service_area: area } }))).status,
    428,
  );
  const stale = await call("PATCH", path, {
    body: { service_area: area },
    headers: { "if-match": `"${before + 7}"` },
  });
  assert.equal(stale.status, 412);
  const saved = await call("PATCH", path, {
    body: { service_area: area },
    headers: { "if-match": `"${before}"` },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.version, before + 1);
  assert.deepEqual((await call("GET", `/v1/hubs/${TALOJA_HUB_ID}`)).body.service_area, area);
  assert.equal(
    (
      await call("PATCH", path, {
        body: { service_area: null },
        headers: { "if-match": `"${before + 1}"` },
      })
    ).status,
    200,
  );
  assert.equal(
    (await invalidOnPurpose(() => call("PATCH", path, { body: {}, role: "hub_manager" }))).status,
    403,
  );
});

const HUB = `/v1/hubs/${KHARGHAR_HUB_ID}`;
const ADMIN = `/v1/admin/hubs/${KHARGHAR_HUB_ID}`;

/** The current version, from the ETag. */
async function version() {
  const { etag } = await call("GET", HUB);
  return Number(etag?.replace(/"/g, ""));
}

test("PATCH changes only the fields sent, bumps the version, and a stale If-Match is 412", async () => {
  const v = await version();
  const done = await call("PATCH", ADMIN, {
    body: { procurement_buffer_pct: 15, timings: { packing: "05:30" } },
    headers: { "if-match": `"${v}"` },
  });
  assert.equal(done.status, 200);
  assert.equal(done.body.procurement_buffer_pct, 15);
  assert.deepEqual(done.body.timings, {
    receiving: "04:00",
    packing: "05:30",
    dispatch: "06:30",
    surplus: "12:30",
  });
  assert.equal(done.body.pre_live_box_fee_paise, 3000);
  assert.equal(done.body.version, v + 1);
  assert.equal(done.etag, `"${v + 1}"`);

  const stale = await call("PATCH", ADMIN, {
    body: { status: "paused" },
    headers: { "if-match": `"${v}"` },
  });
  assert.equal(stale.status, 412);
  assert.equal(stale.body.code, "request.version_mismatch");
  assert.equal((await call("GET", HUB)).body.status, "active");
});

test("a PATCH that changes nothing keeps the version", async () => {
  const v = await version();
  const same = await call("PATCH", ADMIN, {
    body: { procurement_buffer_pct: 15 },
    headers: { "if-match": `"${v}"` },
  });
  assert.equal(same.status, 200);
  assert.equal(same.body.version, v);
});

test("PATCH checks the values: ranges, null, unknown fields and the order of the times", async () => {
  const v = await version();
  const headers = { "if-match": `"${v}"` };
  for (const body of [
    { procurement_buffer_pct: 51 },
    { pre_live_box_fee_paise: 10_001 },
    { pre_live_box_fee_paise: 12.5 },
    { status: "planned" },
    { name: "ab" },
    { city: "Pune" },
  ]) {
    const res = await invalidOnPurpose(() => call("PATCH", ADMIN, { body, headers }));
    assert.equal(res.status, 422, JSON.stringify(body));
    assert.equal(res.body.code, "request.invalid");
  }
  // The schema allows null; the service refuses it for every field but service_area.
  const noAddress = await call("PATCH", ADMIN, { body: { address: null }, headers });
  assert.equal(noAddress.body.code, "request.invalid");
  const order = await call("PATCH", ADMIN, { body: { timings: { packing: "03:00" } }, headers });
  assert.equal(order.status, 422);
  assert.equal(order.body.code, "hub_ops.timings_invalid");
  assert.equal(await version(), v);
});

test("POST /v1/admin/hubs takes a HubIn: slug and location are required, the body is closed", async () => {
  const hub = {
    name: "Panvel hub",
    slug: "panvel",
    address: "Plot 4, Sector 10, New Panvel",
    location: { lat: 18.99, lng: 73.11 },
  };
  /** @param {unknown} body */
  const add = (body) =>
    call("POST", "/v1/admin/hubs", { body, headers: { "idempotency-key": crypto.randomUUID() } });
  const old = await invalidOnPurpose(() => add({ name: hub.name, address: hub.address }));
  assert.equal(old.status, 422);
  assert.deepEqual(
    old.body.errors.map((/** @type {{ loc: string[] }} */ e) => e.loc.at(-1)).sort(),
    ["location", "slug"],
  );
  const extra = await invalidOnPurpose(() => add({ ...hub, slug: "panvel-2", status: "active" }));
  assert.deepEqual(extra.body.errors[0].loc, ["body", "status"]);
  const outside = await invalidOnPurpose(() =>
    add({ ...hub, slug: "panvel-3", location: { lat: 51.5, lng: -0.1 } }),
  );
  assert.equal(outside.status, 422);
  const made = await add(hub);
  assert.equal(made.status, 201);
  assert.equal(made.body.name, "Panvel hub");
  assert.deepEqual(made.body.location, hub.location);
  assert.equal((await add(hub)).body.code, "hub_ops.slug_taken");
});
