import assert from "node:assert/strict";
import { test } from "node:test";
import { canWriteKits, checkKit, describeKitProblem, lineText, SERVINGS } from "./kits.js";

test("a kit serves 1 to 12 people", () => {
  assert.equal(SERVINGS.length, 12);
  assert.deepEqual(SERVINGS[0], { value: "1", label: "1 person" });
  assert.deepEqual(SERVINGS[3], { value: "4", label: "4 people" });
});

test("only an admin makes kits", () => {
  assert.equal(canWriteKits("admin"), true);
  for (const role of ["hub_manager", "catalog_editor", undefined])
    assert.equal(canWriteKits(role), false);
});

test("the form needs a recipe, 1 to 12 people and a category", () => {
  assert.deepEqual(checkKit({ recipe_id: "r", servings: "4", category_id: "c" }), {});
  assert.deepEqual(Object.keys(checkKit({ recipe_id: "", servings: "13", category_id: "" })), [
    "recipe_id",
    "servings",
    "category_id",
  ]);
});

test("refusals read as plain language; a duplicate points at the kit that exists", () => {
  const empty = describeKitProblem({ code: "catalog.kit_empty" });
  assert.match(empty.message, /no vegetable, fruit or salad/);
  assert.equal(empty.productId, null);
  const twin = describeKitProblem({ code: "catalog.kit_exists", product_id: "k1" });
  assert.equal(twin.productId, "k1");
  assert.match(describeKitProblem({ code: "something.new" }).message, /did not go through/);
  assert.match(describeKitProblem(null).message, /did not go through/);
});

test("a line reads as name and amount", () => {
  assert.equal(
    lineText({ product_id: "p", slug: "onion", name: "Onion", qty: 90, unit: "g", label: "90 g" }),
    "Onion · 90 g",
  );
});
