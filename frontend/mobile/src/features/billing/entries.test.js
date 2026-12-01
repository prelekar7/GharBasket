import { describe, expect, it } from "vitest";
import en from "@/locales/en-IN.json";
import hi from "@/locales/hi-IN.json";
import mr from "@/locales/mr-IN.json";
import { entryLabel } from "./entries.js";

/** A fake `t` that returns the key, so the test checks which words are chosen. @param {string} key */
const t = /** @type {any} */ ((/** @type {string} */ key) => key);
/** @param {Partial<import("./queries.js").Entry>} e @returns {import("./queries.js").Entry} */
const entry = (e) =>
  /** @type {any} */ ({ at: "2026-11-29T12:00:00Z", amount_paise: -220000, ...e });

describe("wallet entry words", () => {
  it("names the cut-over that cleared the test money, not a generic wallet entry", () => {
    expect(entryLabel(t, entry({ kind: "test_mode_closed" }), "en-IN")).toBe(
      "wallet.entry.test_mode_closed",
    );
    for (const lang of [en, hi, mr]) expect(lang.wallet.entry.test_mode_closed).toContain("{date}");
  });

  it("still gives a kind the app doesn't know a generic label", () => {
    expect(entryLabel(t, entry({ kind: /** @type {any} */ ("something_new") }), "en-IN")).toBe(
      "wallet.entry.generic",
    );
  });
});
