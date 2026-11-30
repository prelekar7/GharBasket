// Reads the product screen needs besides the product itself (M2 §3.1). Server only: they call the API.
import { ApiProblem, apiGet } from "./api.js";

/**
 * Every category, A to Z, for the product form's picker (GET /v1/categories, contract Categories).
 * @returns {Promise<{ id: string, slug: string, name: string }[]>}
 */
export async function categoryOptions() {
  const { items } = /** @type {{ items: { id: string, slug: string, name: string }[] }} */ (
    await apiGet("/v1/categories")
  );
  return items
    .map(({ id, slug, name }) => ({ id, slug, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The product's price at a hub, from the public read (GET /v1/products/{id}?hub_id=); null when it has none, or
 * when the product is switched off (the public read only knows active products).
 * @param {string} productId @param {string} hubId
 * @returns {Promise<import("./catalog.js").HubPrice | null>}
 */
export async function hubPrice(productId, hubId) {
  try {
    const product = await apiGet(`/v1/products/${encodeURIComponent(productId)}`, {
      searchParams: { hub_id: hubId },
    });
    return product.price ?? null;
  } catch (error) {
    if (error instanceof ApiProblem && error.status === 404) return null;
    throw error;
  }
}
