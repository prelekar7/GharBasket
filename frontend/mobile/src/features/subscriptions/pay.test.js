import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api.js";
import { payErrorKey, walletCovers } from "./pay.js";

describe("paying a failed box from the wallet (M4 §3.4)", () => {
  it("offers the wallet only when it covers the whole box", () => {
    expect(walletCovers(68_999, { total_paise: 69_000 })).toBe(false);
    expect(walletCovers(69_000, { total_paise: 69_000 })).toBe(true);
    expect(walletCovers(120_000, { total_paise: 69_000 })).toBe(true);
  });

  it("words each refusal by its code, and a lost connection as offline", () => {
    const problem = (/** @type {string} */ code, /** @type {number} */ status) =>
      new ApiError({ status, code });
    expect(payErrorKey(problem("billing.insufficient_balance", 409))).toBe("short");
    expect(payErrorKey(problem("orders.not_payable", 409))).toBe("gone");
    expect(payErrorKey(problem("orders.payment_grace_over", 409))).toBe("late");
    expect(payErrorKey(problem("orders.not_found", 404))).toBe("generic");
    expect(payErrorKey(new TypeError("Failed to fetch"))).toBe("offline");
    expect(payErrorKey(new Error("boom"), false)).toBe("offline");
    expect(payErrorKey(new Error("boom"), true)).toBe("generic");
  });
});
