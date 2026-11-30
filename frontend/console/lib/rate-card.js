import { parseDecimal, toDecimalText } from "./money.js";

/**
 * The hub's partner rate card (M8 section 3.6): what each kind of partner earns per unit. `GET /v1/hubs/{id}/partner-rates`
 * answers the rate in force today for each kind, then rates scheduled for later; `PUT` (admin) upserts dated rows. Money is
 * integer paise; the form reads rupees as text and never touches a float.
 * @typedef {"kitchen" | "captain" | "rider" | "packer"} Kind
 * @typedef {{ kind: Kind, basis: string, amount_paise: number, valid_from: string }} Rate
 */

/** One basis per kind in v1 (M8 §3.6), named as staff say it. @type {Record<Kind, { basis: string, label: string, per: string }>} */
export const KINDS = {
  kitchen: { basis: "tiffin_portion", label: "Kitchen partner", per: "per tiffin portion" },
  captain: { basis: "bag_delivered", label: "Society Captain", per: "per bag delivered" },
  rider: { basis: "dispatched_order", label: "Rider", per: "per order dispatched" },
  packer: { basis: "packed_order", label: "Packer", per: "per order packed" },
};

/** @type {Kind[]} */
export const KIND_ORDER = ["kitchen", "captain", "rider", "packer"];

/**
 * What the card shows: per kind the rate in force (the newest `valid_from` not after today) and any rate scheduled later.
 * @param {Rate[]} rates the API's list
 * @param {string} today IST date
 * @returns {{ kind: Kind, current: Rate | null, scheduled: Rate[] }[]}
 */
export function cardRows(rates, today) {
  return KIND_ORDER.map((kind) => {
    const mine = rates
      .filter((r) => r.kind === kind)
      .toSorted((a, b) => a.valid_from.localeCompare(b.valid_from));
    return {
      kind,
      current: mine.findLast((r) => r.valid_from <= today) ?? null,
      scheduled: mine.filter((r) => r.valid_from > today),
    };
  });
}

/** The rupee text of an amount in an input: 600 → "6", 650 → "6.5". @param {number} paise */
export const rupeeText = (paise) => toDecimalText(paise, 2);

/**
 * The rows to PUT: only the kinds whose amount was changed, each with its kind's basis. A blank or malformed amount is an
 * error for that kind; the date must be today or later.
 * @param {{ kind: Kind, current: Rate | null }[]} rows
 * @param {Record<Kind, string>} typed rupees as typed
 * @param {string} validFrom IST date
 * @param {string} today IST date
 * @returns {{ rates: Rate[], errors: Record<string, string> }}
 */
export function ratesToSave(rows, typed, validFrom, today) {
  /** @type {Record<string, string>} */
  const errors = {};
  /** @type {Rate[]} */
  const rates = [];
  for (const { kind, current } of rows) {
    const paise = parseDecimal(typed[kind] ?? "", 2);
    if (paise == null || paise > 1_000_000) {
      errors[kind] = "Enter rupees, for example 6 or 6.50 (at most 10,000)";
      continue;
    }
    if (paise !== current?.amount_paise) {
      rates.push({ kind, basis: KINDS[kind].basis, amount_paise: paise, valid_from: validFrom });
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(validFrom) || validFrom < today)
    errors.valid_from = "Pick today or a later date";
  else if (rates.length === 0 && Object.keys(errors).length === 0)
    errors.form = "Change at least one rate first";
  return { rates, errors };
}
