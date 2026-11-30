"use server";

import { ApiProblem, apiDelete, apiPut } from "@/lib/api.js";
import { describeProblem } from "@/lib/catalog.js";
import { currentHub } from "@/lib/hub.js";
import { messagesOf } from "@/lib/problem-fields.js";

/**
 * @typedef {{ product_id: string, price_paise: number, mrp_paise: number | null }} PriceItem
 * @typedef {{ ok: false, message: string, details: string[], productIds: string[] }} Failure
 * `productIds` are the products a `catalog.price_above_mrp` or `catalog.product_unknown` problem names
 * (its `product_ids`), for the page to mark.
 */

const MESSAGES = {
  "auth.forbidden": "Only an admin or the hub manager can change prices.",
  "catalog.price_list_not_found": "This price list no longer exists. Go back to Prices.",
  "catalog.price_list_locked": "This list has started, so it can no longer be changed or deleted.",
  "catalog.version_conflict": "Someone changed this list. Reload the page and edit it again.",
  "catalog.price_above_mrp": "These products are priced above their MRP.",
  "catalog.product_unknown": "These products are not in the catalog or are switched off.",
};

/**
 * Replaces every item of a list (M2 §3.3: PUT /v1/hubs/{id}/price-lists/{list}, today's or a future list).
 * `If-Match` carries the version the page read; a stale one is 412 and the person reloads.
 * @param {string} id @param {number} version @param {PriceItem[]} items
 * @returns {Promise<{ ok: true, list: any } | Failure>} `list` is the PriceListDetail the API answers
 */
export async function savePriceList(id, version, items) {
  const hub = await currentHub();
  try {
    const list = await apiPut(
      `/v1/hubs/${hub.id}/price-lists/${encodeURIComponent(id)}`,
      { items },
      { headers: { "if-match": `"${version}"` } },
    );
    return { ok: true, list };
  } catch (error) {
    return failure(error);
  }
}

/**
 * Deletes a list that has not started (M2 §3.3: DELETE /v1/hubs/{id}/price-lists/{list}).
 * @param {string} id
 * @returns {Promise<{ ok: true } | Failure>}
 */
export async function deletePriceList(id) {
  const hub = await currentHub();
  try {
    await apiDelete(`/v1/hubs/${hub.id}/price-lists/${encodeURIComponent(id)}`);
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

/** @param {unknown} error @returns {Failure} */
function failure(error) {
  if (!(error instanceof ApiProblem)) throw error;
  const ids = error.extra.product_ids;
  return {
    ok: false,
    message: describeProblem(error, MESSAGES).message,
    details: messagesOf(error.errors),
    productIds: Array.isArray(ids) ? ids.map(String) : [],
  };
}
