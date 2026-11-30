"use server";

import { safely } from "@/lib/admin/safe.js";
import { apiGet, apiPost } from "@/lib/api.js";
import { apiAll } from "@/lib/api-pages.js";

/**
 * One appointment of a society's captain (M9 §3.2, `Captain`). Staff only: never a flat or a phone.
 * @typedef {object} Captain
 * @property {string} id
 * @property {string} partner_id
 * @property {string | null} display_name
 * @property {"active" | "ended"} status
 * @property {string} since  ISO
 * @property {string | null} until  ISO
 * @property {"auto" | "hub"} appointed_by
 * @property {"stepped_down" | "replaced" | "hub_decision" | "suspended" | null} end_reason
 *
 * @typedef {object} Candidate  a verified captain of the society's hub who could be appointed
 * @property {string} partner_id
 * @property {string} name
 * @property {boolean} applied  she applied for this society, so she most likely lives there
 */

/**
 * The society's captain appointments (`GET /v1/societies/{id}/captains`, newest first, the whole history) and the
 * active captain partners of its hub to choose from (`GET /v1/hubs/{id}/partners?kind=captain&status=active`). Those
 * who applied for this society come first. A society with no hub yet has nobody to choose from.
 * @param {string} societyId
 * @param {string | null} hubId
 */
export async function loadCaptains(societyId, hubId) {
  return safely(async () => {
    const [captains, partners] = await Promise.all([
      apiGet(`/v1/societies/${encodeURIComponent(societyId)}/captains`),
      hubId
        ? apiAll(`/v1/hubs/${encodeURIComponent(hubId)}/partners`, {
            kind: "captain",
            status: "active",
          })
        : { items: [] },
    ]);
    /** @type {Candidate[]} */
    const candidates = partners.items
      .map((/** @type {Record<string, any>} */ p) => ({
        partner_id: p.id,
        name: p.name ?? p.display_name,
        applied: p.requested_society?.id === societyId,
      }))
      .toSorted(
        (/** @type {Candidate} */ a, /** @type {Candidate} */ b) =>
          Number(b.applied) - Number(a.applied) || a.name.localeCompare(b.name),
      );
    return { captains: /** @type {Captain[]} */ (captains.items), candidates };
  });
}

/**
 * Appoints a verified captain to the society (`POST /v1/societies/{id}/captains`, hub manager or admin). With
 * `replace` the current captain ends ("replaced") and the new one starts in one step. One Idempotency-Key per click.
 * @param {string} idempotencyKey
 * @param {string} societyId
 * @param {string} partnerId
 * @param {boolean} replace
 */
export async function appointCaptain(idempotencyKey, societyId, partnerId, replace) {
  return safely(async () => {
    /** @type {Captain} */
    const captain = await apiPost(
      `/v1/societies/${encodeURIComponent(societyId)}/captains`,
      { partner_id: partnerId, replace },
      { idempotencyKey },
    );
    return captain;
  });
}

/**
 * Ends a captain's appointment now (`POST /v1/captains/{id}/end`): she stepped down, or the hub decided. The note
 * (up to 300 letters) stays with the appointment.
 * @param {string} idempotencyKey
 * @param {string} captainId
 * @param {"stepped_down" | "hub_decision"} reason
 * @param {string} note
 */
export async function endCaptain(idempotencyKey, captainId, reason, note) {
  return safely(async () => {
    /** @type {Captain} */
    const captain = await apiPost(
      `/v1/captains/${encodeURIComponent(captainId)}/end`,
      { reason, ...(note ? { note } : {}) },
      { idempotencyKey },
    );
    return captain;
  });
}
