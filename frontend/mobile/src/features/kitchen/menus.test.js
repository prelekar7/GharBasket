import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api.js";
import {
  addDays,
  canEdit,
  canWithdraw,
  dishesFor,
  formOf,
  formProblems,
  menuBody,
  menuErrorKey,
  menuWeek,
  orderBy,
  rupeesToPaise,
} from "./menus.js";

// Sat 10 Oct 2026, 15:30 IST: tomorrow's cut-off is 21:00 IST tonight.
const NOW = Date.parse("2026-10-10T15:30:00+05:30");
const LATE = Date.parse("2026-10-10T21:00:00+05:30");

/** @param {Partial<import("./menus.js").KitchenMenu>} over @returns {import("./menus.js").KitchenMenu} */
const menu = (over = {}) => ({
  id: "m1",
  date: "2026-10-11",
  meal: "lunch",
  status: "submitted",
  product: { id: "p1", name: "Dal tadka, Chapati", tags: ["veg"] },
  dishes: [
    { recipe_id: "r2", name: "Dal tadka" },
    { recipe_id: "r4", name: "Chapati" },
  ],
  price_paise: 11_000,
  order_by: "2026-10-10T15:30:00Z",
  note: null,
  decided_by: null,
  version: 1,
  ...over,
});

describe("the kitchen's week of menus (M2 §3.5)", () => {
  it("runs seven days from tomorrow, lunch and dinner, with her menu where she has one", () => {
    const week = menuWeek([menu(), menu({ id: "m2", date: "2026-10-13", meal: "dinner" })], NOW);
    expect(week.map((d) => d.date)).toEqual([
      "2026-10-11",
      "2026-10-12",
      "2026-10-13",
      "2026-10-14",
      "2026-10-15",
      "2026-10-16",
      "2026-10-17",
    ]);
    expect(week[0].slots.map((s) => [s.meal, s.menu?.id ?? null, s.open])).toEqual([
      ["lunch", "m1", true],
      ["dinner", null, true],
    ]);
    expect(week[2].slots[1].menu?.id).toBe("m2");
  });

  it("closes a day at 21:00 IST the evening before", () => {
    expect(orderBy("2026-10-11")).toBe(LATE);
    const week = menuWeek([], LATE);
    expect(week[0].date).toBe("2026-10-11");
    expect(week[0].slots.every((s) => !s.open)).toBe(true);
    expect(week[1].slots.every((s) => s.open)).toBe(true);
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
  });

  it("lets her change any menu but an approved one, and take down any not yet taken down, until the cut-off", () => {
    expect(canEdit(menu(), NOW)).toBe(true);
    expect(canEdit(menu({ status: "sent_back" }), NOW)).toBe(true);
    expect(canEdit(menu({ status: "withdrawn" }), NOW)).toBe(true);
    expect(canEdit(menu({ status: "approved" }), NOW)).toBe(false);
    expect(canEdit(menu(), LATE)).toBe(false);
    expect(canWithdraw(menu({ status: "approved" }), NOW)).toBe(true);
    expect(canWithdraw(menu({ status: "withdrawn" }), NOW)).toBe(false);
    expect(canWithdraw(menu(), LATE)).toBe(false);
  });
});

describe("the menu form", () => {
  it("turns rupees as typed into paise, and refuses anything else", () => {
    expect(rupeesToPaise("110")).toBe(11_000);
    expect(rupeesToPaise(" 89.50 ")).toBe(8_950);
    expect(rupeesToPaise("1.234")).toBeNull();
    expect(rupeesToPaise("₹110")).toBeNull();
    expect(rupeesToPaise("")).toBeNull();
  });

  it("needs one to six dishes and a price from ₹20 to ₹1,000", () => {
    const ok = { recipeIds: ["r1"], price: "110", name: "" };
    expect(formProblems(ok)).toEqual([]);
    expect(formProblems({ ...ok, recipeIds: [] })).toEqual(["pickDish"]);
    expect(formProblems({ ...ok, recipeIds: ["1", "2", "3", "4", "5", "6", "7"] })).toEqual([
      "tooManyDishes",
    ]);
    expect(formProblems({ ...ok, price: "19.99" })).toEqual(["priceRange"]);
    expect(formProblems({ ...ok, price: "1000" })).toEqual([]);
    expect(formProblems({ ...ok, price: "1000.01" })).toEqual(["priceRange"]);
  });

  it("sends the date and meal only on a create; a blank name is null there and left out of an edit", () => {
    const form = { recipeIds: ["r2", "r4"], price: "110", name: "  " };
    expect(menuBody(form, { date: "2026-10-11", meal: "lunch" })).toEqual({
      date: "2026-10-11",
      meal: "lunch",
      recipe_ids: ["r2", "r4"],
      price_paise: 11_000,
      name: null,
    });
    expect(menuBody({ ...form, name: "Sunday thali" }, null)).toEqual({
      recipe_ids: ["r2", "r4"],
      price_paise: 11_000,
      name: { en: "Sunday thali" },
    });
    expect(menuBody(form, null)).toEqual({ recipe_ids: ["r2", "r4"], price_paise: 11_000 });
  });

  it("starts from her menu as it stands, or empty", () => {
    expect(formOf(menu())).toEqual({ recipeIds: ["r2", "r4"], price: "110", name: "" });
    expect(formOf(null)).toEqual({ recipeIds: [], price: "", name: "" });
  });

  it("offers the dishes served at that meal", () => {
    const recipes = [
      { id: "a", name: "Poha", slots: ["breakfast"], diet: "veg", is_side: false },
      { id: "b", name: "Pithla", slots: ["dinner"], diet: "veg", is_side: false },
      { id: "c", name: "Chapati", slots: ["lunch", "dinner"], diet: "veg", is_side: true },
    ];
    // @ts-expect-error the literals are wider than RecipeChoice's
    expect(dishesFor(recipes, "lunch").map((r) => r.id)).toEqual(["c"]);
    // @ts-expect-error as above
    expect(dishesFor(recipes, "dinner").map((r) => r.id)).toEqual(["b", "c"]);
  });
});

describe("why a write was refused", () => {
  it("names each refusal by its code, and an invalid menu by its first reason", () => {
    const refused = (/** @type {string} */ code, extra = {}) =>
      menuErrorKey(new ApiError({ status: 409, code, ...extra }));
    expect(refused("catalog.menu_exists")).toBe("exists");
    expect(refused("catalog.menu_approved")).toBe("approved");
    expect(refused("catalog.menu_closed")).toBe("closed");
    expect(refused("catalog.version_conflict")).toBe("changed");
    expect(refused("catalog.kitchen_not_active")).toBe("notActive");
    expect(refused("catalog.menu_invalid", { reasons: ["skills_missing"] })).toBe("skills_missing");
    expect(refused("catalog.menu_invalid")).toBe("failed");
    expect(refused("platform.unknown")).toBe("failed");
    expect(menuErrorKey(new TypeError("Failed to fetch"))).toBe("failed");
  });
});
