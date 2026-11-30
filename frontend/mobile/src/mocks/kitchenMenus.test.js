import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays } from "@/features/kitchen/menus.js";
import { istDate } from "@/features/subscriptions/format.js";
import { skipContractGuard } from "@/test/contractGuard.js";
import { mockFetch } from "./index.js";
import { resetKitchenMenus } from "./kitchenMenus.js";

const call = async (
  /** @type {string} */ method,
  /** @type {string} */ path,
  /** @type {object | undefined} */ body = undefined,
  /** @type {Record<string, string>} */ headers = {},
  lang = "en-IN",
) =>
  mockFetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-gb-client": "web",
        "accept-language": lang,
        "x-active-role": "kitchen_partner:0199a000-0000-7000-8000-00000000a001",
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    }),
  );
const json = async (/** @type {Promise<Response>} */ r) => (await r).json();
const MENUS = "/v1/kitchens/me/tiffin-menus";
const tomorrow = () => addDays(istDate(), 1);

describe("the kitchen's own menus (M2 §3.5)", () => {
  beforeEach(async () => {
    // Mid-morning in India: tomorrow is still open (its cut-off is 21:00 IST tonight).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T10:00:00+05:30"));
    resetKitchenMenus();
    await call("POST", "/v1/auth/exchange", {
      dev_phone: "+919800001005",
      device: { platform: "web", push_token: null },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("serves the recipes she picks from, in her language", async () => {
    const { items } = await json(call("GET", "/v1/recipes?limit=100", undefined, {}, "mr-IN"));
    expect(items.length).toBeGreaterThan(5);
    expect(items[0]).toMatchObject({ slug: "varan-bhaat", name: "वरण भात", diet: "veg" });
    expect(items[0].rules).toEqual({
      jain_ok: true,
      no_onion_garlic: false,
      fasting_ok: false,
      diabetic_ok: false,
    });
  });

  it("lists her week: an approved lunch tomorrow and a lunch sent back with the hub's note", async () => {
    const { items } = await json(call("GET", MENUS));
    expect(items.map((/** @type {any} */ m) => [m.date, m.meal, m.status])).toEqual([
      [tomorrow(), "lunch", "approved"],
      [addDays(tomorrow(), 1), "lunch", "sent_back"],
    ]);
    expect(items[0]).toMatchObject({
      product: { name: "Varan bhaat, Chapati" },
      price_paise: 9_000,
      kitchen: { display_name: "Lata Shinde" },
      note: null,
    });
    expect(items[1].note).toMatch(/sabzi/);
    expect(items[1].product.name).toBe("Dal rice thali");
  });

  it("creates a menu for review, once per date and meal", async () => {
    const { items: recipes } = await json(call("GET", "/v1/recipes"));
    const body = {
      date: tomorrow(),
      meal: "dinner",
      recipe_ids: [recipes[1].id, recipes[3].id],
      price_paise: 10_000,
      name: null,
    };
    const made = await call("POST", MENUS, body);
    const again = await call("POST", MENUS, body);
    const cheap = await call("POST", MENUS, { ...body, meal: "lunch", price_paise: 1_000 });
    const past = await call("POST", MENUS, { ...body, date: istDate() });

    expect(made.status).toBe(201);
    const out = await made.json();
    expect(out).toMatchObject({
      status: "submitted",
      version: 1,
      product: { name: "Dal tadka, Chapati" },
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "catalog.menu_exists", menu_id: out.id });
    expect(await cheap.json()).toMatchObject({
      code: "catalog.menu_invalid",
      reasons: ["price_invalid"],
    });
    expect((await past.json()).reasons).toEqual(["date_out_of_range"]);
  });

  it("re-submits a sent-back menu with If-Match, and refuses an approved one", async () => {
    const { items } = await json(call("GET", MENUS));
    const [approved, sent] = items;
    skipContractGuard(1); // on purpose: no If-Match
    const missing = await call("PATCH", `${MENUS}/${sent.id}`, { price_paise: 12_000 });
    const stale = await call(
      "PATCH",
      `${MENUS}/${sent.id}`,
      { price_paise: 12_000 },
      { "if-match": '"1"' },
    );
    const fixed = await call(
      "PATCH",
      `${MENUS}/${sent.id}`,
      { price_paise: 12_000 },
      { "if-match": `"${sent.version}"` },
    );
    const locked = await call(
      "PATCH",
      `${MENUS}/${approved.id}`,
      { price_paise: 12_000 },
      { "if-match": `"${approved.version}"` },
    );

    expect(missing.status).toBe(428);
    expect((await stale.json()).code).toBe("catalog.version_conflict");
    expect(await fixed.json()).toMatchObject({
      status: "submitted",
      price_paise: 12_000,
      note: null,
      decided_by: null,
      version: sent.version + 1,
    });
    expect((await locked.json()).code).toBe("catalog.menu_approved");
  });

  it("takes a menu down, and a second time changes nothing", async () => {
    const { items } = await json(call("GET", MENUS));
    const gone = await json(call("POST", `${MENUS}/${items[0].id}/withdraw`, {}));
    const again = await json(call("POST", `${MENUS}/${items[0].id}/withdraw`, {}));
    expect([gone.status, gone.version]).toEqual(["withdrawn", items[0].version + 1]);
    expect(again.version).toBe(gone.version);
  });
});
