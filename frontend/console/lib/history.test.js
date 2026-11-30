import assert from "node:assert/strict";
import { test } from "node:test";
import { actionLabel, changeLines, fieldLabel, showValue } from "./history.js";

test("action codes read as one word", () => {
  assert.equal(actionLabel("catalog.product_created"), "Added");
  assert.equal(actionLabel("catalog.product_updated"), "Changed");
  assert.equal(actionLabel("catalog.price_list_deleted"), "Deleted");
  assert.equal(actionLabel("catalog.product_reviewed"), "product reviewed");
});

test("values from the audit log are short text", () => {
  assert.equal(showValue(null), "none");
  assert.equal(showValue([]), "none");
  assert.equal(showValue(true), "yes");
  assert.equal(showValue(["leafy", "root"]), "leafy, root");
  assert.equal(showValue({ qty: 250, unit: "g" }), "250 g");
  assert.equal(showValue({ en: "Okra", hi: "भिंडी" }), "en: Okra, hi: भिंडी");
  assert.equal(showValue(48), "48");
  assert.equal(fieldLabel("shelf_life_h"), "Shelf life (hours)");
  assert.equal(fieldLabel("some_new_field"), "some new field");
});

test("an update shows from and to; a creation only the new value", () => {
  const changed = { active: { from: true, to: false } };
  const base = { at: "2026-11-29T10:00:00Z", by: { id: "u", name: "Neha" } };
  assert.deepEqual(changeLines({ ...base, action: "catalog.product_updated", changed }), [
    { field: "Active", from: "yes", to: "no" },
  ]);
  assert.deepEqual(changeLines({ ...base, action: "catalog.product_created", changed }), [
    { field: "Active", from: null, to: "no" },
  ]);
});
