import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "@/i18n.js";
import en from "@/locales/en-IN.json";
import { mockFetch } from "@/mocks/index.js";
import { ReferralsSection } from "./ReferralsSection.jsx";

// "Invite neighbours" on the Society screen (M9 §3.3) against the mock API: my code and what the
// neighbours who joined earned, and the field for a neighbour's code with friendly refusals.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** @type {HTMLDivElement} */
let host;
/** @type {import("react-dom/client").Root} */
let root;

/** @param {string} phone */
const signIn = (phone) =>
  mockFetch(
    new Request("http://localhost/v1/auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json", "x-gb-client": "web" },
      body: JSON.stringify({ dev_phone: phone, device: { platform: "web", push_token: null } }),
    }),
  );

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <ReferralsSection lang="en-IN" onInvite={() => {}} />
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

/** Types into the code field the way a keyboard does. @param {string} value */
async function typeCode(value) {
  const input = /** @type {HTMLInputElement} */ (host.querySelector("input"));
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const apply = () =>
  /** @type {HTMLButtonElement} */ (
    [...host.querySelectorAll("button")].find((b) => b.textContent === en.referral.apply)
  );

describe("Invite neighbours (M9 §3.3)", () => {
  it("shows my code, the totals and each neighbour's status without a name", async () => {
    await signIn("+919800000002");
    await render();
    await until(() => expect(host.textContent).toContain("K7Q2XD"));
    expect(host.textContent).toContain(en.referral.title);
    expect(host.textContent).toContain(en.referral.status.converted);
    expect(host.textContent).toContain("You earned 250 Kindness points");
    expect(host.querySelectorAll("li")).toHaveLength(3);
  });

  it("applies a neighbour's code, and explains a refused one", async () => {
    await signIn("+919800000001");
    await render();
    await until(() => expect(apply()).toBeTruthy());
    expect(apply().disabled || apply().hasAttribute("data-disabled")).toBe(true);
    await typeCode("zzzzzz");
    await act(async () => apply().click());
    await until(() => expect(host.textContent).toContain(en.referral.error.unknown));
    await typeCode("m4n8pq");
    await act(async () => apply().click());
    // The field gives way to the line saying who referred me, once the list is fresh.
    await until(() => expect(host.textContent).toContain("You joined with a neighbour’s code"));
    expect(apply()).toBeUndefined();
  });
});
