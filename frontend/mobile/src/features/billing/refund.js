import { ApiError } from "@/lib/api.js";

/** The smallest refund to source the API takes: ₹1 (M5 §3.3, `billing.refund_too_small`). */
export const MIN_REFUND_PAISE = 100;

/** A refund to source that is not final yet: its money is on its way to the bank. */
const IN_FLIGHT = new Set(["pending", "processing"]);

/**
 * The refund still on its way, if any (the API allows one at a time, `billing.refund_in_progress`).
 * @param {import("./queries.js").Refund[] | undefined} refunds newest first
 */
export const refundInFlight = (refunds) => refunds?.find((r) => IN_FLIGHT.has(r.status)) ?? null;

/**
 * Why an amount cannot be sent back, or null when it can.
 * @param {number} amountPaise
 * @param {number} refundablePaise `refundable_paise` from GET /v1/wallet
 * @returns {"too_small" | "exceeds" | null}
 */
export function refundAmountProblem(amountPaise, refundablePaise) {
  if (amountPaise < MIN_REFUND_PAISE) return "too_small";
  if (amountPaise > refundablePaise) return "exceeds";
  return null;
}

/**
 * The `wallet.refund.errors.*` key for a failed POST /v1/wallet/refund-to-source. A fetch that
 * failed before any answer (no connection) moved no money.
 * @param {unknown} e
 * @param {boolean} [online] `navigator.onLine`
 * @returns {"offline" | "in_progress" | "too_many" | "too_small" | "exceeds" | "generic"}
 */
export function refundErrorKey(e, online = true) {
  if (!(e instanceof ApiError)) return !online || e instanceof TypeError ? "offline" : "generic";
  switch (e.code) {
    case "billing.refund_in_progress":
      return "in_progress";
    case "billing.too_many_refunds":
      return "too_many";
    case "billing.refund_too_small":
      return "too_small";
    case "billing.refund_exceeds_refundable":
      return "exceeds";
    default:
      return "generic";
  }
}
