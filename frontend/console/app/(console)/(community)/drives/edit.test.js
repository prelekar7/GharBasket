import assert from "node:assert/strict";
import { test } from "node:test";
import { canEditDrive, drivePatch, ngoPatch, rateBody } from "./edit.js";

const LABEL = { en: "Clothes", hi: "कपड़े", mr: "कपडे" };

test("a rate's points and cap are read as text and kept as numbers, with the name in all three languages", () => {
  const ok = rateBody({ points: "45", max_qty: "12.5", label: LABEL }, "kg");
  assert.deepEqual(ok.body, { points: 45, max_qty: 12.5, label: LABEL });
  assert.equal(rateBody({ points: "10", max_qty: "3", label: LABEL }, "each").body?.max_qty, 3);
});

test("a rate refuses points outside 1 to 1000, a cap off the half-kilo or piece step and a missing name", () => {
  const bad = rateBody({ points: "0", max_qty: "2.3", label: { ...LABEL, hi: " " } }, "kg");
  assert.equal(bad.body, null);
  assert.deepEqual(Object.keys(bad.errors).sort(), ["label_hi", "max_qty", "points"]);
  assert.match(
    rateBody({ points: "5", max_qty: "2.5", label: LABEL }, "each").errors.max_qty,
    /whole/,
  );
  assert.ok(rateBody({ points: "1001", max_qty: "5", label: LABEL }, "kg").errors.points);
  assert.ok(rateBody({ points: "5", max_qty: "", label: LABEL }, "kg").errors.max_qty);
});

const NGO = {
  name: "Annapurna",
  kind: "food_bank",
  registration_ref: "DARPAN MH/1",
  note: null,
  status: "active",
  verified: false,
  accepts: ["items", "food"],
};
const NGO_FORM = {
  name: "Annapurna",
  kind: "food_bank",
  registration_ref: "DARPAN MH/1",
  note: "",
  status: "active",
  verified: false,
  accepts: ["food", "items"],
};

test("an NGO sends only what changed, and nothing at all when nothing did", () => {
  assert.deepEqual(ngoPatch(NGO, NGO_FORM).patch, {});
  assert.deepEqual(
    ngoPatch(NGO, { ...NGO_FORM, verified: true, status: "paused", note: " Checked on site " })
      .patch,
    { verified: true, status: "paused", note: "Checked on site" },
  );
  assert.deepEqual(ngoPatch(NGO, { ...NGO_FORM, registration_ref: "  " }).patch, {
    registration_ref: null,
  });
  assert.deepEqual(ngoPatch(NGO, { ...NGO_FORM, accepts: ["meals"] }).patch, {
    accepts: ["meals"],
  });
});

test("an NGO needs a name and at least one thing it takes", () => {
  const res = ngoPatch(NGO, { ...NGO_FORM, name: " ", accepts: [] });
  assert.equal(res.patch, null);
  assert.deepEqual(Object.keys(res.errors).sort(), ["accepts", "name"]);
});

const TODAY = "2026-10-06";
const RUNNING = {
  state: "running",
  starts_on: "2026-10-01",
  ends_on: "2026-10-31",
  multiplier: 2,
  goal_items: 200,
  ngo: { id: "n1" },
  texts: {
    name: { en: "Diwali drive", hi: "दिवाली अभियान", mr: "दिवाळी मोहीम" },
    description: { en: "Clothes", hi: "कपड़े", mr: "कपडे" },
  },
};
const FORM = {
  name: { en: "Diwali drive", hi: "दिवाली अभियान", mr: "दिवाळी मोहीम" },
  description: { en: "Clothes", hi: "कपड़े", mr: "कपडे" },
  starts_on: "2026-10-01",
  ends_on: "2026-10-31",
  multiplier: "2",
  goal_items: "200",
  ngo_id: "n1",
};

test("a drive sends only what changed; the multiplier goes out as a number with one decimal", () => {
  assert.deepEqual(drivePatch(RUNNING, FORM, TODAY).patch, {});
  assert.deepEqual(
    drivePatch(
      RUNNING,
      { ...FORM, ends_on: "2026-11-05", multiplier: "2.5", goal_items: "", ngo_id: "" },
      TODAY,
    ).patch,
    { ends_on: "2026-11-05", multiplier: 2.5, goal_items: null, ngo_id: null },
  );
});

