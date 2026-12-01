import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n.js";
import en from "@/locales/en-IN.json";
import { DoorPhoto } from "./DoorPhoto.jsx";

// M7 §3.5: a delivery proven with a photo shows the household its own door photo, read through a
// 5-minute link. A link that ran out is fetched again once; then a short line, never a broken image.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const LINK = "https://files.example/proof/1?sig=a";
const FRESH = "https://files.example/proof/1?sig=b";

/** @type {HTMLDivElement} */
let host;
/** @type {import("react-dom/client").Root | undefined} */
let root;
/** @type {QueryClient} */
let client;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  host.remove();
});

/** @param {import("./tracking.js").Delivery["proof"]} proof */
async function show(proof) {
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <DoorPhoto orderId="o1" proof={proof} />
      </QueryClientProvider>,
    );
  });
}
const img = () => host.querySelector("img");
const fail = () => act(async () => void img()?.dispatchEvent(new Event("error")));

describe("the door photo on the tracking screen", () => {
  it("shows the photo, lazy and described, with the time it was taken", async () => {
    await show({ kind: "photo", at: "2026-10-06T04:00:00Z", photo_url: LINK });
    expect(img()?.getAttribute("src")).toBe(LINK);
    expect(img()?.getAttribute("loading")).toBe("lazy");
    expect(img()?.getAttribute("alt")).toBe(en.track.photoTitle);
    expect(host.textContent).toContain(en.track.photoTitle);
    expect(host.textContent).toContain("Taken at 9:30");
  });

  it("says so when the link is missing (storage down), without an image", async () => {
    await show({ kind: "photo", at: "2026-10-06T04:00:00Z", photo_url: null });
    expect(img()).toBeNull();
    expect(host.textContent).toContain(en.track.photoGone);
  });

  it("shows nothing for a scan, a code or no proof", async () => {
    await show({ kind: "scan", at: "2026-10-06T04:00:00Z", photo_url: null });
    expect(host.textContent).toBe("");
    await show({ kind: "otp", at: "2026-10-06T04:00:00Z", photo_url: null });
    expect(host.textContent).toBe("");
    await show(null);
    expect(host.textContent).toBe("");
  });

  it("fetches the delivery again once when the link has run out, and shows the fresh photo", async () => {
    const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    await show({ kind: "photo", at: "2026-10-06T04:00:00Z", photo_url: LINK });
    await fail();
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["delivery", "o1"] });
    expect(img()).toBeNull();

    await act(async () => {
      root?.render(
        <QueryClientProvider client={client}>
          <DoorPhoto
            orderId="o1"
            proof={{ kind: "photo", at: "2026-10-06T04:00:00Z", photo_url: FRESH }}
          />
        </QueryClientProvider>,
      );
    });
    expect(img()?.getAttribute("src")).toBe(FRESH);
    expect(host.textContent).not.toContain(en.track.photoGone);
  });

  it("gives up with a short line when the fresh link fails too (no endless refetching)", async () => {
    const invalidate = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    await show({ kind: "photo", at: "2026-10-06T04:00:00Z", photo_url: LINK });
    await fail();
    await act(async () => {
      root?.render(
        <QueryClientProvider client={client}>
          <DoorPhoto
            orderId="o1"
            proof={{ kind: "photo", at: "2026-10-06T04:00:00Z", photo_url: FRESH }}
          />
        </QueryClientProvider>,
      );
    });
    await fail();
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(img()).toBeNull();
    expect(host.textContent).toContain(en.track.photoGone);
  });
});
