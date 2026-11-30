// The price-list mocks (M2 §3.3) follow the real contract: PriceListSummary and PriceListDetail with an
// ETag, a replace that needs If-Match, and a delete only for a list that has not started.
import assert from "node:assert/strict";
import { test } from "node:test";
import { todayIso } from "../lib/catalog.js";
import { catalogHandlers } from "./catalog.js";
import { getResponse, invalidOnPurpose } from "./contract.js";
import { KHARGHAR_HUB_ID } from "./hubs.js";
import { pricesHandlers } from "./prices.js";

const handlers = [...catalogHandlers, ...pricesHandlers];
const BASE = `/v1/hubs/${KHARGHAR_HUB_ID}/price-lists`;

/**
 * @param {string} method @param {string} path
 * @param {{ body?: unknown, role?: string, key?: string, ifMatch?: string }} [options]
 */
async function call(method, path, { body, role = "hub_manager", key, ifMatch } = {}) {
  const headers = /** @type {Record<string, string>} */ ({ "x-gb-role": role });
  if (body !== undefined) headers["content-type"] = "application/json";
  if (key) headers["idempotency-key"] = key;
  if (ifMatch) headers["if-match"] = ifMatch;
  const response = await getResponse(
    handlers,
    new Request(`http://mock.gharbasket.local${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  assert.ok(response, `no handler for ${method} ${path}`);
  const text = await response.text();
  return {
    status: response.status,
    etag: response.headers.get("etag"),
    body: text ? JSON.parse(text) : null,
  };
}

/** @param {object} o */
const keys = (o) => Object.keys(o).sort();

/** Publishes a list that starts in the future and returns its id. @param {string} date */
async function publishFuture(date) {
  const products = (await call("GET", "/v1/products?limit=3")).body.items;
  const made = await call("POST", BASE, {
    key: crypto.randomUUID(),
    body: {
      valid_from: date,
      items: products.map((/** @type {{ id: string }} */ p) => ({
        product_id: p.id,
        price_paise: 1000,
        mrp_paise: 1500,
      })),
    },
  });
  assert.equal(made.status, 201);
  return /** @type {string} */ (made.body.id);
}

test("GET price-lists is PriceListSummary, newest first, for hub manager and admin only", async () => {
  const { status, body } = await call("GET", BASE);
  assert.equal(status, 200);
  assert.deepEqual(keys(body), ["items"]);
  for (const l of body.items)
    assert.deepEqual(keys(l), [
      "created_at",
      "editable",
      "hub_id",
      "id",
      "items_count",
      "published_by",
      "updated_at",
      "valid_from",
      "version",
    ]);
  const dates = body.items.map((/** @type {{ valid_from: string }} */ l) => l.valid_from);
  assert.deepEqual(dates, [...dates].sort().reverse());
  assert.equal((await call("GET", BASE, { role: "franchise_owner" })).status, 403);
});

test("one list is PriceListDetail with an ETag, and a missing one is 404", async () => {
  const id = await publishFuture("2098-01-05");
  const one = await call("GET", `${BASE}/${id}`);
  assert.equal(one.status, 200);
  assert.equal(one.etag, '"1"');
  assert.equal(one.body.editable, true);
  assert.equal(one.body.items.length, 3);
  assert.deepEqual(keys(one.body.items[0]), [
    "mrp_paise",
    "name",
    "price_paise",
    "product_id",
    "slug",
    "step",
  ]);
  const missing = await call("GET", `${BASE}/0199b100-0000-7000-8000-ffffffffffff`);
  assert.equal(missing.body.code, "catalog.price_list_not_found");
});

test("replacing a list needs If-Match, checks the version and the prices, and bumps the version", async () => {
  const id = await publishFuture("2098-01-06");
  const one = (await call("GET", `${BASE}/${id}`)).body;
  const items = one.items.map(
    (/** @type {{ product_id: string, price_paise: number, mrp_paise: number }} */ i) => ({
      product_id: i.product_id,
      price_paise: i.price_paise + 100,
      mrp_paise: i.mrp_paise,
    }),
  );
  assert.equal(
    (await invalidOnPurpose(() => call("PUT", `${BASE}/${id}`, { body: { items } }))).status,
    428,
  );
  assert.equal(
    (await call("PUT", `${BASE}/${id}`, { body: { items }, ifMatch: '"7"' })).body.code,
    "catalog.version_conflict",
  );
  const above = await call("PUT", `${BASE}/${id}`, {
    ifMatch: '"1"',
    body: { items: [{ ...items[0], price_paise: 9000 }] },
  });
  assert.equal(above.body.code, "catalog.price_above_mrp");
  assert.deepEqual(above.body.product_ids, [items[0].product_id]);
  const saved = await call("PUT", `${BASE}/${id}`, { body: { items }, ifMatch: '"1"' });
  assert.equal(saved.status, 200);
  assert.equal(saved.etag, '"2"');
  assert.equal(saved.body.version, 2);
  assert.equal(saved.body.items[0].price_paise, 1100);
  // the old version is stale now
  assert.equal(
    (await call("PUT", `${BASE}/${id}`, { body: { items }, ifMatch: '"1"' })).status,
    412,
  );
});

test("a list that has started is locked; a future one can be deleted", async () => {
  const all = (await call("GET", `${BASE}?from=2020-01-01`)).body.items;
  const past = all.find((/** @type {{ valid_from: string }} */ l) => l.valid_from < todayIso());
  assert.equal(past.editable, false);
  const items = [
    {
      product_id: (await call("GET", `${BASE}/${past.id}`)).body.items[0].product_id,
      price_paise: 100,
    },
  ];
  assert.equal(
    (await call("PUT", `${BASE}/${past.id}`, { body: { items }, ifMatch: `"${past.version}"` }))
      .body.code,
    "catalog.price_list_locked",
  );
  assert.equal((await call("DELETE", `${BASE}/${past.id}`)).body.code, "catalog.price_list_locked");

  const id = await publishFuture("2098-01-07");
  assert.equal((await call("DELETE", `${BASE}/${id}`)).status, 204);
  assert.equal((await call("GET", `${BASE}/${id}`)).status, 404);
  assert.equal((await call("DELETE", `${BASE}/${id}`)).status, 404);
});
