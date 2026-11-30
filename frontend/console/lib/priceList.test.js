import assert from "node:assert/strict";
import { test } from "node:test";
import { paiseToRupees, readEdits, rupeesToPaise } from "./priceList.js";

test("paise and rupees convert both ways without floats", () => {
  assert.equal(paiseToRupees(11000), "110");
  assert.equal(paiseToRupees(11050), "110.50");
  assert.equal(paiseToRupees(5), "0.05");
  for (const paise of [1, 99, 100, 12345]) assert.equal(rupeesToPaise(paiseToRupees(paise)), paise);
});

test("readEdits turns typed rupees into the PUT body, a blank MRP into null", () => {
  const { items, problems } = readEdits([
    { product_id: "a", price: "22.5", mrp: "" },
    { product_id: "b", price: "₹30", mrp: "35" },
  ]);
  assert.deepEqual(problems, {});
  assert.deepEqual(items, [
    { product_id: "a", price_paise: 2250, mrp_paise: null },
    { product_id: "b", price_paise: 3000, mrp_paise: 3500 },
  ]);
});

test("readEdits names the line and field to fix", () => {
  const { items, problems } = readEdits([
    { product_id: "a", price: "", mrp: "" },
    { product_id: "b", price: "40", mrp: "35" },
    { product_id: "c", price: "10", mrp: "x" },
    { product_id: "d", price: "10", mrp: "12" },
  ]);
  assert.deepEqual(Object.keys(problems), ["a", "b", "c"]);
  assert.ok(problems.a.price);
  assert.match(problems.b.price ?? "", /MRP/);
  assert.ok(problems.c.mrp);
  assert.deepEqual(
    items.map((i) => i.product_id),
    ["d"],
  );
});
