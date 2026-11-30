// The kitchen's own tiffin menus (docs/modules/M2-catalog.md §3.5) and the recipes she picks from
// (GET /v1/recipes, §3.2), in the real shapes. The seed is Lata Shinde's week from tomorrow: an
// approved lunch tomorrow and a lunch the hub sent back the day after. Dates follow the real clock,
// as the API's do: nothing changes after 21:00 IST the day before.
import { HttpResponse, http } from "msw";
import { addDays, orderBy } from "@/features/kitchen/menus.js";
import { istDate } from "@/features/subscriptions/format.js";
import { caller } from "./handlers.js";
import { HUB_ID } from "./packer.js";

const KEY = "gb-mock-kitchen-menus-v1";
const PARTNER = { partner_id: "01998000-0000-7000-8000-000000000005", display_name: "Lata Shinde" };
const LANGS = ["en", "hi", "mr"];
const PRICE = [2_000, 100_000];
const HORIZON_DAYS = 14;

/** @param {number} n */
const rid = (n) => `0199c000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;

/** Recipes: [n, slug, [en, hi, mr], slots, diet, is_side, rules]. */
const RECIPES = /** @type {const} */ ([
  [
    1,
    "varan-bhaat",
    ["Varan bhaat", "वरण भात", "वरण भात"],
    ["lunch", "dinner"],
    "veg",
    false,
    ["jain_ok"],
  ],
  [
    2,
    "dal-tadka",
    ["Dal tadka", "दाल तड़का", "डाळ तडका"],
    ["lunch", "dinner"],
    "veg",
    false,
    ["diabetic_ok"],
  ],
  [
    3,
    "bhindi-masala",
    ["Bhindi masala", "भिंडी मसाला", "भेंडी मसाला"],
    ["lunch", "dinner"],
    "veg",
    false,
    ["diabetic_ok"],
  ],
  [
    4,
    "chapati",
    ["Chapati", "चपाती", "चपाती"],
    ["lunch", "dinner"],
    "veg",
    true,
    ["jain_ok", "diabetic_ok"],
  ],
  [
    5,
    "jeera-rice",
    ["Jeera rice", "जीरा राइस", "जिरा भात"],
    ["lunch", "dinner"],
    "veg",
    true,
    ["jain_ok"],
  ],
  [6, "egg-curry", ["Egg curry", "अंडा करी", "अंडा करी"], ["lunch", "dinner"], "egg", false, []],
  [7, "kanda-poha", ["Kanda poha", "कांदा पोहा", "कांदे पोहे"], ["breakfast"], "veg", false, []],
  [
    8,
    "pithla-bhakri",
    ["Pithla bhakri", "पिठला भाकरी", "पिठलं भाकरी"],
    ["dinner"],
    "veg",
    false,
    ["diabetic_ok"],
  ],
]);
const RULES = ["jain_ok", "no_onion_garlic", "fasting_ok", "diabetic_ok"];

/** @param {Request} r */
const langOf = (r) =>
  Math.max(0, LANGS.indexOf((r.headers.get("accept-language") ?? "en").slice(0, 2)));

/** @param {(typeof RECIPES)[number]} row @param {Request} r */
const recipeOut = ([n, slug, names, slots, diet, isSide, rules], r) => ({
  id: rid(n),
  slug,
  name: names[langOf(r)],
  names: { en: names[0], hi: names[1], mr: names[2] },
  cuisine: "maharashtrian",
  slots,
  cook_minutes: 30,
  servings: 4,
  diet,
  rules: Object.fromEntries(
    RULES.map((code) => [code, /** @type {readonly string[]} */ (rules).includes(code)]),
  ),
  tags: [],
  is_side: isSide,
  sides: [],
});
const recipe = (/** @type {string} */ id) => RECIPES.find(([n]) => rid(n) === id);

/**
 * @typedef {{ id: string, date: string, meal: string, status: string, recipe_ids: string[],
 *   price_paise: number, name: string | null, note: string | null, version: number,
 *   submitted_at: string, decided_at: string | null }} Menu
 */

/** Her week from tomorrow: an approved lunch, and the next day's lunch sent back with a note. @returns {Menu[]} */
const seed = () => {
  const tomorrow = addDays(istDate(), 1);
  const at = new Date().toISOString();
  return [
    {
      id: rid(0x101),
      date: tomorrow,
      meal: "lunch",
      status: "approved",
      recipe_ids: [rid(1), rid(4)],
      price_paise: 9_000,
      name: null,
      note: null,
      version: 2,
      submitted_at: at,
      decided_at: at,
    },
    {
      id: rid(0x102),
      date: addDays(tomorrow, 1),
      meal: "lunch",
      status: "sent_back",
      recipe_ids: [rid(2), rid(5)],
      price_paise: 11_000,
      name: "Dal rice thali",
      note: "Add a sabzi; dal and rice alone are light for ₹110.",
      version: 2,
      submitted_at: at,
      decided_at: at,
    },
  ];
};

/** @returns {Menu[]} */
const load = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? seed();
  } catch {
    return seed();
  }
};
const save = (/** @type {Menu[]} */ menus) => localStorage.setItem(KEY, JSON.stringify(menus));

/** Mock only: start the week again from the seed. */
export function resetKitchenMenus() {
  localStorage.removeItem(KEY);
}

const problem = (
  /** @type {number} */ status,
  /** @type {string} */ code,
  /** @type {string} */ title,
  /** @type {Record<string, unknown>} */ extra = {},
) =>
  HttpResponse.json(
    { type: `urn:gharbasket:problem:${code}`, title, status, detail: title, code, ...extra },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** A TiffinMenuReview (M2 §3.4) in the caller's language. @param {Menu} m @param {Request} r */
const menuOut = (m, r) => {
  const dishes = m.recipe_ids.flatMap((id) => {
    const row = recipe(id);
    return row ? [{ recipe_id: id, name: row[2][langOf(r)] }] : [];
  });
  const decided = m.status === "approved" || m.status === "sent_back";
  return {
    id: m.id,
    hub_id: HUB_ID,
    date: m.date,
    meal: m.meal,
    status: m.status,
    kitchen: PARTNER,
    product: {
      id: m.id.replace("0199c", "0199f"),
      slug: `tiffin-${m.id.replaceAll("-", "")}`,
      name: m.name ?? dishes.map((d) => d.name).join(", "),
      tags: ["veg"],
    },
    dishes,
    price_paise: m.price_paise,
    rules: { jain_ok: false, no_onion_garlic: false, fasting_ok: false, diabetic_ok: false },
    contains: [],
    order_by: new Date(orderBy(m.date)).toISOString(),
    submitted_at: m.submitted_at,
    decided_at: decided ? m.decided_at : null,
    decided_by: decided
      ? { user_id: "0199a000-0000-7000-8000-000000000008", name: "Vikram Desai" }
      : null,
    note: m.status === "sent_back" ? m.note : null,
    version: m.version,
  };
};

/** The reasons a create or edit is refused (M2 §3.5), in the API's order. @param {any} body @param {boolean} create */
const reasonsOf = (body, create) => {
  const reasons = [];
  const today = istDate();
  const first = Date.now() < orderBy(addDays(today, 1)) ? addDays(today, 1) : addDays(today, 2);
  if (create && !(body.date >= first && body.date <= addDays(today, HORIZON_DAYS)))
    reasons.push("date_out_of_range");
  const ids = /** @type {string[]} */ (body.recipe_ids ?? []);
  if (!ids.every((id) => recipe(id))) reasons.push("recipe_inactive");
  if (
    body.price_paise !== undefined &&
    !(body.price_paise >= PRICE[0] && body.price_paise <= PRICE[1])
  )
    reasons.push("price_invalid");
  return reasons;
};

/** Signed in, as the kitchen; anything else goes on to other mocks. @param {Request} r */
const signedIn = (r) => {
  const role = r.headers.get("x-active-role");
  if (role && !role.startsWith("kitchen")) return undefined;
  return caller(r) ? true : problem(401, "auth.invalid_token", "Sign in again");
};

/** @param {any} body */
const shapeOk = (body, /** @type {boolean} */ create) => {
  const ids = body.recipe_ids;
  if (create || ids !== undefined) {
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 6 || new Set(ids).size !== ids.length)
      return false;
  }
  if (create && !["lunch", "dinner"].includes(body.meal)) return false;
  if ((create || body.price_paise !== undefined) && !Number.isInteger(body.price_paise))
    return false;
  return !("date" in body && !create) && !("meal" in body && !create);
};

export const kitchenMenuHandlers = [
  http.get("*/v1/recipes", ({ request }) => {
    if (!caller(request)) return problem(401, "auth.invalid_token", "Sign in again");
    return HttpResponse.json({
      items: RECIPES.map((row) => recipeOut(row, request)),
      next_cursor: null,
    });
  }),

  http.get("*/v1/kitchens/me/tiffin-menus", ({ request }) => {
    const ok = signedIn(request);
    if (ok !== true) return ok;
    const q = new URL(request.url).searchParams;
    const from = q.get("from") ?? istDate();
    const to = q.get("to") ?? addDays(from, 7);
    const items = load()
      .filter((m) => m.date >= from && m.date <= to)
      .sort((a, b) => a.date.localeCompare(b.date) || a.meal.localeCompare(b.meal))
      .map((m) => menuOut(m, request));
    return HttpResponse.json({ items });
  }),

  http.post("*/v1/kitchens/me/tiffin-menus", async ({ request }) => {
    const ok = signedIn(request);
    if (ok !== true) return ok;
    const body = /** @type {any} */ (await request.json());
    if (!shapeOk(body, true)) return problem(422, "request.invalid", "The request is not valid");
    const reasons = reasonsOf(body, true);
    if (reasons.length)
      return problem(422, "catalog.menu_invalid", "The menu cannot be offered as it is.", {
        reasons,
      });
    const menus = load();
    const taken = menus.find((m) => m.date === body.date && m.meal === body.meal);
    if (taken)
      return problem(
        409,
        "catalog.menu_exists",
        "You already have a menu for this date and meal.",
        {
          menu_id: taken.id,
        },
      );
    /** @type {Menu} */
    const made = {
      id: rid(0x200 + menus.length),
      date: body.date,
      meal: body.meal,
      status: "submitted",
      recipe_ids: body.recipe_ids,
      price_paise: body.price_paise,
      name: body.name?.en ?? null,
      note: null,
      version: 1,
      submitted_at: new Date().toISOString(),
      decided_at: null,
    };
    save([...menus, made]);
    return HttpResponse.json(menuOut(made, request), { status: 201 });
  }),

  http.patch("*/v1/kitchens/me/tiffin-menus/:id", async ({ request, params }) => {
    const ok = signedIn(request);
    if (ok !== true) return ok;
    const menus = load();
    const m = menus.find((x) => x.id === params.id);
    if (!m) return problem(404, "catalog.menu_not_found", "No such tiffin menu.");
    const raw = request.headers.get("if-match");
    if (!raw) return problem(428, "request.precondition_required", "If-Match is required");
    if (Number(raw.replaceAll('"', "")) !== m.version)
      return problem(412, "catalog.version_conflict", "The menu changed; reload it.");
    if (m.status === "approved")
      return problem(409, "catalog.menu_approved", "This menu is approved; withdraw it first.");
    if (Date.now() >= orderBy(m.date))
      return problem(409, "catalog.menu_closed", "This menu is past its cut-off.");
    const body = /** @type {any} */ (await request.json());
    if (!shapeOk(body, false)) return problem(422, "request.invalid", "The request is not valid");
    const reasons = reasonsOf(body, false);
    if (reasons.length)
      return problem(422, "catalog.menu_invalid", "The menu cannot be offered as it is.", {
        reasons,
      });
    if (body.recipe_ids) m.recipe_ids = body.recipe_ids;
    if (body.price_paise !== undefined && body.price_paise !== null)
      m.price_paise = body.price_paise;
    if ("name" in body) m.name = body.name?.en ?? null;
    Object.assign(m, {
      status: "submitted",
      note: null,
      decided_at: null,
      submitted_at: new Date().toISOString(),
      version: m.version + 1,
    });
    save(menus);
    return HttpResponse.json(menuOut(m, request));
  }),

  http.post("*/v1/kitchens/me/tiffin-menus/:id/withdraw", ({ request, params }) => {
    const ok = signedIn(request);
    if (ok !== true) return ok;
    const menus = load();
    const m = menus.find((x) => x.id === params.id);
    if (!m) return problem(404, "catalog.menu_not_found", "No such tiffin menu.");
    if (m.status !== "withdrawn") {
      if (Date.now() >= orderBy(m.date))
        return problem(409, "catalog.menu_closed", "This menu is past its cut-off.");
      m.status = "withdrawn";
      m.version += 1;
      save(menus);
    }
    return HttpResponse.json(menuOut(m, request));
  }),
];
