import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "@/i18n.js";
import en from "@/locales/en-IN.json";
import { mockFetch } from "@/mocks/index.js";
import { PrefsSheet } from "./PrefsSheet.jsx";

// "What you get" on the Notifications screen against the mock API: a WhatsApp switch needs the M1
// `whatsapp` consent (M11 §3.1), so the sheet asks for it and records it before saving.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** @type {import("react-dom/client").Root} */
let root;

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
  await call("POST", "/v1/auth/exchange", {
    dev_phone: "+919800000001",
    device: { platform: "web", push_token: null },
  });
  await call("GET", "/v1/households/me"); // the demo family, with no WhatsApp consent
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

let closed = 0;
async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <PrefsSheet open onClose={() => closed++} />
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

/** @param {string} text */
const button = (text) =>
  /** @type {HTMLButtonElement} */ (
    [...document.querySelectorAll("button")].find((b) => b.textContent === text)
  );
const text = () => document.body.textContent ?? "";
/** The WhatsApp switch of the first category. */
const firstWhatsapp = () =>
  /** @type {HTMLInputElement} */ (
    [...document.querySelectorAll("label")]
      .find((l) => l.textContent?.startsWith(en.notif.whatsapp))
      ?.querySelector("input")
  );
/** @param {HTMLElement} el */
const click = (el) => act(async () => el.click());

describe("notification preferences: WhatsApp needs consent (M11 §3.1)", () => {
  it("asks for the consent when a WhatsApp switch goes on, records it, then saves", async () => {
    await render();
    await until(() => expect(firstWhatsapp()).toBeTruthy());
    await until(() => expect(text()).toContain(en.notif.settings));
    await click(firstWhatsapp());
    await until(() => expect(text()).toContain(en.notif.waConsent.title));
    await click(button(en.notif.waConsent.agree));
    await until(() => expect(text()).toContain(en.notif.settings));
    const consents = await (await call("GET", "/v1/consents")).json();
    expect(
      consents.find((/** @type {{ purpose: string }} */ c) => c.purpose === "whatsapp").granted,
    ).toBe(true);
    await click(button(en.profile.edit.save));
    await until(() => expect(closed).toBe(1));
    const prefs = await (await call("GET", "/v1/notifications/preferences")).json();
    expect(prefs.categories[0].whatsapp).toBe(true);
  });

  it("turns the switch back off on Not now, and saves nothing", async () => {
    closed = 0;
    await render();
    await until(() => expect(firstWhatsapp()).toBeTruthy());
    await click(firstWhatsapp());
    await until(() => expect(text()).toContain(en.notif.waConsent.title));
    await click(button(en.notif.waConsent.notNow));
    await until(() => expect(firstWhatsapp().checked).toBe(false));
    const consents = await (await call("GET", "/v1/consents")).json();
    expect(
      consents.find((/** @type {{ purpose: string }} */ c) => c.purpose === "whatsapp").granted,
    ).toBe(false);
  });
});
