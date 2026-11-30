import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "@/i18n.js";
import { setActiveRoleHeader } from "@/lib/api.js";
import en from "@/locales/en-IN.json";
import { mockFetch } from "@/mocks/index.js";
import { HUB_ID } from "@/mocks/packer.js";
import { BreakBanner, BreakButton } from "./PartnerBreak.jsx";

// M8 §3.3: a rider, packer or kitchen takes a break (POST /v1/partners/{id}/pause) and comes back
// (/resume). The confirm says what pausing does; the banner with Resume shows while she is paused.
// Rendered against the mock API.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** @type {HTMLDivElement} */
let host;
/** @type {import("react-dom/client").Root | undefined} */
let root;

beforeEach(async () => {
  await mockFetch(
    new Request("http://localhost/v1/auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json", "x-gb-client": "web" },
      body: JSON.stringify({
        dev_phone: "+919800001007",
        device: { platform: "web", push_token: null },
      }),
    }),
  );
  setActiveRoleHeader(`packer:${HUB_ID}`);
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  host.remove();
  setActiveRoleHeader(null);
});

async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <BreakBanner kind="packer" />
        <BreakButton kind="packer" />
      </QueryClientProvider>,
    );
  });
}

/** Waits (up to 3 s) until `check` holds. @param {() => boolean} check */
async function until(check) {
  for (let i = 0; i < 60 && !check(); i++) await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(check()).toBe(true);
}
const button = (/** @type {string} */ label) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const press = (/** @type {Element | undefined} */ el) =>
  act(async () => {
    el?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    el?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });

describe("Take a break", () => {
  it("asks first, says what it does, then shows the paused banner; Resume brings her back", async () => {
    await render();
    await until(() => !!button(en.break.take));
    expect(host.textContent).not.toContain(en.break.bannerTitle);

    await press(button(en.break.take));
    await until(() => !!button(en.break.confirm));
    expect(document.body.textContent).toContain(en.break.confirmBody.packer);

    await press(button(en.break.confirm));
    await until(() => host.textContent?.includes(en.break.bannerTitle) === true);
    expect(button(en.break.take)).toBeUndefined();

    await press(button(en.break.resume));
    await until(() => !!button(en.break.take));
    expect(host.textContent).not.toContain(en.break.bannerTitle);
  });

  it("keeps the same three messages in every language", async () => {
    const hi = (await import("@/locales/hi-IN.json")).default;
    const mr = (await import("@/locales/mr-IN.json")).default;
    expect(Object.keys(hi.break.confirmBody)).toEqual(Object.keys(en.break.confirmBody));
    expect(Object.keys(mr.break)).toEqual(Object.keys(en.break));
  });
});
