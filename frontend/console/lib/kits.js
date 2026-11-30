// Kits from recipes (M2 §3.6): shapes and helpers shared by the kit pages, their actions and mocks.

/**
 * @typedef {{ en: string, hi: string, mr: string }} Names
 * @typedef {{ product_id: string, slug: string, name: string, qty: number, unit: string, label: string }} KitLine
 * @typedef {{ id: string, slug: string, name: string, active: boolean, version: number }} KitRecipe
 * @typedef {{ slug: string, names: Names, tags: string[], lines: KitLine[] }} KitPreview
 * @typedef {{ product_id: string, slug: string, name: string, names: Names, category_id: string,
 *   active: boolean, shelf_life_h: number | null, tags: string[], version: number, recipe: KitRecipe,
 *   servings: number, recipe_version: number, stale: boolean, lines: KitLine[], generated_at: string,
 *   generated_by: { id: string, name: string | null } | null }} AdminKit
 * @typedef {{ recipe_id: string, servings: number, category_id: string }} KitInput
 */

/** A kit serves 1 to 12 (M2 §3.6). */
export const SERVINGS = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1),
  label: i === 0 ? "1 person" : `${i + 1} people`,
}));

/** Only an admin makes or regenerates kits; hub managers and catalog editors read them. */
export const canWriteKits = (/** @type {string | undefined} */ role) => role === "admin";

const MESSAGES = {
  "auth.forbidden": "Only an admin can make kits.",
  "catalog.recipe_not_found": "That recipe no longer exists. Pick another.",
  "catalog.recipe_inactive": "That recipe is switched off. Switch it on first, or pick another.",
  "catalog.kit_empty":
    "This recipe has no vegetable, fruit or salad to cut, so it cannot make a kit.",
  "catalog.kit_ingredient_inactive":
    "Some of the recipe's vegetables are switched off. Switch them on in the catalog first.",
  "catalog.kit_exists": "A kit for this recipe and number of people exists already.",
  "catalog.slug_taken": "Another product already has this kit's name. Change the recipe's slug.",
  "catalog.category_unknown": "That category no longer exists. Pick another.",
  "catalog.kit_not_found": "This kit no longer exists. Go back to the kits.",
  "catalog.product_not_found": "This kit no longer exists. Go back to the kits.",
  "catalog.version_conflict": "Someone else changed this kit. Reload the page and try again.",
  "request.idempotency_mismatch":
    "This save was already sent with other values. Press Create again.",
};

/**
 * A plain-language message for a refused kit call, never the raw code; `productId` is the kit that
 * already exists for a `catalog.kit_exists`.
 * @param {{ code?: string, product_id?: string } | null | undefined} error
 * @returns {{ message: string, productId: string | null }}
 */
export function describeKitProblem(error) {
  const code = error?.code ?? "";
  return {
    message:
      /** @type {Record<string, string>} */ (MESSAGES)[code] ??
      "That did not go through. Check your connection and try again.",
    productId: code === "catalog.kit_exists" ? (error?.product_id ?? null) : null,
  };
}

/**
 * What the form is missing before it can preview or create.
 * @param {{ recipe_id: string, servings: string, category_id: string }} form
 * @returns {Record<string, string>}
 */
export function checkKit(form) {
  /** @type {Record<string, string>} */
  const fields = {};
  if (!form.recipe_id) fields.recipe_id = "Pick a recipe.";
  const servings = Number(form.servings);
  if (!Number.isInteger(servings) || servings < 1 || servings > 12)
    fields.servings = "Pick 1 to 12 people.";
  if (!form.category_id) fields.category_id = "Pick a category.";
  return fields;
}

/** One line of a kit as the tables show it: "Onion · 90 g". @param {KitLine} line */
export const lineText = (line) => `${line.name} · ${line.label}`;
