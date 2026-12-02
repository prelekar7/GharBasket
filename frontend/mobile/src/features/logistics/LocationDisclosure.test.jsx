import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n.js";
import en from "@/locales/en-IN.json";
import { LocationBanner } from "./LocationBanner.jsx";
import { LocationDisclosure } from "./LocationDisclosure.jsx";
import { useLocationPings } from "./location.js";

// The rider's route in the Android app (M7 §3.3, Google Play's prominent disclosure): when the
// location permission is not granted at route start, GharBasket's own sheet comes first; Android's
// prompt only after Continue; Not now keeps the route going without sharing.

const {
  phone,
  locationPermission,
  requestLocationPermission,
  startTracking,
  stopTracking,
  openLocationSettings,
  openExternal,
} = vi.hoisted(() => {
  /** @type {{ permission: "granted" | "prompt" | "denied", answer: "granted" | "prompt" | "denied" }} */
  const phone = { permission: "prompt", answer: "granted" };
  const stopTracking = vi.fn();
  return {
    phone,
    locationPermission: vi.fn(async () => phone.permission),
    requestLocationPermission: vi.fn(async () => phone.answer),
    startTracking: vi.fn(() => stopTracking),
    stopTracking,
    openLocationSettings: vi.fn(async () => {}),
    openExternal: vi.fn(async () => true),
  };
});
vi.mock("@/shared/native/backgroundLocation.js", () => ({
  locationPermission,
  requestLocationPermission,
  startTracking,
  openLocationSettings,
}));
vi.mock("@/shared/native/links.js", () => ({ openExternal }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** What the rider shell (routes/_auth/rider.jsx) and the route screen mount. @param {{ active: boolean }} props */
function RiderShell({ active }) {
  useLocationPings("route-1", active);
  return (
    <>
      <LocationBanner />
      <LocationDisclosure />
    </>
  );
}

/** @type {import("react-dom/client").Root} */
let root;
/** @param {boolean} active */
const render = (active) =>
  act(async () => {
    root.render(<RiderShell active={active} />);
  });

beforeEach(() => {
  phone.permission = "prompt";
  phone.answer = "granted";
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  for (const m of [
    locationPermission,
    requestLocationPermission,
    startTracking,
    stopTracking,
    openLocationSettings,
    openExternal,
  ])
    m.mockClear();
});

const d = en.rider.location.disclosure;
const text = () => document.body.textContent ?? "";
/** @param {string} label */
const button = (label) =>
  /** @type {HTMLButtonElement} */ (
    [...document.querySelectorAll("button")].find((b) => b.textContent === label)
  );
/** @param {HTMLElement} el */
const click = (el) => act(async () => el.click());

// The first render loads the UI kit's sheet, which is slow when the whole suite runs at once.
describe("the location disclosure on the rider's route", { timeout: 30_000 }, () => {
  it("shows Play's disclosure before Android's prompt, which only Continue opens", async () => {
    await render(true);
    expect(text()).toContain(d.lead);
    expect(d.lead).toMatch(
      /^GharBasket collects location data to .+ even when the app is closed or not in use\.$/,
    );
    expect(text()).toContain(d.when);
    expect(text()).toContain(d.who);
    expect(requestLocationPermission).not.toHaveBeenCalled();
    expect(startTracking).not.toHaveBeenCalled();

    await click(button(d.continue));
    expect(requestLocationPermission).toHaveBeenCalledOnce();
    expect(startTracking).toHaveBeenCalledOnce();
    expect(localStorage.getItem("gb-location-disclosure")).toContain('"version":1');
    expect(text()).not.toContain(d.lead);
  });

  it("links the privacy notice", async () => {
    await render(true);
    const link = /** @type {HTMLAnchorElement} */ (
      [...document.querySelectorAll("a")].find((a) => a.textContent === d.privacy)
    );
    expect(link.href).toBe("https://gharbasket.co.in/privacy");
    await click(link);
    expect(openExternal).toHaveBeenCalledWith("https://gharbasket.co.in/privacy");
  });

  it("Not now: no prompt, no tracking, and the banner offers the disclosure again", async () => {
    await render(true);
    await click(button(d.notNow));
    expect(requestLocationPermission).not.toHaveBeenCalled();
    expect(startTracking).not.toHaveBeenCalled();
    expect(text()).toContain(en.rider.location.declined);
    expect(text()).not.toContain(d.lead);

    await click(button(en.rider.location.share));
    expect(text()).toContain(d.lead);
    await click(button(d.continue));
    expect(requestLocationPermission).toHaveBeenCalledOnce();
    expect(startTracking).toHaveBeenCalledOnce();
  });

  it("a refusal after Continue leaves the route going, with Open settings", async () => {
    phone.answer = "denied";
    await render(true);
    await click(button(d.continue));
    expect(startTracking).not.toHaveBeenCalled();
    expect(text()).toContain(en.rider.location.denied);
    await click(button(en.rider.location.openSettings));
    expect(openLocationSettings).toHaveBeenCalledOnce();
  });

  it("does not show when the permission is already granted, and tracks at once", async () => {
    phone.permission = "granted";
    await render(true);
    expect(text()).not.toContain(d.lead);
    expect(startTracking).toHaveBeenCalledOnce();
  });

  it("shows again at the next route start after an earlier acceptance, if not granted", async () => {
    localStorage.setItem(
      "gb-location-disclosure",
      JSON.stringify({ version: 1, at: "2026-11-30T06:00:00.000Z" }),
    );
    await render(true);
    expect(text()).toContain(d.lead);
  });

  it("asks nothing before the route is in progress, and stops when it ends", async () => {
    phone.permission = "granted";
    await render(false);
    expect(locationPermission).not.toHaveBeenCalled();
    await render(true);
    expect(startTracking).toHaveBeenCalledOnce();
    await render(false);
    expect(stopTracking).toHaveBeenCalledOnce();
  });
});