test("a running drive can only be extended and keeps its start; an upcoming one may move but not into the past", () => {
  assert.equal(
    drivePatch(RUNNING, { ...FORM, ends_on: "2026-10-20" }, TODAY).errors.ends_on,
    "A running drive can only be extended",
  );
  assert.equal(
    drivePatch(RUNNING, { ...FORM, starts_on: "2026-10-03" }, TODAY).patch?.starts_on,
    undefined,
    "the start of a running drive is not sent",
  );
  const upcoming = {
    ...RUNNING,
    state: "upcoming",
    starts_on: "2026-10-20",
    ends_on: "2026-10-31",
  };
  const form = { ...FORM, starts_on: "2026-10-22", ends_on: "2026-11-02" };
  assert.deepEqual(drivePatch(upcoming, form, TODAY).patch, {
    starts_on: "2026-10-22",
    ends_on: "2026-11-02",
  });
  assert.ok(drivePatch(upcoming, { ...form, starts_on: "2026-10-01" }, TODAY).errors.starts_on);
  assert.ok(drivePatch(upcoming, { ...form, ends_on: "2026-10-21" }, TODAY).errors.ends_on);
});

test("a drive refuses a multiplier outside 1 to 3 and a goal that is not a count", () => {
  const res = drivePatch(RUNNING, { ...FORM, multiplier: "3.5", goal_items: "-4" }, TODAY);
  assert.deepEqual(Object.keys(res.errors).sort(), ["goal_items", "multiplier"]);
});

test("admins change any live drive, hub managers only a hub's or society's, and nobody changes history", () => {
  const live = (/** @type {string} */ scope, state = "running") => ({ scope, state });
  assert.equal(canEditDrive("admin", live("platform")), true);
  assert.equal(canEditDrive("hub_manager", live("platform")), false);
  assert.equal(canEditDrive("hub_manager", live("hub", "upcoming")), true);
  assert.equal(canEditDrive("admin", live("hub", "ended")), false);
  assert.equal(canEditDrive("admin", live("hub", "cancelled")), false);
  assert.equal(canEditDrive("franchise_owner", live("hub")), false);
  assert.equal(canEditDrive(null, live("hub")), false);
});

test("the name goes out in all three languages when one changed, and not at all otherwise", () => {
  const renamed = { ...FORM, name: { ...FORM.name, hi: "दीपावली अभियान" } };
  assert.deepEqual(drivePatch(RUNNING, renamed, TODAY).patch, {
    name: { en: "Diwali drive", hi: "दीपावली अभियान", mr: "दिवाळी मोहीम" },
  });
  const res = drivePatch(RUNNING, { ...FORM, name: { ...FORM.name, mr: " " } }, TODAY);
  assert.equal(res.patch, null);
  assert.ok(res.errors.name_mr);
  assert.ok(
    drivePatch(RUNNING, { ...FORM, name: { ...FORM.name, en: "x".repeat(81) } }, TODAY).errors
      .name_en,
  );
});

test("a description is all three languages or null: blank everywhere clears it, blank in some is refused", () => {
  const blank = { en: "", hi: "", mr: "" };
  assert.deepEqual(drivePatch(RUNNING, { ...FORM, description: blank }, TODAY).patch, {
    description: null,
  });
  const none = { ...RUNNING, texts: { ...RUNNING.texts, description: null } };
  assert.deepEqual(
    drivePatch(none, { ...FORM, description: blank }, TODAY).patch,
    {},
    "null stays null",
  );
  assert.deepEqual(
    drivePatch(none, { ...FORM, description: { en: "A", hi: "B", mr: "C" } }, TODAY).patch,
    { description: { en: "A", hi: "B", mr: "C" } },
  );
  const partial = drivePatch(RUNNING, { ...FORM, description: { ...blank, en: "Clothes" } }, TODAY);
  assert.equal(partial.patch, null);
  assert.deepEqual(Object.keys(partial.errors).sort(), ["description_hi", "description_mr"]);
  assert.ok(
    drivePatch(
      RUNNING,
      { ...FORM, description: { ...FORM.description, en: "x".repeat(501) } },
      TODAY,
    ).errors.description_en,
  );
});
