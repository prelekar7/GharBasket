import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n.js";
import en from "@/locales/en-IN.json";
import { MenuSlotRow } from "./MenuSlotRow.jsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** @type {HTMLDivElement} */
let host;
/** @type {import("react-dom/client").Root} */
let root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const LATER = new Date(Date.now() + 3 * 86_400_000).toISOString();
const PAST = new Date(Date.now() - 60_000).toISOString();

/** @param {Partial<import("./menus.js").KitchenMenu>} over @returns {import("./menus.js").KitchenMenu} */
const menu = (over = {}) => ({
  id: "m1",
  date: "2026-12-03",
  meal: "lunch",
  status: "submitted",
  product: { id: "p1", name: "Dal rice thali", tags: ["veg"] },
  dishes: [{ recipe_id: "r2", name: "Dal tadka" }],
  price_paise: 11_000,
  order_by: LATER,
  note: null,
  decided_by: null,
  version: 1,
  ...over,
});

/** @param {Partial<import("./menus.js").MenuSlot>} slot */
const render = async (slot) => {
  const handlers = { onAdd: vi.fn(), onEdit: vi.fn(), onWithdraw: vi.fn() };
  await act(async () =>
    root.render(
      <ul>
        <MenuSlotRow
          slot={{ date: "2026-12-03", meal: "lunch", menu: null, open: true, ...slot }}
          {...handlers}
        />
      </ul>,
    ),
  );
  return handlers;
};
const buttons = () => [...host.querySelectorAll("button")].map((b) => b.textContent?.trim());
const m = en.kitchen.menus;

describe("a date and meal on My menus", () => {
  it("offers Add while the day is open and she has no menu", async () => {
    const { onAdd } = await render({});
    expect(host.textContent).toContain(m.none);
    expect(buttons()).toEqual([m.add]);
    await act(async () => host.querySelector("button")?.click());
    expect(onAdd).toHaveBeenCalled();
  });

  it("says the day is closed after its cut-off, with nothing to press", async () => {
    await render({ open: false });
    expect(host.textContent).toContain(m.closed);
    expect(buttons()).toEqual([]);
  });

  it("shows a sent-back menu with the hub's note, and lets her change or take it down", async () => {
    const sent = menu({ status: "sent_back", note: "Add a sabzi" });
    const { onWithdraw } = await render({ menu: sent });
    expect(host.textContent).toContain("Dal rice thali · ₹110");
    expect(host.textContent).toContain(m.status.sent_back);
    expect(host.textContent).toContain("Hub’s note: Add a sabzi");
    expect(buttons()).toEqual([m.edit, m.withdraw]);
    await act(async () =>
      /** @type {HTMLButtonElement} */ (host.querySelectorAll("button")[1]).click(),
    );
    expect(onWithdraw).toHaveBeenCalledWith(sent);
  });

  it("lets her only take down an approved menu, and offer a taken-down one again", async () => {
    await render({ menu: menu({ status: "approved" }) });
    expect(host.textContent).toContain(m.status.approved);
    expect(buttons()).toEqual([m.withdraw]);
    await render({ menu: menu({ status: "withdrawn" }) });
    expect(buttons()).toEqual([m.offerAgain]);
  });

  it("changes nothing after the cut-off", async () => {
    await render({ menu: menu({ order_by: PAST }), open: false });
    expect(host.textContent).toContain(m.status.submitted);
    expect(buttons()).toEqual([]);
  });
});
