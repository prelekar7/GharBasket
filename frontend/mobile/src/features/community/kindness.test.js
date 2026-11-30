import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api.js";
import { canCancelDonation, cancelDonationErrorKey } from "./kindness.js";

describe("cancelling a donation pickup (M9 §3.4)", () => {
  it("is allowed only while the pickup is scheduled", () => {
    for (const status of /** @type {const} */ ([
      "picked_up",
      "verified",
      "rejected",
      "handed_over",
      "cancelled",
    ]))
      expect(canCancelDonation({ status })).toBe(false);
    expect(canCancelDonation({ status: "scheduled" })).toBe(true);
  });

  it("words the refusal by its code, and a lost connection as offline", () => {
    const problem = (/** @type {string} */ code, /** @type {number} */ status) =>
      new ApiError({ status, code });
    expect(cancelDonationErrorKey(problem("community.donation_not_cancellable", 409))).toBe(
      "too_late",
    );
    expect(cancelDonationErrorKey(problem("community.donation_not_found", 404))).toBe("generic");
    expect(cancelDonationErrorKey(new TypeError("Failed to fetch"))).toBe("offline");
    expect(cancelDonationErrorKey(new Error("x"), false)).toBe("offline");
    expect(cancelDonationErrorKey(new Error("x"))).toBe("generic");
  });
});
