"use server";

import { revalidatePath } from "next/cache";
import { deletionRefusal } from "@/lib/account-deletion.js";
import { safely } from "@/lib/admin/safe.js";
import { ApiProblem, apiDelete, apiPost } from "@/lib/api.js";

/**
 * Gives someone a staff role (`POST /v1/admin/user-roles`, body `{ phone_e164, role, scope_id? }`). It takes
 * effect at their next sign-in and is audit-logged (M1). The answer is the grant (201 RoleGrantOut: `role`,
 * `scope_type`, `scope_id`, `status`, `user_id`; it has no id of its own), or, for a number that has never signed in,
 * 202 PendingGrant with `status: "pending"`: the role waits (up to 30 days) and applies at their first sign-in.
 * @param {string} idempotencyKey one per Give role click
 * @param {{ phone: string, role: string, hubId: string | null }} input `phone` in E.164, `hubId` for the roles tied to a hub
 */
export async function grantRole(idempotencyKey, { phone, role, hubId }) {
  return safely(async () => {
    const granted = await apiPost(
      "/v1/admin/user-roles",
      { phone_e164: phone, role, ...(hubId ? { scope_id: hubId } : {}) },
      { idempotencyKey },
    );
    revalidatePath("/users");
    return /** @type {{ role: string, scope_type: string | null, scope_id: string | null, status: string }} */ (
      granted
    );
  });
}

/**
 * Takes a staff role away (`DELETE /v1/admin/user-roles/{id}`, a @proposal, not in the contract yet).
 * @param {string} roleId
 */
export async function removeRole(roleId) {
  return safely(async () => {
    await apiDelete(`/v1/admin/user-roles/${encodeURIComponent(roleId)}`);
    revalidatePath("/users");
    return { id: roleId };
  });
}

/**
 * Schedules a person's account deletion on their verified request (`POST /v1/admin/users/{id}/deletion`, M1 §3.5,
 * Idempotency-Key). The answer is the schedule (`purge_on`, `wallet_refund`); a refusal keeps the partner's open
 * work (`duties`) so the page can list it.
 * @param {string} idempotencyKey one per confirmed deletion
 * @param {string} userId
 * @param {{ reason: string, verified_by: string, note?: string }} body
 * @returns {Promise<{ ok: true, data: DeletionScheduled } | { ok: false, message: string, duties: string[] }>}
 */
export async function scheduleDeletion(idempotencyKey, userId, body) {
  try {
    const scheduled = await apiPost(
      `/v1/admin/users/${encodeURIComponent(userId)}/deletion`,
      body,
      { idempotencyKey },
    );
    revalidatePath("/users");
    return { ok: true, data: /** @type {DeletionScheduled} */ (scheduled) };
  } catch (error) {
    if (!(error instanceof ApiProblem)) throw error;
    return { ok: false, ...deletionRefusal(error.code, error.extra) };
  }
}

/**
 * @typedef {{ user_id: string, status: "scheduled", requested_at: string, purge_on: string,
 *   wallet_refund: { refund_id: string, amount_paise: number } | null }} DeletionScheduled
 */
