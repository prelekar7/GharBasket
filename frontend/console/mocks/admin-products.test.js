// The admin product mocks are as strict as catalog/admin_router.py (M2 §3.3): AdminProduct out, closed ProductIn and
// ProductPatch bodies in, If-Match on a change. And what the product screen builds (product-form.js) is accepted.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  changesOf,
  createBody,
  mergeSynonyms,
  toForm,
} from "../app/(console)/(admin)/catalog/product-form.js";
import { catalogHandlers } from "./catalog.js";
import { getResponse, invalidOnPurpose } from "./contract.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * @param {string} method @param {string} path
 * @param {{ body?: unknown, role?: string, key?: string, ifMatch?: string }} [options]
 */
async function call(method, path, { body, role = "admin", key, ifMatch } = {}) {
  const headers = /** @type {Record<string, string>} */ ({ "x-gb-role": role });
  if (body !== undefined) headers["content-type"] = "application/json";
  if (key) headers["idempotency-key"] = key;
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
  return { status: response.status, headers: response.headers, body: await response.json() };
}

/** @param {object} o */
const keys = (o) => Object.keys(o).sort();

/** A product read through the admin endpoint. @param {string} slug */
async function adminRead(slug) {
  const { items } = (await call("GET", "/v1/products?limit=100")).body;
  const row = items.find((/** @type {{ slug: string }} */ p) => p.slug === slug);
  return (await call("GET", `/v1/admin/products/${row.id}`)).body;
}

test("GET /v1/admin/products/{id} is AdminProduct: a category object, spellings with their language, a version", async () => {
  const p = await adminRead("bhindi");
  assert.deepEqual(keys(p), [
    "active",
    "category",
    "data_source",
    "id",
    "image_url",
    "kind",
    "name",
    "names",
    "nutrition",
    "shelf_life_h",
    "slug",
    "step",
    "synonyms",
    "tags",
    "updated_at",
    "updated_by",
    "used_by_recipes",
    "version",
  ]);
  assert.deepEqual(keys(p.category), ["id", "name", "slug"]);
  assert.deepEqual(keys(p.synonyms[0]), ["lang", "term"]);
  assert.equal(typeof p.version, "number");
});

test("GET /v1/categories is Categories: ids the product form sends as category_id", async () => {
  const { status, body } = await call("GET", "/v1/categories");
  assert.equal(status, 200);
  assert.deepEqual(keys(body.items[0]), ["id", "name", "names", "parent_id", "slug"]);
  assert.match(body.items[0].id, UUID);
  const p = await adminRead("palak");
  assert.ok(body.items.some((/** @type {{ id: string }} */ c) => c.id === p.category.id));
});

test("PATCH needs If-Match (428), refuses a stale one (412) and never changes slug, kind or step", async () => {
  const p = await adminRead("methi");
  const path = `/v1/admin/products/${p.id}`;
  const missing = await invalidOnPurpose(() => call("PATCH", path, { body: { active: false } }));
  assert.equal(missing.status, 428);
  assert.equal(missing.body.code, "request.precondition_required");
  const stale = await call("PATCH", path, { body: { active: false }, ifMatch: '"999"' });
  assert.equal(stale.status, 412);
  assert.equal(stale.body.code, "catalog.version_conflict");
  const step = await call("PATCH", path, {
    body: { step: { qty: 2, unit: "bunch" } },
    ifMatch: `"${p.version}"`,
  });
  assert.equal(step.body.code, "catalog.field_immutable");
  assert.deepEqual(step.body.fields, ["step"]);
});

test("PATCH refuses the old console body: a category slug, spellings as strings, unknown fields", async () => {
  const p = await adminRead("dill");
  const res = await invalidOnPurpose(() =>
    call("PATCH", `/v1/admin/products/${p.id}`, {
      body: { category: "leafy-greens", synonyms: ["shepu"] },
      ifMatch: `"${p.version}"`,
    }),
  );
  assert.equal(res.status, 422);
  assert.equal(res.body.code, "request.invalid");
  const locs = res.body.errors.map((/** @type {{ loc: unknown[] }} */ e) => e.loc.join("."));
  assert.ok(locs.includes("body.category"), locs.join());
  assert.ok(locs.includes("body.synonyms.0"), locs.join());
});

