import { describe, expect, it } from "vitest";
import { pointsDetail, pointsLabel } from "./points.js";

/** A `t` that shows the key and its values, so the test sees which words were chosen. */
const t = /** @type {any} */ (
  (/** @type {string} */ key, /** @type {Record<string, unknown>} */ v = {}) =>
    `${key}${Object.keys(v).length ? ` ${JSON.stringify(v)}` : ""}`
);
const entry = (/** @type {any} */ over = {}) => ({
  id: "e1",
  kind: "points_earned",
  points: 120,
  ref: null,
  expires_on: null,
  at: "2026-10-13T20:00:00Z",
  ...over,
});

describe("Kindness history rows (M5 §3.6)", () => {
  it("says where the points came from", () => {
    expect(pointsLabel(t, entry({ ref: { type: "donation", id: "d1" } }))).toBe(
      "kindness.entries.fromDonation",
    );
    expect(pointsLabel(t, entry())).toBe("kindness.entries.earned");
    expect(pointsLabel(t, entry({ kind: "points_expired", points: -40 }))).toBe(
      "kindness.entries.expired",
    );
    expect(pointsLabel(t, entry({ kind: "points_donated", points: -500 }))).toBe(
      "kindness.entries.donated",
    );
  });

  it("gives a kind it doesn't know a generic label", () => {
    expect(pointsLabel(t, entry({ kind: "points_bonus" }))).toBe("kindness.entries.generic");
  });

  it("shows the India-time day, and for earned points when they run out", () => {
    // 20:00 UTC on the 13th is already the 14th in India.
    expect(pointsDetail(t, entry(), "en-IN")).toMatch(/14/);
    const earned = pointsDetail(t, entry({ expires_on: "2027-10-13" }), "en-IN");
    expect(earned).toContain("kindness.entries.detailExpires");
    expect(
      pointsDetail(t, entry({ kind: "points_expired", expires_on: "2027-10-13" }), "en-IN"),
    ).not.toContain("detailExpires");
  });
});
