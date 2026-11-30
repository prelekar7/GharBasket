"use server";

import { ApiProblem, apiGet, apiPost } from "@/lib/api.js";
import { describeKitProblem } from "@/lib/kits.js";

/**
 * @typedef {import("@/lib/kits.js").AdminKit} AdminKit
 * @typedef {import("@/lib/kits.js").KitPreview} KitPreview
 * @typedef {{ ok: false, message: string, productId: string | null }} Refused
 */

/** @param {unknown} error @returns {Refused} */
function refused(error) {
  if (!(error instanceof ApiProblem)) throw error;
  return { ok: false, ...describeKitProblem(/** @type {any} */ (error)) };
}

/**
 * What a recipe and servings would make (M2 §3.6: GET /v1/admin/kits/preview); nothing is saved.
 * @param {string} recipeId @param {number} servings
 * @returns {Promise<{ ok: true, preview: KitPreview } | Refused>}
 */
export async function previewKit(recipeId, servings) {
  try {
    const preview = await apiGet("/v1/admin/kits/preview", {
      searchParams: { recipe_id: recipeId, servings },
    });
    return { ok: true, preview };
  } catch (error) {
    return refused(error);
  }
}

/**
 * Makes the kit (POST /v1/admin/kits). The form makes the Idempotency-Key once per press of Create, so a
 * retry of the same create is safe.
 * @param {import("@/lib/kits.js").KitInput} input @param {string} idempotencyKey
 * @returns {Promise<{ ok: true, kit: AdminKit } | Refused>}
 */
export async function createKit(input, idempotencyKey) {
  try {
    return { ok: true, kit: await apiPost("/v1/admin/kits", input, { idempotencyKey }) };
  } catch (error) {
    return refused(error);
  }
}

/**
 * Remakes a kit's lines from its recipe as it is now (POST …/regenerate); unchanged if nothing moved.
 * @param {string} productId
 * @returns {Promise<{ ok: true, kit: AdminKit } | Refused>}
 */
export async function regenerateKit(productId) {
  try {
    const kit = await apiPost(`/v1/admin/kits/${encodeURIComponent(productId)}/regenerate`, {});
    return { ok: true, kit };
  } catch (error) {
    return refused(error);
  }
}
