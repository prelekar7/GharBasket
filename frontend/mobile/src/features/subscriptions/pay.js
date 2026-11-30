import { ApiError } from "@/lib/api.js";

/**
 * Whether the wallet pays the failed box as it is: "Pay from wallet" is offered only then, and
 * otherwise the person tops up first (M4 §3.4).
 * @param {number} balancePaise @param {{ total_paise: number }} order
 */
export const walletCovers = (balancePaise, order) => balancePaise >= order.total_paise;

/**
 * The `week.payErrors.*` key for a failed POST /v1/orders/{id}/pay (M4 §3.4). A fetch that failed
 * before any answer (no connection) moved no money. "gone" and "late" mean the box can no longer be
 * paid, so the caller re-reads the week.
 * @param {unknown} e
 * @param {boolean} [online] `navigator.onLine`
 * @returns {"offline" | "short" | "gone" | "late" | "generic"}
 */
export function payErrorKey(e, online = true) {
  if (!(e instanceof ApiError)) return !online || e instanceof TypeError ? "offline" : "generic";
  switch (e.code) {
    case "billing.insufficient_balance":
      return "short";
    case "orders.not_payable":
      return "gone";
    case "orders.payment_grace_over":
      return "late";
    default:
      return "generic";
  }
}
