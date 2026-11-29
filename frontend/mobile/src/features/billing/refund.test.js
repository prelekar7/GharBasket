import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api.js";
import { refundAmountProblem, refundErrorKey, refundInFlight } from "./refund.js";

describe("refund my balance (M5 §3.3)", () => {
  it("takes at least ₹1 and at most what can go back", () => {
    expect(refundAmountProblem(99, 10_000)).toBe("too_small");
    expect(refundAmountProblem(100, 10_000)).toBeNull();
    expect(refundAmountProblem(10_000, 10_000)).toBeNull();
    expect(refundAmountProblem(10_100, 10_000)).toBe("exceeds");
  });

  it("finds the refund still on its way, newest first", () => {
    const r = (/** @type {string} */ id, /** @type {any} */ status) =>
      /** @type {any} */ ({ id, status });
    expect(refundInFlight(undefined)).toBeNull();
    expect(refundInFlight([r("a", "processed"), r("b", "failed")])).toBeNull();
    expect(refundInFlight([r("a", "pending"), r("b", "processed")])?.id).toBe("a");
    expect(refundInFlight([r("a", "partly_failed"), r("b", "processing")])?.id).toBe("b");
  });

  it("words each refusal by its code, and a lost connection as offline", () => {
    const problem = (/** @type {string} */ code, /** @type {number} */ status) =>
      new ApiError({ status, code });
    expect(refundErrorKey(problem("billing.refund_in_progress", 409))).toBe("in_progress");
    expect(refundErrorKey(problem("billing.too_many_refunds", 429))).toBe("too_many");
    expect(refundErrorKey(problem("billing.refund_too_small", 422))).toBe("too_small");
    expect(refundErrorKey(problem("billing.refund_exceeds_refundable", 422))).toBe("exceeds");
    expect(refundErrorKey(problem("request.invalid", 422))).toBe("generic");
    expect(refundErrorKey(new TypeError("Failed to fetch"))).toBe("offline");
    expect(refundErrorKey(new Error("boom"), false)).toBe("offline");
    expect(refundErrorKey(new Error("boom"))).toBe("generic");
  });
});
