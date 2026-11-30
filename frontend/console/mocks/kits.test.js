import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { catalogHandlers } from "./catalog.js";
import { getResponse } from "./contract.js";
import { kitsHandlers, lineQty } from "./kits.js";
import { recipeStore } from "./recipes.js";
import { mockUuid } from "./util.js";

let keys = 0;

/**
 * @param {string} method @param {string} path
 * @param {{ role?: string | null, body?: unknown }} [options]
 */
async function call(method, path, { role = "admin", body } = {}) {
  const headers = /** @type {Record<string, string>} */ ({});
  if (role) headers["x-gb-role"] = role;
  if (method === "POST") headers["idempotency-key"] = `kit-key-${++keys}`;
  return /** @type {Response} */ (
    await getResponse(
      [...kitsHandlers, ...catalogHandlers],
      new Request(`http://mock.gharbasket.local/v1/${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
  );
}

const recipeId = (/** @type {string} */ slug) =>
  /** @type {{ id: string }} */ (recipeStore().recipes.find((r) => r.slug === slug)).id;
const VEGETABLES = mockUuid("b0c0", 2);
const body = (/** @type {string} */ slug, servings = 3) => ({
  recipe_id: recipeId(slug),
  servings,
  category_id: VEGETABLES,
});

describe("kit mocks (M2 §3.6)", () => {
  test("a line is per serving × servings, rounded up to its grain", () => {
    assert.equal(lineQty(40, 3, "g"), 120);
    assert.equal(lineQty(12.5, 3, "g"), 38);
    assert.equal(lineQty(0.25, 3, "bunch"), 0.75);
    assert.equal(lineQty(0.1, 3, "bunch"), 0.5);
    assert.equal(lineQty(0.25, 4, "piece"), 1);
  });

  test("preview leaves out staples and optional ingredients", async () => {
    const answer = await call(
      "GET",
      `admin/kits/preview?recipe_id=${recipeId("bhindi-masala")}&servings=3`,
    );
    assert.equal(answer.status, 200);
    const out = await answer.json();
    assert.equal(out.slug, "bhindi-masala-kit-3");
    assert.equal(out.names.en, "Bhindi masala kit, serves 3");
    assert.deepEqual(
      out.lines.map((/** @type {{ slug: string, qty: number }} */ l) => [l.slug, l.qty]),
      [
        ["bhindi", 300],
        ["onion", 120],
        ["tomato", 150],
      ],
    );
    assert.deepEqual(out.tags, ["onion_garlic", "root"]);
  });

  test("create makes an inactive kit product; a second one is refused", async () => {
    const created = await call("POST", "admin/kits", { body: body("palak-paneer") });
    assert.equal(created.status, 201);
    const kit = await created.json();
    assert.equal(kit.active, false);
    assert.equal(kit.stale, false);
    assert.deepEqual(
      kit.lines.map((/** @type {{ slug: string, label: string }} */ l) => [l.slug, l.label]),
      [["palak", "0.75 bunch"]],
    );
    const read = await call("GET", `admin/kits/${kit.product_id}`, { role: "hub_manager" });
    assert.deepEqual(await read.json(), kit);
    const listed = await (await call("GET", "admin/products?kind=kit")).json();
    assert.ok(listed.items.some((/** @type {{ id: string }} */ p) => p.id === kit.product_id));

    const again = await call("POST", "admin/kits", { body: body("palak-paneer") });
    assert.equal(again.status, 409);
    const problem = await again.json();
    assert.equal(problem.code, "catalog.kit_exists");
    assert.equal(problem.product_id, kit.product_id);
  });

  test("a recipe that cannot make a kit, and roles", async () => {
    const codes = async (/** @type {Response} */ r) => [r.status, (await r.json()).code];
    assert.deepEqual(await codes(await call("POST", "admin/kits", { body: body("chapati") })), [
      422,
      "catalog.kit_empty",
    ]);
    assert.deepEqual(
      await codes(await call("POST", "admin/kits", { body: body("old-egg-curry") })),
      [422, "catalog.recipe_inactive"],
    );
    assert.deepEqual(
      await codes(
        await call("POST", "admin/kits", { body: body("masoor-dal", 2), role: "hub_manager" }),
      ),
      [403, "auth.forbidden"],
    );
    assert.deepEqual(await codes(await call("GET", `admin/kits/${mockUuid("b900", 999)}`)), [
      404,
      "catalog.kit_not_found",
    ]);
  });

  test("regenerate follows the recipe once it changed, and is a no-op otherwise", async () => {
    const kit = await (await call("POST", "admin/kits", { body: body("bhindi-masala", 2) })).json();
    const same = await (await call("POST", `admin/kits/${kit.product_id}/regenerate`)).json();
    assert.equal(same.version, kit.version);

    const recipe = /** @type {import("../lib/recipes.js").AdminRecipe} */ (
      recipeStore().recipes.find((r) => r.slug === "bhindi-masala")
    );
    const onion = /** @type {{ qty: number }} */ (
      recipe.ingredients.find((i) => i.slug === "onion")
    );
    const before = { qty: onion.qty, version: recipe.version };
    onion.qty = 50;
    recipe.version += 1;
    try {
      const stale = await (await call("GET", `admin/kits/${kit.product_id}`)).json();
      assert.equal(stale.stale, true);
      const fresh = await (await call("POST", `admin/kits/${kit.product_id}/regenerate`)).json();
      assert.equal(fresh.stale, false);
      assert.equal(fresh.version, kit.version + 1);
      assert.ok(
        fresh.lines.some(
          (/** @type {{ slug: string, qty: number }} */ l) => l.slug === "onion" && l.qty === 100,
        ),
      );
    } finally {
      onion.qty = before.qty;
      recipe.version = before.version;
    }
  });
});