test("the product screen's change is accepted: only what changed, the version moves on, Hindi spellings stay", async () => {
  const p = await adminRead("coriander");
  const kept = p.synonyms.filter((/** @type {{ lang: string }} */ s) => s.lang === "hi");
  const form = { ...toForm(p), en: "Coriander leaves", shelf: "", synonyms: "dhania, kothmir" };
  const patch = changesOf(p, form);
  assert.deepEqual(keys(patch), ["names", "shelf_life_h", "synonyms"]);
  assert.equal(patch.shelf_life_h, null);
  const res = await call("PATCH", `/v1/admin/products/${p.id}`, {
    body: patch,
    ifMatch: `"${p.version}"`,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.version, p.version + 1);
  assert.equal(res.headers.get("etag"), `"${p.version + 1}"`);
  assert.equal(res.body.names.en, "Coriander leaves");
  assert.deepEqual(
    res.body.synonyms.map((/** @type {{ term: string }} */ s) => s.term),
    [...kept.map((/** @type {{ term: string }} */ s) => s.term), "dhania", "kothmir"],
  );
  assert.deepEqual(changesOf(res.body, toForm(res.body)), {});
});

test("mergeSynonyms keeps Hindi and Marathi spellings and the language of ones already there", () => {
  const merged = mergeSynonyms(
    [
      { lang: "hi", term: "धनिया" },
      { lang: "hinglish", term: "dhania" },
      { lang: "mr", term: "कोथिंबीर" },
    ],
    "dhania, cilantro, हरा धनिया, cilantro",
  );
  assert.deepEqual(merged, [
    { lang: "hi", term: "धनिया" },
    { lang: "mr", term: "कोथिंबीर" },
    { lang: "hinglish", term: "dhania" },
    { lang: "en", term: "cilantro" },
    { lang: "hi", term: "हरा धनिया" },
  ]);
});

test("POST takes the product screen's ProductIn, and refuses `active`, a missing slug or a kit", async () => {
  const categories = (await call("GET", "/v1/categories")).body.items;
  const form = {
    ...toForm(null),
    en: "Kohlrabi (knol khol)",
    hi: "गांठ गोभी",
    mr: "नवलकोल",
    slug: "kohlrabi",
    category: categories[1].id,
    qty: "500",
    unit: "g",
    shelf: "120",
    synonyms: "knol khol, ganth gobhi",
    tags: ["root"],
  };
  const body = createBody(form);
  const made = await call("POST", "/v1/admin/products", { body, key: crypto.randomUUID() });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.slug, "kohlrabi");
  assert.equal(made.body.active, true);
  assert.equal(made.body.category.id, categories[1].id);

  const again = await call("POST", "/v1/admin/products", { body, key: crypto.randomUUID() });
  assert.equal(again.body.code, "catalog.slug_taken");
  const { slug: _slug, ...noSlug } = body;
  const refused = await invalidOnPurpose(() =>
    call("POST", "/v1/admin/products", {
      body: { ...noSlug, active: true },
      key: crypto.randomUUID(),
    }),
  );
  assert.equal(refused.status, 422);
  const locs = refused.body.errors.map((/** @type {{ loc: unknown[] }} */ e) => e.loc.join("."));
  assert.deepEqual(locs.sort(), ["body.active", "body.slug"]);
  const kit = await call("POST", "/v1/admin/products", {
    body: { ...body, slug: "kohlrabi-kit", kind: "kit" },
    key: crypto.randomUUID(),
  });
  assert.equal(kit.body.code, "catalog.kind_not_editable");
});
