import assert from "node:assert/strict";
import { test } from "node:test";
import { cardRows, KIND_ORDER, KINDS, ratesToSave, rupeeText } from "./rate-card.js";

/** @type {import("./rate-card.js").Rate[]} */
const RATES = [
  { kind: "kitchen", basis: "tiffin_portion", amount_paise: 6000, valid_from: "2026-10-09" },
  { kind: "captain", basis: "bag_delivered", amount_paise: 600, valid_from: "2026-10-09" },
  { kind: "captain", basis: "bag_delivered", amount_paise: 700, valid_from: "2026-12-01" },
  { kind: "rider", basis: "dispatched_order", amount_paise: 800, valid_from: "2026-10-09" },
];
const TODAY = "2026-11-30";

test("the card shows the rate in force and what is scheduled, kind by kind", () => {
  const rows = cardRows(RATES, TODAY);
  assert.deepEqual(
    rows.map((r) => r.kind),
    KIND_ORDER,
  );
  assert.equal(rows[1].current?.amount_paise, 600);
  assert.deepEqual(
    rows[1].scheduled.map((r) => [r.amount_paise, r.valid_from]),
    [[700, "2026-12-01"]],
  );
  assert.equal(rows[3].current, null, "a kind the API did not send has no rate to show");
});

test("only changed rates are saved, in paise, each with its kind's basis", () => {
  const rows = cardRows(RATES, TODAY);
  const typed = { kitchen: "60", captain: "6.5", rider: "8", packer: "4" };
  const { rates, errors } = ratesToSave(rows, typed, "2026-12-01", TODAY);
  assert.deepEqual(errors, {});
  assert.deepEqual(rates, [
    { kind: "captain", basis: "bag_delivered", amount_paise: 650, valid_from: "2026-12-01" },
    { kind: "packer", basis: "packed_order", amount_paise: 400, valid_from: "2026-12-01" },
  ]);
  assert.equal(KINDS.packer.basis, "packed_order");
});

test("a malformed amount, a past date and no change are each refused with words", () => {
  const rows = cardRows(RATES, TODAY);
  const same = { kitchen: "60", captain: "6", rider: "8", packer: "" };
  assert.match(ratesToSave(rows, same, TODAY, TODAY).errors.packer, /Enter rupees/);
  assert.match(
    ratesToSave(rows, { ...same, packer: "1.234" }, TODAY, TODAY).errors.packer,
    /Enter rupees/,
  );
  assert.match(
    ratesToSave(rows, { ...same, packer: "10001" }, TODAY, TODAY).errors.packer,
    /at most/,
  );
  assert.equal(
    ratesToSave(rows, { ...same, packer: "4" }, "2026-11-29", TODAY).errors.valid_from,
    "Pick today or a later date",
  );
  assert.equal(
    ratesToSave(rows, { ...same, packer: "0" }, TODAY, TODAY).rates[0].amount_paise,
    0,
    "a rate of 0 is allowed: it posts nothing",
  );
  const full = [
    ...RATES,
    { kind: "packer", basis: "packed_order", amount_paise: 400, valid_from: "2026-10-09" },
  ];
  const unchanged = { kitchen: "60", captain: "6", rider: "8", packer: "4" };
  assert.equal(
    ratesToSave(cardRows(/** @type {any} */ (full), TODAY), unchanged, TODAY, TODAY).errors.form,
    "Change at least one rate first",
  );
  assert.equal(rupeeText(650), "6.5");
  assert.equal(rupeeText(600), "6");
});
