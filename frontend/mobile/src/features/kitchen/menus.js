// The kitchen's own tiffin menus (M2 §3.5): the week she plans by date and meal, what she may
// still change, the body of a create or edit, and the wording of each refusal. Pure functions, so
// the rules are tested without a screen.

import { istDate } from "@/features/subscriptions/format.js";
import { ApiError } from "@/lib/api.js";

/**
 * @typedef {"submitted" | "approved" | "sent_back" | "withdrawn"} MenuStatus
 * @typedef {object} KitchenMenu A TiffinMenuReview (M2 §3.4), as her own list answers it.
 * @property {string} id
 * @property {string} date YYYY-MM-DD
 * @property {"lunch" | "dinner"} meal
 * @property {MenuStatus} status
 * @property {{ id: string, name: string, tags: string[] }} product The menu's own tiffin product
 * @property {{ recipe_id: string, name: string }[]} dishes In menu order
 * @property {number} price_paise Per portion
 * @property {string} order_by UTC: 21:00 IST the day before; nothing changes after it
 * @property {string | null} note The reviewer's reason for a send-back
 * @property {{ user_id: string, name: string | null } | null} decided_by
 * @property {number} version For If-Match
 * @typedef {{ id: string, name: string, slots: string[], diet: "veg" | "egg", is_side: boolean }} RecipeChoice
 * @typedef {{ date: string, meal: "lunch" | "dinner", menu: KitchenMenu | null, open: boolean }} MenuSlot
 */

export const MEALS = /** @type {const} */ (["lunch", "dinner"]);
/** Days shown from tomorrow on (the API accepts up to today + 14). */
export const WEEK_DAYS = 7;
export const MAX_DISHES = 6;
/** Per portion, in rupees: the API's ₹20 to ₹1,000 (2 000 to 1 00 000 paise). */
export const PRICE_MIN_RUPEES = 20;
export const PRICE_MAX_RUPEES = 1000;

const DAY_MS = 86_400_000;

/** The date `n` days after an IST date. @param {string} iso @param {number} n */
export const addDays = (iso, n) =>
  new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** A date's cut-off: 21:00 IST the day before, as epoch ms. @param {string} iso */
export const orderBy = (iso) => Date.parse(`${addDays(iso, -1)}T21:00:00+05:30`);

/**
 * The days she plans, tomorrow first, each with lunch and dinner and her menu for it if any. A slot
 * is open until its cut-off.
 * @param {KitchenMenu[]} menus @param {number} [now] epoch ms
 * @returns {{ date: string, slots: MenuSlot[] }[]}
 */
export function menuWeek(menus, now = Date.now()) {
  const tomorrow = addDays(istDate(new Date(now)), 1);
  return Array.from({ length: WEEK_DAYS }, (_, i) => {
    const date = addDays(tomorrow, i);
    return {
      date,
      slots: MEALS.map((meal) => ({
        date,
        meal,
        menu: menus.find((m) => m.date === date && m.meal === meal) ?? null,
        open: now < orderBy(date),
      })),
    };
  });
}

/** She edits a menu that is not approved, before its cut-off. @param {KitchenMenu} menu @param {number} [now] */
export const canEdit = (menu, now = Date.now()) =>
  menu.status !== "approved" && now < Date.parse(menu.order_by);

/** She takes down any menu not already withdrawn, before its cut-off. @param {KitchenMenu} menu @param {number} [now] */
export const canWithdraw = (menu, now = Date.now()) =>
  menu.status !== "withdrawn" && now < Date.parse(menu.order_by);

/** The Badge tone of each status. */
export const STATUS_TONE = /** @type {const} */ ({
  submitted: "neutral",
  approved: "primary",
  sent_back: "danger",
  withdrawn: "outline",
});

/**
 * @typedef {{ recipeIds: string[], price: string, name: string }} MenuForm The form as typed:
 * the price in rupees as text, the name optional.
 */

/** Rupees as typed ("110", "110.50") to integer paise, or null. @param {string} text */
export function rupeesToPaise(text) {
  const t = text.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

/**
 * What is wrong with the form before it is sent (i18n keys under kitchen.menus.form), empty when fine.
 * @param {MenuForm} form
 */
export function formProblems(form) {
  const problems = [];
  if (form.recipeIds.length === 0) problems.push("pickDish");
  if (form.recipeIds.length > MAX_DISHES) problems.push("tooManyDishes");
  const paise = rupeesToPaise(form.price);
  if (paise === null || paise < PRICE_MIN_RUPEES * 100 || paise > PRICE_MAX_RUPEES * 100)
    problems.push("priceRange");
  return problems;
}

/**
 * The body of POST (with date and meal) or PATCH (without; date and meal are fixed). A blank name
 * on a create is null (the server names the menu after its dishes); on an edit it is left out, so
 * the menu keeps its name.
 * @param {MenuForm} form @param {{ date: string, meal: string } | null} slot null for an edit
 */
export function menuBody(form, slot) {
  const name = form.name.trim();
  return {
    ...(slot ? { date: slot.date, meal: slot.meal } : {}),
    recipe_ids: form.recipeIds,
    price_paise: rupeesToPaise(form.price),
    ...(name ? { name: { en: name } } : slot ? { name: null } : {}),
  };
}

/** The form for a slot: empty, or her menu as it stands. @param {KitchenMenu | null} menu */
export const formOf = (menu) => ({
  recipeIds: menu ? menu.dishes.map((d) => d.recipe_id) : [],
  price: menu ? String(menu.price_paise / 100) : "",
  name: "",
});

/** Dishes she may pick for a meal: recipes served at that meal. @param {RecipeChoice[]} recipes @param {string} meal */
export const dishesFor = (recipes, meal) => recipes.filter((r) => r.slots.includes(meal));

const BY_CODE = {
  "catalog.menu_exists": "exists",
  "catalog.menu_approved": "approved",
  "catalog.menu_closed": "closed",
  "catalog.version_conflict": "changed",
  "catalog.kitchen_not_active": "notActive",
  "catalog.kitchen_not_found": "noKitchen",
};

/**
 * The i18n key (under kitchen.menus.errors) of a refused write: by code, and for
 * `catalog.menu_invalid` by its first reason. Anything else is "failed" (no signal, a 5xx).
 * @param {unknown} error
 */
export function menuErrorKey(error) {
  if (!(error instanceof ApiError)) return "failed";
  if (error.code === "catalog.menu_invalid") {
    const reasons = /** @type {string[]} */ (error.extra.reasons ?? []);
    return reasons[0] ?? "failed";
  }
  return BY_CODE[/** @type {keyof typeof BY_CODE} */ (error.code)] ?? "failed";
}
