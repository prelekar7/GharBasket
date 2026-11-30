"use server";

import { ApiProblem, apiGet, apiPatch, apiPost } from "@/lib/api.js";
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

/**
 * Puts a kit on or takes it off the catalog. A kit is a product, so this is the product PATCH
 * (PATCH /v1/admin/products/{id} with `{ active }`); `If-Match` carries the version the page read, so a kit
 * someone else changed is refused (412). Then reads the kit again for its new version. A kit is bought
 * once it is active and priced on a hub's price list (M2 §3.6).
 * @param {string} productId @param {boolean} active @param {number} version
 * @returns {Promise<{ ok: true, kit: AdminKit } | Refused>}
 */
export async function setKitActive(productId, active, version) {
  const id = encodeURIComponent(productId);
  try {
    await apiPatch(
      `/v1/admin/products/${id}`,
      { active },
      { headers: { "if-match": `"${version}"` } },
    );
    return { ok: true, kit: await apiGet(`/v1/admin/kits/${id}`) };
  } catch (error) {
    return refused(error);
  }
}
