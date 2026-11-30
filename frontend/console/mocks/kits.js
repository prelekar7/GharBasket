// Kits from recipes mocks (M2 §3.6): GET /v1/admin/kits/preview, POST /v1/admin/kits (Idempotency-Key),
// GET /v1/admin/kits/{product_id} (ETag: the product's version) and POST …/{product_id}/regenerate.
// Shapes follow KitPreview and AdminKit in backend/api/openapi.json. A line is a non-optional veg, fruit
// or salad ingredient of the recipe (mocks/recipes.js), qty per serving × servings, rounded up to a
// whole g or ml and a quarter piece or bunch. A kit is also a product (kind `kit`, inactive) in
// mocks/catalog.js, so `GET /v1/admin/products?kind=kit` lists it. Admins write; staff read.
import { HttpResponse, http } from "msw";
import { catalogStore } from "./catalog.js";
import { recipeStore } from "./recipes.js";
import { idempotent, mockStore, mockUuid, problem, roleOf } from "./util.js";

const FRESH = ["veg", "fruit", "salad"];
const GRAIN = { g: 1, ml: 1, piece: 0.25, bunch: 0.25 };
const RESTRICTED = ["dairy", "egg", "onion_garlic", "root"];
const READERS = ["admin", "hub_manager", "catalog_editor"];
const NEHA = { id: mockUuid("a000", 11), name: "Neha Iyer" };

/**
 * @typedef {{ product_id: string, recipe_id: string, servings: number, recipe_version: number,
 *   lines: { product_id: string, qty: number, unit: string }[], generated_at: string }} MockKit
 */

export function kitStore() {
  return mockStore("kits", () => ({ kits: /** @type {MockKit[]} */ ([]) }));
}

/** One pack's quantity, rounded up to the unit's grain. @param {number} perServing @param {number} servings @param {string} unit */
export function lineQty(perServing, servings, unit) {
  const grain = GRAIN[/** @type {"g"} */ (unit)] ?? 1;
  return Math.round(Math.ceil((perServing * servings) / grain - 1e-9) * grain * 1000) / 1000;
}

const product = (/** @type {string} */ id) => catalogStore().products.find((p) => p.id === id);

/** The lines of a recipe for these servings, or a refusal. @param {import("../lib/recipes.js").AdminRecipe} recipe @param {number} servings */
function linesFor(recipe, servings) {
  const fresh = recipe.ingredients.filter(
    (i) => !i.optional && FRESH.includes(product(i.product_id)?.kind ?? ""),
  );
  if (!fresh.length)
    return { refusal: problem(422, "catalog.kit_empty", "Nothing to cut for a kit") };
  const inactive = fresh.filter((i) => !product(i.product_id)?.active).map((i) => i.product_id);
  if (inactive.length)
    return {
      refusal: problem(422, "catalog.kit_ingredient_inactive", "Some are not on sale", {
        product_ids: inactive,
      }),
    };
  return {
    lines: fresh.map((i) => ({
      product_id: i.product_id,
      qty: lineQty(Number(i.qty), servings, i.unit),
      unit: i.unit,
    })),
  };
}

