import assert from "node:assert/strict";
import { test } from "node:test";
import { ngoPatch, rateBody } from "./edit.js";

const LABEL = { en: "Clothes", hi: "कपड़े", mr: "कपडे" };

test("a rate's points and cap are read as text and kept as numbers, with the name in all three languages", () => {
  const ok = rateBody({ points: "45", max_qty: "12.5", label: LABEL }, "kg");
  assert.deepEqual(ok.body, { points: 45, max_qty: 12.5, label: LABEL });
  assert.equal(rateBody({ points: "10", max_qty: "3", label: LABEL }, "each").body?.max_qty, 3);
});

test("a rate refuses points outside 1 to 1000, a cap off the half-kilo or piece step and a missing name", () => {
  const bad = rateBody({ points: "0", max_qty: "2.3", label: { ...LABEL, hi: " " } }, "kg");
  assert.equal(bad.body, null);
  assert.deepEqual(Object.keys(bad.errors).sort(), ["label_hi", "max_qty", "points"]);
  assert.match(
    rateBody({ points: "5", max_qty: "2.5", label: LABEL }, "each").errors.max_qty,
    /whole/,
  );
  assert.ok(rateBody({ points: "1001", max_qty: "5", label: LABEL }, "kg").errors.points);
  assert.ok(rateBody({ points: "5", max_qty: "", label: LABEL }, "kg").errors.max_qty);
});

const NGO = {
  name: "Annapurna",
  kind: "food_bank",
  registration_ref: "DARPAN MH/1",
  note: null,
  status: "active",
  verified: false,
  accepts: ["items", "food"],
};
const NGO_FORM = {
  name: "Annapurna",
  kind: "food_bank",
  registration_ref: "DARPAN MH/1",
  note: "",
  status: "active",
  verified: false,
  accepts: ["food", "items"],
};

test("an NGO sends only what changed, and nothing at all when nothing did", () => {
  assert.deepEqual(ngoPatch(NGO, NGO_FORM).patch, {});
  assert.deepEqual(
    ngoPatch(NGO, { ...NGO_FORM, verified: true, status: "paused", note: " Checked on site " })
      .patch,
    { verified: true, status: "paused", note: "Checked on site" },
  );
  assert.deepEqual(ngoPatch(NGO, { ...NGO_FORM, registration_ref: "  " }).patch, {
    registration_ref: null,
  });
  assert.deepEqual(ngoPatch(NGO, { ...NGO_FORM, accepts: ["meals"] }).patch, {
    accepts: ["meals"],
  });
});

test("an NGO needs a name and at least one thing it takes", () => {
  const res = ngoPatch(NGO, { ...NGO_FORM, name: " ", accepts: [] });
  assert.equal(res.patch, null);
  assert.deepEqual(Object.keys(res.errors).sort(), ["accepts", "name"]);
});
