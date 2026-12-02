import { describe, expect, it, vi } from "vitest";
import {
  acceptDisclosure,
  acceptedDisclosure,
  afterCheck,
  checkBeforeTracking,
  DISCLOSURE_VERSION,
  rememberAcceptance,
} from "./disclosure.js";

// Google Play: the prominent disclosure comes before Android's location prompt, every time the
// permission is not granted at route start; the acceptance is a record, not a pass.

describe("afterCheck (the phase after checking the permission)", () => {
  it("tracks when allowed, whatever came before", () => {
    for (const phase of /** @type {const} */ (["idle", "disclose", "declined", "denied"]))
      expect(afterCheck(phase, "granted")).toBe("tracking");
  });

  it("shows the disclosure when not allowed at route start", () => {
    expect(afterCheck("idle", "prompt")).toBe("disclose");
    expect(afterCheck("idle", "denied")).toBe("disclose");
    // The permission was taken back during the route (the rider was tracking).
    expect(afterCheck("tracking", "prompt")).toBe("disclose");
  });

  it("does not show it again during the route after Not now or a refusal", () => {
    expect(afterCheck("declined", "prompt")).toBe("declined");
    expect(afterCheck("denied", "denied")).toBe("denied");
  });
});

describe("checkBeforeTracking", () => {
  it("only checks: it never asks Android", async () => {
    const check = vi.fn(async () => /** @type {const} */ ("prompt"));
    expect(await checkBeforeTracking("idle", { check })).toBe("disclose");
    expect(check).toHaveBeenCalledOnce();
  });

  it("re-shows the disclosure even after an earlier acceptance, if the permission is not granted", async () => {
    rememberAcceptance(localStorage, new Date("2026-11-30T06:00:00Z"));
    expect(acceptedDisclosure()).not.toBeNull();
    expect(await checkBeforeTracking("idle", { check: async () => "prompt" })).toBe("disclose");
  });
});

describe("acceptDisclosure (Continue)", () => {
  it("records the acceptance first, then asks Android", async () => {
    /** @type {string[]} */
    const order = [];
    const storage = {
      setItem: vi.fn((/** @type {string} */ k, /** @type {string} */ v) => {
        order.push("remember");
        localStorage.setItem(k, v);
      }),
    };
    const request = vi.fn(async () => {
      order.push("request");
      return /** @type {const} */ ("granted");
    });
    const now = () => new Date("2026-12-01T05:30:00Z");
    expect(
      await acceptDisclosure({
        request,
        storage: /** @type {Storage} */ (/** @type {unknown} */ (storage)),
        now,
      }),
    ).toBe("tracking");
    expect(order).toEqual(["remember", "request"]);
    expect(acceptedDisclosure()).toEqual({
      version: DISCLOSURE_VERSION,
      at: "2026-12-01T05:30:00.000Z",
    });
  });

  it("is denied when Android refuses or will not ask again", async () => {
    expect(await acceptDisclosure({ request: async () => "denied" })).toBe("denied");
    expect(await acceptDisclosure({ request: async () => "prompt" })).toBe("denied");
  });

  it("still asks when the phone's storage is blocked", async () => {
    const storage = /** @type {Storage} */ (
      /** @type {unknown} */ ({
        setItem: () => {
          throw new Error("blocked");
        },
      })
    );
    const request = vi.fn(async () => /** @type {const} */ ("granted"));
    expect(await acceptDisclosure({ request, storage })).toBe("tracking");
    expect(request).toHaveBeenCalledOnce();
  });
});

describe("acceptedDisclosure", () => {
  it("is null before any acceptance, for another wording, or for unreadable storage", () => {
    expect(acceptedDisclosure()).toBeNull();
    localStorage.setItem(
      "gb-location-disclosure",
      JSON.stringify({ version: DISCLOSURE_VERSION - 1, at: "2026-11-01T00:00:00Z" }),
    );
    expect(acceptedDisclosure()).toBeNull();
    localStorage.setItem("gb-location-disclosure", "{not json");
    expect(acceptedDisclosure()).toBeNull();
  });
});
