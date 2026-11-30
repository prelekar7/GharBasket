"use server";

import { ApiProblem, apiGet, apiPatch, apiPost } from "@/lib/api.js";
import { describeProblem } from "@/lib/catalog.js";

/**
 * @typedef {{ ok: true, product: import("@/lib/catalog.js").ProductRecord } | { ok: false, message: string, fields: Record<string, string> }} SaveResult
 */

const MESSAGES = {
  "auth.forbidden": "Only an admin can change the catalog.",
  "catalog.product_not_found": "This product no longer exists. Go back to the catalog.",
  "catalog.version_conflict": "Someone else changed this product. Reload and try again.",
  "catalog.slug_taken": "Another product already has this slug. Pick another one.",
  "catalog.category_unknown": "That category no longer exists. Reload and pick another one.",
  "catalog.tag_unknown": "One of the tags is not one the planner knows. Remove it and try again.",
  "catalog.names_incomplete": "A name is needed in English, Hindi and Marathi.",
  "catalog.kind_not_editable": "The console adds vegetables, fruits, staples and salads only.",
  "catalog.product_in_use":
    "Recipes still use this product, so it cannot be switched off. Change those recipes first.",
  "catalog.kit_not_sellable": "Kits cannot be switched on until hubs can assemble them.",
  "request.idempotency_mismatch": "This save was already sent with other values. Press Save again.",
};

/** @param {unknown} error @returns {SaveResult} */
function failed(error) {
  if (!(error instanceof ApiProblem)) throw error;
  const { message, fields } = describeProblem(error, MESSAGES);
  if (error.code === "catalog.slug_taken") fields.slug = "Taken by another product";
  if (error.code === "catalog.category_unknown") fields.category_id = "Pick another category";
  const missing = error.extra.missing;
  if (Array.isArray(missing)) for (const lang of missing) fields[String(lang)] = "Add this name";
  return { ok: false, message, fields };
}

/**
 * Adds a product (M2 §3.3: POST /v1/admin/products, a ProductIn). The Idempotency-Key is made once per user intent
 * by the form, so a retry of the same save is safe.
 * @param {ReturnType<typeof import("./product-form.js").createBody>} body
 * @param {string} idempotencyKey
 * @returns {Promise<SaveResult>}
 */
export async function createProduct(body, idempotencyKey) {
  try {
    return { ok: true, product: await apiPost("/v1/admin/products", body, { idempotencyKey }) };
  } catch (error) {
    return failed(error);
  }
}

/**
 * Changes a product (M2 §3.3: PATCH /v1/admin/products/{id}, a ProductPatch of the changed fields only). `If-Match`
 * carries the version the screen read; a stale one is 412 `catalog.version_conflict` and the person reloads.
 * @param {string} id @param {number} version @param {Record<string, unknown>} patch
 * @returns {Promise<SaveResult>}
 */
export async function editProduct(id, version, patch) {
  try {
    const product = await apiPatch(`/v1/admin/products/${encodeURIComponent(id)}`, patch, {
      headers: { "if-match": `"${version}"` },
    });
    return { ok: true, product };
  } catch (error) {
    return failed(error);
  }
}

/**
 * Who changed a product and what, newest first (M2 §3.3: GET /v1/admin/products/{id}/history, read from
 * the audit log, at most 100 entries). The History drawer asks for it when it opens.
 * @param {string} id
 * @returns {Promise<{ ok: true, items: import("@/lib/history.js").HistoryEntry[] } | { ok: false, message: string }>}
 */
export async function loadProductHistory(id) {
  try {
    const { items } = await apiGet(`/v1/admin/products/${encodeURIComponent(id)}/history`);
    return { ok: true, items };
  } catch (error) {
    if (!(error instanceof ApiProblem)) throw error;
    return {
      ok: false,
      message: describeProblem(error, {
        "auth.forbidden": "Only an admin or a hub manager can read the history.",
        "catalog.product_not_found": "This product no longer exists.",
      }).message,
    };
  }
}
