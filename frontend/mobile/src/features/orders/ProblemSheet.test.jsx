import { describe, expect, it } from "vitest";
import { issueKinds } from "./ProblemSheet.jsx";

// Which problems the sheet offers (M4 §3.2): the API takes item problems (which must name the
// items) only once the box is delivered, and "hasn't come" only while it is on the way.

const line = { product_id: "p1", qty: 2, shortage_qty: 0 };
/** @param {string} status @param {object[]} [lines] */
const order = (status, lines = [line]) =>
  /** @type {import("./queries.js").Order} */ (/** @type {unknown} */ ({ status, lines }));

describe("issueKinds", () => {
  it("offers the item problems and 'something else' once a box is delivered", () => {
    expect(issueKinds(order("delivered"))).toEqual([
      "missing",
      "damaged",
      "quality",
      "wrong_item",
      "other",
    ]);
  });

  it("offers 'hasn't come' while the order is on the way", () => {
    expect(issueKinds(order("at_society"))).toEqual(["late", "other"]);
  });

  it("offers no item problems for an order with no lines (a tiffin)", () => {
    expect(issueKinds(order("delivered", []))).toEqual(["other"]);
  });

  it("still offers 'something else' before the order has loaded", () => {
    expect(issueKinds(undefined)).toEqual(["late", "other"]);
  });
});
