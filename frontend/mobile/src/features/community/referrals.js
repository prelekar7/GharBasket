import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, request } from "@/lib/api.js";

/**
 * Referrals (M9 §3.3): a code per customer, the neighbours who joined with it, and the Kindness
 * points both sides earn on the neighbour's first delivered box. Never a name, flat or phone.
 * @typedef {{ id: string, status: "joined" | "converted" | "void", joined_on: string,
 *   converted_on: string | null, points: number | null }} ReferralItem
 * @typedef {{ code: string, link: string | null, share_text: string,
 *   rewards: { referrer_points: number, referee_points: number, monthly_cap: number },
 *   summary: { joined: number, converted: number, points_earned: number },
 *   referred_by: { status: "joined" | "converted" | "void", points: number | null } | null,
 *   items: ReferralItem[] }} Referrals
 */

/** My code, link, rewards and the neighbours who joined (GET /v1/referrals; the text is in the app's language). */
export function useReferrals() {
  const { i18n } = useTranslation();
  return useQuery({
    queryKey: ["referrals", i18n.resolvedLanguage],
    queryFn: () => /** @type {Promise<Referrals>} */ (request("/v1/referrals")),
  });
}

/**
 * The neighbour claims a code (POST /v1/referrals). One key per code: it is kept after a lost
 * answer, so trying the same code again cannot claim twice, and dropped after any answer. A code
 * typed again differently is another request with its own key (the same key with a different body
 * is 422 `request.idempotency_mismatch`).
 */
export function useClaimReferral() {
  const client = useQueryClient();
  const keys = useRef(/** @type {Record<string, string>} */ ({}));
  return useMutation({
    mutationFn: (/** @type {string} */ code) => {
      keys.current[code] ??= crypto.randomUUID();
      return /** @type {Promise<{ id: string, status: "joined", referee_points: number, converts_on: "first_delivered_box" }>} */ (
        request("/v1/referrals", {
          method: "POST",
          body: { code },
          headers: { "idempotency-key": keys.current[code] },
        })
      );
    },
    onSettled: (_d, e, code) => {
      if (!e || (e instanceof ApiError && e.status < 500)) delete keys.current[code];
      client.invalidateQueries({ queryKey: ["referrals"] });
    },
  });
}

/** Refusals that the code or the person causes: asking again with the same code cannot help. */
const FINAL = new Set([
  "community.referral_code_unknown",
  "community.referral_self",
  "community.already_referred",
  "community.referral_window_closed",
]);

/** Whether this error means the code will never be accepted, so it can be dropped. @param {unknown} error */
export const isFinalClaimError = (error) => error instanceof ApiError && FINAL.has(error.code);

/**
 * The words for a refused claim: a locale key under `referral.error`, chosen by the API's `code`, never by its text.
 * @param {unknown} error
 */
export function claimErrorKey(error) {
  if (!(error instanceof ApiError)) return "referral.error.generic";
  switch (error.code) {
    case "community.referral_code_unknown":
      return "referral.error.unknown";
    case "community.referral_self":
      return "referral.error.self";
    case "community.already_referred":
      return "referral.error.already";
    case "community.referral_window_closed":
      return "referral.error.closed";
    case "community.household_required":
      return "referral.error.household";
    default:
      return "referral.error.generic";
  }
}