/** KitLine rows, by English name. @param {MockKit["lines"]} lines */
const linesOut = (lines) =>
  lines
    .map((l) => {
      const p = product(l.product_id);
      return { ...l, slug: p?.slug ?? "", name: p?.names.en ?? "", label: `${l.qty} ${l.unit}` };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

const tagsOf = (/** @type {MockKit["lines"]} */ lines) =>
  RESTRICTED.filter((t) => lines.some((l) => product(l.product_id)?.tags.includes(t)));

const slugOf = (/** @type {{ slug: string }} */ r, /** @type {number} */ n) =>
  `${r.slug.slice(0, 60 - `-kit-${n}`.length).replace(/-+$/, "")}-kit-${n}`;

const namesOf = (/** @type {{ names: Record<string, string> }} */ r, /** @type {number} */ n) => ({
  en: `${r.names.en} kit, serves ${n}`,
  hi: `${r.names.hi} किट, ${n} लोगों के लिए`,
  mr: `${r.names.mr} किट, ${n} जणांसाठी`,
});

function recipeOf(/** @type {string | null} */ id) {
  const recipe = recipeStore().recipes.find((r) => r.id === id);
  if (!recipe) return { refusal: problem(404, "catalog.recipe_not_found", "No such recipe") };
  if (!recipe.active)
    return { refusal: problem(422, "catalog.recipe_inactive", "This recipe is not active") };
  return { recipe };
}

/** @param {MockKit} kit */
function kitOut(kit) {
  const p = /** @type {NonNullable<ReturnType<typeof product>> & { version?: number }} */ (
    product(kit.product_id)
  );
  const recipe = /** @type {import("../lib/recipes.js").AdminRecipe} */ (
    recipeStore().recipes.find((r) => r.id === kit.recipe_id)
  );
  const categories = catalogStore().categories;
  return {
    product_id: p.id,
    slug: p.slug,
    name: p.names.en,
    names: p.names,
    category_id: mockUuid("b0c0", 1 + categories.findIndex((c) => c.slug === p.category)),
    active: p.active,
    shelf_life_h: p.shelf_life_h,
    tags: p.tags,
    version: p.version ?? 1,
    recipe: {
      id: recipe.id,
      slug: recipe.slug,
      name: recipe.names.en,
      active: recipe.active,
      version: recipe.version,
    },
    servings: kit.servings,
    recipe_version: kit.recipe_version,
    stale: kit.recipe_version !== recipe.version,
    lines: linesOut(kit.lines),
    generated_at: kit.generated_at,
    generated_by: NEHA,
  };
}

const reply = (/** @type {MockKit} */ kit, status = 200) => {
  const out = kitOut(kit);
  return HttpResponse.json(out, { status, headers: { etag: `"${out.version}"` } });
};
const forbidden = () => problem(403, "auth.forbidden", "You cannot change kits");
const notFound = () => problem(404, "catalog.kit_not_found", "No such kit");
const canRead = (/** @type {Request} */ request) => READERS.includes(roleOf(request) ?? "");

export const kitsHandlers = [
  http.get("*/v1/admin/kits/preview", ({ request }) => {
    if (!canRead(request)) return forbidden();
    const url = new URL(request.url);
    const servings = Number(url.searchParams.get("servings"));
    if (!(servings >= 1 && servings <= 12))
      return problem(422, "request.invalid", "Servings must be 1 to 12");
    const { recipe, refusal } = recipeOf(url.searchParams.get("recipe_id"));
    if (!recipe) return refusal;
    const found = linesFor(recipe, servings);
    if (!found.lines) return found.refusal;
    return HttpResponse.json({
      slug: slugOf(recipe, servings),
      names: namesOf(recipe, servings),
      tags: tagsOf(found.lines),
      lines: linesOut(found.lines),
    });
  }),

  http.post("*/v1/admin/kits", ({ request }) =>
    idempotent(request, (body) => {
      if (roleOf(request) !== "admin") return forbidden();
      const servings = Number(body?.servings);
      if (!(servings >= 1 && servings <= 12))
        return problem(422, "request.invalid", "Servings must be 1 to 12");
      const { recipe, refusal } = recipeOf(body?.recipe_id ?? null);
      if (!recipe) return refusal;
      const found = linesFor(recipe, servings);
      if (!found.lines) return found.refusal;
      const { categories, products } = catalogStore();
      const category = categories.find(
        (_, i) => mockUuid("b0c0", i + 1) === body.category_id,
      )?.slug;
      if (!category) return problem(422, "catalog.category_unknown", "No such category");
      const { kits } = kitStore();
      const twin = kits.find((k) => k.recipe_id === recipe.id && k.servings === servings);
      if (twin)
        return problem(409, "catalog.kit_exists", "This kit exists", {
          product_id: twin.product_id,
        });
      const slug = slugOf(recipe, servings);
      if (products.some((p) => p.slug === slug))
        return problem(409, "catalog.slug_taken", "Another product has this slug");
      const id = mockUuid("b900", kits.length + 1);
      products.push({
        id,
        slug,
        names: namesOf(recipe, servings),
        category,
        kind: "kit",
        step: { qty: 1, unit: "pack" },
        shelf_life_h: Number(body.shelf_life_h) || 24,
        price_paise: null,
        mrp_paise: null,
        tags: tagsOf(found.lines),
        synonyms: [],
        active: false,
        version: 1,
      });
      /** @type {MockKit} */
      const kit = {
        product_id: id,
        recipe_id: recipe.id,
        servings,
        recipe_version: recipe.version,
        lines: found.lines,
        generated_at: new Date().toISOString(),
      };
      kits.push(kit);
      return reply(kit, 201);
    }),
  ),

  http.get("*/v1/admin/kits/:id", ({ request, params }) => {
    if (!canRead(request)) return forbidden();
    const kit = kitStore().kits.find((k) => k.product_id === params.id);
    return kit ? reply(kit) : notFound();
  }),

  http.post("*/v1/admin/kits/:id/regenerate", ({ request, params }) => {
    if (roleOf(request) !== "admin") return forbidden();
    const kit = kitStore().kits.find((k) => k.product_id === params.id);
    if (!kit) return notFound();
    const { recipe, refusal } = recipeOf(kit.recipe_id);
    if (!recipe) return refusal;
    const found = linesFor(recipe, kit.servings);
    if (!found.lines) return found.refusal;
    const p = /** @type {NonNullable<ReturnType<typeof product>> & { version?: number }} */ (
      product(kit.product_id)
    );
    const tags = tagsOf(found.lines);
    const moved =
      JSON.stringify(found.lines) !== JSON.stringify(kit.lines) ||
      JSON.stringify(tags) !== JSON.stringify(p.tags) ||
      kit.recipe_version !== recipe.version;
    if (moved) {
      kit.lines = found.lines;
      kit.recipe_version = recipe.version;
      kit.generated_at = new Date().toISOString();
      p.tags = tags;
      p.version = (p.version ?? 1) + 1;
    }
    return reply(kit);
  }),
];
