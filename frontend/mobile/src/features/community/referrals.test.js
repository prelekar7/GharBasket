import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api.js";
import { inviteLink } from "./invite.js";
import { cleanReferralCode, joinSearch } from "./join.js";
import { claimErrorKey, isFinalClaimError } from "./referrals.js";

describe("the referral code in an invite", () => {
  it("is cleaned like the API matches it: trimmed, any case", () => {
    expect(cleanReferralCode(" k7q2xd ")).toBe("K7Q2XD");
    expect(cleanReferralCode("K7Q 2XD")).toBe("K7Q2XD");
    for (const bad of ["", "abc", "a".repeat(17), "K7Q2-XD", "<script>", 7, null])
      expect(cleanReferralCode(bad)).toBeNull();
  });

  it("rides along on /join?s=…&ref=… and is dropped when it cannot be a code", () => {
    expect(joinSearch({ s: "sunrise-towers-kharghar", ref: "k7q2xd" })).toEqual({
      s: "sunrise-towers-kharghar",
      ref: "K7Q2XD",
    });
    expect(joinSearch({ ref: "k7q2xd" })).toEqual({ ref: "K7Q2XD" });
    expect(joinSearch({ s: "sunrise-towers-kharghar", ref: "../x" })).toEqual({
      s: "sunrise-towers-kharghar",
    });
  });

  it("is added to the society link as ?ref=, and left out without one", () => {
    expect(inviteLink("sunrise-towers-kharghar", "K7Q2XD")).toMatch(
      /\/s\/sunrise-towers-kharghar\?ref=K7Q2XD$/,
    );
    expect(inviteLink("sunrise-towers-kharghar")).toMatch(/\/s\/sunrise-towers-kharghar$/);
  });
});

describe("a refused claim", () => {
  const refused = (/** @type {number} */ status, /** @type {string} */ code) =>
    new ApiError({ status, code });

  it("is explained by the API's code, with a generic line for anything else", () => {
    expect(claimErrorKey(refused(404, "community.referral_code_unknown"))).toBe(
      "referral.error.unknown",
    );
    expect(claimErrorKey(refused(422, "community.referral_self"))).toBe("referral.error.self");
    expect(claimErrorKey(refused(409, "community.already_referred"))).toBe(
      "referral.error.already",
    );
    expect(claimErrorKey(refused(409, "community.referral_window_closed"))).toBe(
      "referral.error.closed",
    );
    expect(claimErrorKey(refused(422, "community.household_required"))).toBe(
      "referral.error.household",
    );
    expect(claimErrorKey(refused(500, "http.500"))).toBe("referral.error.generic");
    expect(claimErrorKey(new TypeError("Failed to fetch"))).toBe("referral.error.generic");
  });

  it("drops the saved code only when it can never work", () => {
    expect(isFinalClaimError(refused(404, "community.referral_code_unknown"))).toBe(true);
    expect(isFinalClaimError(refused(409, "community.referral_window_closed"))).toBe(true);
    expect(isFinalClaimError(refused(422, "community.household_required"))).toBe(false);
    expect(isFinalClaimError(new TypeError("Failed to fetch"))).toBe(false);
  });
});
