import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "@/i18n.js";
import en from "@/locales/en-IN.json";
import { mockFetch } from "@/mocks/index.js";
import { ProblemSheet } from "./ProblemSheet.jsx";

// "Report a problem" against the mock API, whose requests the contract guard checks against
// openapi.json (src/test/setup.js). Until 1 Dec 2026 the sheet sent only `{ kind }`, which the
// API refuses for an item problem (422 orders.issue_items_required), so "missing" and "damaged"
// never reached the hub.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** @type {import("react-dom/client").Root} */
let root;
/** @type {boolean[]} */
let changes = [];

/** @param {string} method @param {string} path @param {object} [body] */
const call = (method, path, body) =>
  mockFetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: { "content-type": "application/json", "x-gb-client": "web" },
      body: body ? JSON.stringify(body) : undefined,
    }),
  );

beforeEach(async () => {
  changes = [];
  await call("POST", "/v1/auth/exchange", {
    dev_phone: "+919800000001",
    device: { platform: "web", push_token: null },
  });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

/** @param {string} orderId */
async function render(orderId) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <ProblemSheet orderId={orderId} open onOpenChange={(open) => changes.push(open)} />
      </QueryClientProvider>,
    );
  });
}

/** Waits (up to 3 s) until `check` stops throwing. @param {() => void} check */
async function until(check) {
  for (let i = 0; ; i++) {
    try {
      check();
      return;
    } catch (e) {
      if (i >= 60) throw e;
      await act(() => new Promise((r) => setTimeout(r, 50)));
    }
  }
}

/** @param {string} label */
const button = (label) =>
  /** @type {HTMLButtonElement | undefined} */ (
    [...document.querySelectorAll("button")].find((b) => b.textContent === label)
  );
const checkboxes = () =>
  /** @type {HTMLInputElement[]} */ ([...document.querySelectorAll('input[type="checkbox"]')]);
/** @param {HTMLElement} el */
const click = (el) => act(async () => el.click());

/** A delivered box of the demo family's, from the mock's own list. */
async function deliveredBox() {
  const { items } = await (await call("GET", "/v1/orders")).json();
  const found = items.find(
    (/** @type {{ kind: string, status: string }} */ o) =>
      o.kind === "box" && o.status === "delivered",
  );
  expect(found).toBeTruthy();
  return /** @type {string} */ (found.id);
}

describe("Report a problem (M4 §3.2)", () => {
  it("names the missing item, so the report is accepted", async () => {
    await render(await deliveredBox());
    await until(() => expect(document.body.textContent).toContain(en.orders.problemItems));
    expect(button(en.orders.problemSend)?.disabled).toBe(true); // no item picked yet
    await click(checkboxes()[0]);
    await until(() => expect(button(en.orders.problemSend)?.disabled).toBe(false));
    await click(/** @type {HTMLButtonElement} */ (button(en.orders.problemSend)));
    await until(() => expect(changes).toEqual([false]));
  });

  it("sends 'something else' with only a note", async () => {
    await render(await deliveredBox());
    await until(() => expect(document.body.textContent).toContain(en.orders.issues.other));
    const other = /** @type {HTMLInputElement} */ (
      [...document.querySelectorAll('input[type="radio"]')].find(
        (r) => /** @type {HTMLInputElement} */ (r).value === "other",
      )
    );
    await click(other);
    await until(() => expect(document.body.textContent).not.toContain(en.orders.problemItems));
    await click(/** @type {HTMLButtonElement} */ (button(en.orders.problemSend)));
    await until(() => expect(changes).toEqual([false]));
  });
});
