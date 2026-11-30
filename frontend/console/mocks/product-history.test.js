// The product history mock (M2 §3.3 GET /v1/admin/products/{id}/history) reads like the audit log: the
// creation first, then every PATCH with the fields that changed, newest first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogHandlers } from "./catalog.js";
import { getResponse } from "./contract.js";

/**
 * @param {string} method @param {string} path
 * @param {{ body?: unknown, role?: string, ifMatch?: string }} [options]
 */
async function call(method, path, { body, role = "admin", ifMatch } = {}) {
  const headers = /** @type {Record<string, string>} */ ({ "x-gb-role": role });
  if (body !== undefined) headers["content-type"] = "application/json";
  if (ifMatch) headers["if-match"] = ifMatch;
  const response = await getResponse(
    catalogHandlers,
    new Request(`http://mock.gharbasket.local${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  assert.ok(response, `no handler for ${method} ${path}`);
  return { status: response.status, body: await response.json() };
}

/** @param {object} o */
const keys = (o) => Object.keys(o).sort();

test("product history: the creation first, then every PATCH with what changed, newest first", async () => {
  const [p] = (await call("GET", "/v1/products?limit=1")).body.items;
  const path = `/v1/admin/products/${p.id}`;
  const first = await call("GET", `${path}/history`);
  assert.equal(first.status, 200);
  assert.deepEqual(keys(first.body.items[0]), ["action", "at", "by", "changed"]);
  assert.equal(first.body.items.at(-1).action, "catalog.product_created");

  const { version } = (await call("GET", path)).body;
  const patched = await call("PATCH", path, { ifMatch: `"${version}"`, body: { active: false } });
  assert.equal(patched.status, 200);
  const after = await call("GET", `${path}/history`);
  assert.equal(after.body.items.length, first.body.items.length + 1);
  assert.equal(after.body.items[0].action, "catalog.product_updated");
  assert.deepEqual(after.body.items[0].changed, { active: { from: true, to: false } });
});

test("product history is for admin and hub manager, and a missing product is 404", async () => {
  const [p] = (await call("GET", "/v1/products?limit=1")).body.items;
  assert.equal(
    (await call("GET", `/v1/admin/products/${p.id}/history`, { role: "hub_manager" })).status,
    200,
  );
  assert.equal(
    (await call("GET", `/v1/admin/products/${p.id}/history`, { role: "franchise_owner" })).status,
    403,
  );
  const missing = await call(
    "GET",
    "/v1/admin/products/0199b000-0000-7000-8000-ffffffffffff/history",
  );
  assert.equal(missing.body.code, "catalog.product_not_found");
});
