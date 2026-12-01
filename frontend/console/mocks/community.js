// Community mocks (M9 section 3.4 and the NGOs of 3.5), as the frozen contract has them: point rates, donation
// drives, the hub's donation verification queue and NGOs (offers and hand-offs are in handoffs.js). Ids are uuids, lists are
// `{ items, next_cursor }`, creating POSTs need an Idempotency-Key, roles and hub grants are checked, and the
// problem codes are the spec's. Seeded story: Tue 6 Oct 2026, Kharghar hub, the Diwali drive (2x) running,
// Arjun back from the return leg with two donations.
//
// `version` on a drive or NGO is the ETag of their PATCH (M9 §3.4 and §3.5 as built): If-Match is required (428) and checked
// (412 request.version_mismatch), and a PATCH that changes something bumps it.
import { HttpResponse, http } from "msw";
import { countProblem, donationPoints } from "../lib/kindness.js";
import { checkIfMatch } from "./hubops.js";
import { HUBS, KHARGHAR_HUB_ID, visibleHubs } from "./hubs.js";
import { NGO_ID, SOCIETY_ID } from "./ids.js";
import { fieldError, idempotent, mockStore, mockUuid, problem, roleOf } from "./util.js";

/** The story's "today", so drive states do not depend on the machine's clock. */
export const TODAY = "2026-10-06";
export const NOW = "2026-10-06T11:10:00+05:30";

/** @typedef {"admin" | "hub_manager" | "franchise_owner" | "ngo_coordinator" | "catalog_editor"} Role */
/** @typedef {import("../lib/kindness.js").PointRate} PointRate */
/**
 * @typedef {{ id: string, name: string }} NgoCard
 * @typedef {{ id: string, code: string, name: string, description: string | null, scope: "platform" | "hub" | "society",
 *   hub_id: string | null, society_id: string | null, codes: string[], multiplier: number, starts_on: string,
 *   ends_on: string, cancelled: boolean, ngo: NgoCard | null, goal_items: number | null,
 *   progress: { pledged: number, verified: number }, version: number,
 *   i18n?: { name: Record<string, string>, description: Record<string, string> | null } }} Drive
 * @typedef {{ id: string, name: string, kind: "food_bank" | "shelter" | "school" | "other", hub_ids: string[],
 *   accepts: ("items" | "food" | "meals")[], registration_ref: string | null, verified: boolean,
 *   status: "active" | "paused", note: string | null, coordinator: { name: string, phone_e164: string } | null,
 *   version: number }} Ngo
 * @typedef {{ code: string, unit: "kg" | "each", qty: number, counted: number | null, points: number | null }} DonationItem
 * @typedef {{ id: string, status: "scheduled" | "picked_up" | "verified" | "rejected" | "handed_over" | "cancelled",
 *   items: DonationItem[], photos: number, drive: { id: string, name: string, multiplier: number } | null,
 *   pickup_on: string, estimated_points: number, points_awarded: number | null,
 *   reject_reason: string | null, cancel_reason: string | null, ngo: { name: string } | null,
 *   timeline: { status: string, at: string }[], created_at: string,
 *   household_id: string, society: { id: string, name: string }, tower: string, flat: string,
 *   picked_up_by: { name: string } | null, picked_up_on: string | null }} Donation
 */

/** @type {PointRate[]} */
const RATES = [
  { code: "clothes", label: "Clothes", unit: "kg", points: 40, max_qty: 15 },
  { code: "utensils", label: "Utensils", unit: "kg", points: 30, max_qty: 10 },
  { code: "school_bag", label: "School bags", unit: "each", points: 50, max_qty: 5 },
  { code: "books", label: "Books", unit: "each", points: 10, max_qty: 30 },
  { code: "toys", label: "Toys", unit: "each", points: 15, max_qty: 10 },
];
const ALL_CODES = RATES.map((r) => r.code);

/** The label of a rate in the app languages, as the API stores it (the GET answers the request's language only). */
const LABELS = /** @type {Record<string, Record<string, string>>} */ ({
  clothes: { hi: "कपड़े", mr: "कपडे" },
  utensils: { hi: "बर्तन", mr: "भांडी" },
  school_bag: { hi: "स्कूल बैग", mr: "शाळेच्या बॅग" },
  books: { hi: "किताबें", mr: "पुस्तके" },
  toys: { hi: "खिलौने", mr: "खेळणी" },
});
const labelOf = (/** @type {Request} */ request, /** @type {PointRate} */ r) => {
  const lang = (request.headers.get("accept-language") ?? "en").slice(0, 2);
  return { ...r, label: LABELS[r.code]?.[lang] ?? r.label };
};

/** A small grey square that stands in for a donation photo behind its 5-minute link. */
const PHOTO = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#ddd"/><text x="120" y="86" text-anchor="middle" font-size="14" fill="#666">photo</text></svg>',
)}`;
export const photoUrls = (/** @type {number} */ n) =>
  Array.from({ length: n }, () => ({ url: PHOTO, expires_at: "2026-10-06T11:15:00+05:30" }));

const NGO1 = { id: NGO_ID.first, name: "Partner NGO 1" };
const DIWALI = { id: mockUuid("b900", 1), name: "Diwali drive", multiplier: 2 };
const SUNRISE = { id: SOCIETY_ID["sunrise-towers"], name: "Sunrise Towers" };
const KRISHNA = { id: SOCIETY_ID["krishna-kunj"], name: "Krishna Kunj" };

/** @returns {Drive[]} */
const seedDrives = () => [
  {
    id: DIWALI.id,
    code: "diwali-2026",
    name: "Diwali drive",
    description: "Clothes, books, toys, school bags, utensils",
    scope: "platform",
    hub_id: null,
    society_id: null,
    codes: ALL_CODES,
    multiplier: 2,
    starts_on: "2026-10-01",
    ends_on: "2026-10-31",
    cancelled: false,
    ngo: NGO1,
    goal_items: 200,
    progress: { pledged: 40, verified: 31 },
    version: 1,
    i18n: {
      name: { en: "Diwali drive", hi: "दिवाली अभियान", mr: "दिवाळी मोहीम" },
      description: {
        en: "Clothes, books, toys, school bags, utensils",
        hi: "कपड़े, किताबें, खिलौने, स्कूल बैग, बर्तन",
        mr: "कपडे, पुस्तके, खेळणी, शाळेच्या बॅग, भांडी",
      },
    },
  },
  {
    id: mockUuid("b900", 2),
    code: "back-to-school-2026",
    name: "Back to school",
    description: "Notebooks, school bags and stationery",
    scope: "platform",
    hub_id: null,
    society_id: null,
    codes: ["school_bag", "books"],
    multiplier: 1.5,
    starts_on: "2026-06-10",
    ends_on: "2026-06-30",
    cancelled: false,
    ngo: null,
    goal_items: null,
    progress: { pledged: 64, verified: 58 },
    version: 1,
  },
];

/** @returns {Ngo[]} */
const seedNgos = () => [
  {
    id: NGO_ID.first,
    name: "Partner NGO 1",
    kind: "food_bank",
    hub_ids: [KHARGHAR_HUB_ID],
    accepts: ["items", "food", "meals"],
    registration_ref: "DARPAN MH/2019/0123456",
    verified: true,
    status: "active",
    note: "Name to be confirmed",
    coordinator: { name: "Asha Fernandes", phone_e164: "+919820000011" },
    version: 1,
  },
  {
    id: NGO_ID.second,
    name: "Partner NGO 2",
    kind: "other",
    hub_ids: [KHARGHAR_HUB_ID],
    accepts: ["items"],
    registration_ref: null,
    verified: false,
    status: "active",
    note: "Being identified",
    coordinator: null,
    version: 1,
  },
];

/**
 * @param {number} n
 * @param {string} status
 * @param {Partial<Donation> & Pick<Donation, "items" | "society" | "tower" | "flat" | "pickup_on">} d
 * @returns {Donation}
 */
const donation = (n, status, d) => ({
  id: mockUuid("ba00", n),
  status: /** @type {Donation["status"]} */ (status),
  photos: 2,
  drive: DIWALI,
  estimated_points: 0,
  points_awarded: null,
  reject_reason: null,
  cancel_reason: null,
  ngo: null,
  timeline: [
    { status: "scheduled", at: "2026-10-03T19:40:00+05:30" },
    { status: "picked_up", at: `${d.pickup_on}T09:05:00+05:30` },
  ],
  created_at: "2026-10-03T19:40:00+05:30",
  household_id: mockUuid("bd00", n),
  picked_up_by: { name: "Arjun Pawar" },
  picked_up_on: d.pickup_on,
  ...d,
});

/** @returns {Donation[]} */
const seedDonations = () => [
  donation(1, "picked_up", {
    society: SUNRISE,
    tower: "Wing C",
    flat: "807",
    pickup_on: "2026-10-06",
    items: [
      { code: "toys", unit: "each", qty: 4, counted: null, points: null },
      { code: "books", unit: "each", qty: 6, counted: null, points: null },
    ],
    estimated_points: 240,
  }),
  donation(2, "picked_up", {
    society: KRISHNA,
    tower: "Wing A",
    flat: "101",
    photos: 1,
    pickup_on: "2026-10-06",
    items: [{ code: "books", unit: "each", qty: 12, counted: null, points: null }],
    estimated_points: 240,
  }),
  donation(3, "verified", {
    society: SUNRISE,
    tower: "Wing B",
    flat: "402",
    pickup_on: "2026-09-29",
    items: [
      { code: "school_bag", unit: "each", qty: 1, counted: 1, points: 100 },
      { code: "clothes", unit: "kg", qty: 3, counted: 3, points: 240 },
    ],
    estimated_points: 340,
    points_awarded: 340,
  }),
  donation(4, "scheduled", {
    society: KRISHNA,
    tower: "Wing A",
    flat: "304",
    pickup_on: "2026-10-08",
    picked_up_on: null,
    picked_up_by: null,
    timeline: [{ status: "scheduled", at: "2026-10-05T20:10:00+05:30" }],
    items: [{ code: "clothes", unit: "kg", qty: 2, counted: null, points: null }],
    estimated_points: 160,
  }),
];

export const communityStore = () =>
  mockStore("community", () => ({
    drives: seedDrives(),
    ngos: seedNgos(),
    donations: seedDonations(),
  }));

/**
 * Who may call, as a problem or null. 401 signed out, 403 `auth.forbidden` for any other role.
 * @param {Request} request
 * @param {Role[]} roles
 */
export function need(request, roles) {
  const role = roleOf(request);
  if (!role) return problem(401, "auth.unauthenticated", "Sign in again");
  return roles.includes(role) ? null : problem(403, "auth.forbidden", "You cannot do this");
}

/** A hub manager works in their own hub; admins in any. @param {Request} request @param {string | null} hubId */
export function hubDenied(request, hubId) {
  if (!hubId) return null;
  if (!HUBS.some((h) => h.id === hubId))
    return problem(404, "hub_ops.hub_not_found", "No such hub");
  return visibleHubs(request).some((h) => h.id === hubId)
    ? null
    : problem(403, "auth.forbidden", "You do not have access to this hub");
}

/** The cursor page of the contract. @template T @param {T[]} items */
export const page = (items) => HttpResponse.json({ items, next_cursor: null });

/** `state` is computed from the dates in IST, except `cancelled`. @param {Drive} d @param {string} [lang] */
function driveOut(d, lang = "en") {
  const { cancelled, i18n, ...rest } = d;
  const state = cancelled
    ? "cancelled"
    : d.ends_on < TODAY
      ? "ended"
      : d.starts_on > TODAY
        ? "upcoming"
        : "running";
  // Names are kept in three languages (M9 §3.4); the API answers in the request's language, English when it has none.
  return {
    ...rest,
    name: i18n?.name[lang] ?? rest.name,
    description: i18n ? (i18n.description?.[lang] ?? null) : rest.description,
    state,
  };
}

/** @param {unknown} v */
const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** @param {Donation} d @returns {Donation} */
const donationOut = (d) => ({ ...d });

/** What the hub sees of a donation in its queue: the donor's place, never a name or phone. @param {Donation} d */
const queueOut = (d) => ({ ...donationOut(d), photo_urls: photoUrls(d.photos) });

/** The request's `Accept-Language`, one of en, hi, mr. @param {Request} request */
const languageOf = (request) => {
  const lang = (request.headers.get("accept-language") ?? "en").slice(0, 2);
  return ["hi", "mr"].includes(lang) ? lang : "en";
};

/** A drive's texts in three languages; one made without translations has its English everywhere. @param {Drive} d */
const i18nOf = (d) => ({
  name: { en: d.name, hi: d.name, mr: d.name },
  description: d.description ? { en: d.description, hi: d.description, mr: d.description } : null,
});

const NGO_KINDS = ["food_bank", "shelter", "school", "other"];
const REJECT_REASONS = ["unusable", "not_accepted", "unsafe", "other"];

export const communityHandlers = [
  // GET /v1/point-rates (any signed-in user)
  http.get("*/v1/point-rates", ({ request }) =>
    roleOf(request)
      ? HttpResponse.json({ items: RATES.map((r) => labelOf(request, r)) })
      : problem(401, "auth.unauthenticated", "Sign in again"),
  ),

  // PUT /v1/admin/point-rates/{code} (admin): { points 1..1000, max_qty, label: { en, hi, mr } }; applies to donations
  // verified from now on. max_qty is whole pieces, or kilograms in halves. 404 community.item_code_unknown.
  http.put("*/v1/admin/point-rates/:code", async ({ request, params }) => {
    const denied = need(request, ["admin"]);
    if (denied) return denied;
    const rate = RATES.find((r) => r.code === params.code);
    if (!rate) return problem(404, "community.item_code_unknown", "No such item category");
    const body = /** @type {any} */ (await request.json().catch(() => null));
    const errors = [];
    if (!Number.isInteger(body?.points) || body.points < 1 || body.points > 1000)
      errors.push(fieldError("points", "1 to 1000", "value_error"));
    const qty = Number(body?.max_qty);
    if (!(qty > 0 && qty <= 100 && Number.isInteger(qty * (rate.unit === "kg" ? 2 : 1))))
      errors.push(
        fieldError("max_qty", "Whole pieces, or kg in 0.5 steps, up to 100", "value_error"),
      );
    for (const lang of ["en", "hi", "mr"])
      if (!String(body?.label?.[lang] ?? "").trim())
        errors.push(fieldError(lang, "Give the name in every language", "missing"));
    if (errors.length) return problem(422, "request.invalid", "Check the form", { errors });
    Object.assign(rate, { points: body.points, max_qty: qty, label: String(body.label.en).trim() });
    LABELS[rate.code] = { hi: body.label.hi.trim(), mr: body.label.mr.trim() };
    return HttpResponse.json(labelOf(request, rate));
  }),

  // GET /v1/drives?state= : default running and upcoming; staff may ask for any state
  http.get("*/v1/drives", ({ request }) => {
    const denied = need(request, ["admin", "hub_manager", "franchise_owner", "ngo_coordinator"]);
    if (denied) return denied;
    const state = new URL(request.url).searchParams.get("state");
    const items = communityStore()
      .drives.map((d) => driveOut(d, languageOf(request)))
      .filter((d) => (state ? d.state === state : d.state === "running" || d.state === "upcoming"))
      .sort((a, b) => b.starts_on.localeCompare(a.starts_on));
    return page(items);
  }),

  // POST /v1/admin/drives (Idempotency-Key; a hub manager only for their hub or a society in it)
  http.post("*/v1/admin/drives", ({ request }) => {
    const denied = need(request, ["admin", "hub_manager"]);
    if (denied) return denied;
    return idempotent(request, (body) => {
      if (
        roleOf(request) === "hub_manager" &&
        (body?.scope === "platform" || body?.hub_id !== KHARGHAR_HUB_ID)
      ) {
        return problem(403, "auth.forbidden", "A hub manager can start drives for their own hub");
      }
      const errors = [];
      const text = (/** @type {any} */ v) => String(v?.en ?? "").trim();
      if (!text(body?.name)) errors.push(fieldError("name", "Give the drive a name", "missing"));
      if (!String(body?.code ?? "").trim())
        errors.push(fieldError("code", "A code is needed", "missing"));
      if (!isDate(body?.starts_on))
        errors.push(fieldError("starts_on", "Pick a start date", "missing"));
      if (!isDate(body?.ends_on)) errors.push(fieldError("ends_on", "Pick an end date", "missing"));
      const mult = Number(body?.multiplier);
      if (!(mult >= 1 && mult <= 3 && Number.isInteger(mult * 10)))
        errors.push(fieldError("multiplier", "1.0 to 3.0, one decimal"));
      if (!["platform", "hub", "society"].includes(body?.scope))
        errors.push(fieldError("scope", "Pick who the drive is for"));
      const codes = Array.isArray(body?.codes) ? body.codes : [];
      if (codes.length === 0 || codes.some((/** @type {string} */ c) => !ALL_CODES.includes(c)))
        errors.push(fieldError("codes", "Pick known item categories", "value_error"));
      if (errors.length) return problem(422, "request.invalid", "Check the form", { errors });
      if (body.ends_on < body.starts_on || body.starts_on < TODAY) {
        return problem(422, "community.drive_dates_invalid", "Check the dates of the drive", {
          errors: [
            fieldError(body.ends_on < body.starts_on ? "ends_on" : "starts_on", "Pick valid dates"),
          ],
        });
      }
      const s = communityStore();
      const ngo = s.ngos.find((n) => n.id === body.ngo_id);
      /** @type {Drive} */
      const drive = {
        id: mockUuid("b900", s.drives.length + 1),
        code: body.code,
        name: text(body.name),
        description: text(body.description) || null,
        scope: body.scope,
        hub_id: body.hub_id ?? null,
        society_id: body.society_id ?? null,
        codes,
        multiplier: mult,
        starts_on: body.starts_on,
        ends_on: body.ends_on,
        cancelled: false,
        ngo: ngo ? { id: ngo.id, name: ngo.name } : null,
        goal_items: body.goal_items ?? null,
        progress: { pledged: 0, verified: 0 },
        version: 1,
      };
      s.drives.unshift(drive);
      return HttpResponse.json(driveOut(drive), { status: 201 });
    });
  }),

  // GET /v1/ngos?hub_id= : staff of a hub and admins; an NGO coordinator gets their own
  http.get("*/v1/ngos", ({ request }) => {
    const denied = need(request, ["admin", "hub_manager", "ngo_coordinator"]);
    if (denied) return denied;
    const hub = new URL(request.url).searchParams.get("hub_id");
    const bad = hubDenied(request, hub);
    if (bad) return bad;
    const role = roleOf(request);
    return page(
      communityStore().ngos.filter((n) =>
        role === "ngo_coordinator" ? n.id === NGO_ID.first : !hub || n.hub_ids.includes(hub),
      ),
    );
  }),

  // POST /v1/admin/ngos (admin, Idempotency-Key). A coordinator is a role grant (M1), not a field.
  http.post("*/v1/admin/ngos", ({ request }) => {
    const denied = need(request, ["admin"]);
    if (denied) return denied;
    return idempotent(request, (body) => {
      const errors = [];
      if (!String(body?.name ?? "").trim())
        errors.push(fieldError("name", "Give the NGO a name", "missing"));
      if (!NGO_KINDS.includes(body?.kind))
        errors.push(fieldError("kind", "Pick what kind of NGO it is"));
      if (errors.length) return problem(422, "request.invalid", "Check the form", { errors });
      const s = communityStore();
      /** @type {Ngo} */
      const ngo = {
        id: mockUuid("b800", s.ngos.length + 1),
        name: body.name.trim(),
        kind: body.kind,
        hub_ids: body.hub_ids ?? [],
        accepts: body.accepts ?? ["items"],
        registration_ref: String(body.registration_ref ?? "").trim() || null,
        verified: false,
        status: "active",
        note: body.note ?? null,
        coordinator: null,
        version: 1,
      };
      s.ngos.push(ngo);
      return HttpResponse.json(ngo, { status: 201 });
    });
  }),

  // PATCH /v1/admin/ngos/{id} (admin, If-Match = version): any of name, kind, hub_ids, accepts, registration_ref, verified,
  // status, note. A change bumps the version; a PATCH that changes nothing keeps it.
  http.patch("*/v1/admin/ngos/:id", async ({ request, params }) => {
    const denied = need(request, ["admin"]);
    if (denied) return denied;
    const ngo = communityStore().ngos.find((n) => n.id === params.id);
    if (!ngo) return problem(404, "community.ngo_not_found", "No such NGO");
    const stale = checkIfMatch(request, ngo.version);
    if (stale) return stale;
    const body = /** @type {Record<string, any> | null} */ (await request.json().catch(() => null));
    const errors = [];
    if (body?.name !== undefined && !String(body.name ?? "").trim())
      errors.push(fieldError("name", "Give the NGO a name", "string_too_short"));
    if (body?.kind !== undefined && !NGO_KINDS.includes(body.kind))
      errors.push(fieldError("kind", "Pick what kind of NGO it is"));
    if (body?.status !== undefined && !["active", "paused"].includes(body.status))
      errors.push(fieldError("status", "active or paused"));
    if (body?.accepts !== undefined && !(Array.isArray(body.accepts) && body.accepts.length > 0))
      errors.push(fieldError("accepts", "Pick at least one"));
    if (errors.length) return problem(422, "request.invalid", "Check the form", { errors });
    const next = { ...ngo };
    for (const key of [
      "name",
      "kind",
      "hub_ids",
      "accepts",
      "registration_ref",
      "verified",
      "status",
      "note",
    ])
      if (body && key in body && body[key] !== null) Object.assign(next, { [key]: body[key] });
    if (body && "registration_ref" in body) next.registration_ref = body.registration_ref;
    if (body && "note" in body) next.note = body.note;
    if (JSON.stringify(next) !== JSON.stringify(ngo))
      Object.assign(ngo, next, { version: ngo.version + 1 });
    return HttpResponse.json(ngo, { headers: { etag: `"${ngo.version}"` } });
  }),

  // PATCH /v1/admin/drives/{id} (admin, hub manager for a hub or society drive in their hub; If-Match = version): any of
  // starts_on, ends_on, multiplier, goal_items, ngo_id (null removes it), codes, or state: "cancelled". Scope, hub and society
  // stay. A running drive's dates may only be extended; an ended or cancelled drive keeps its dates.
  http.patch("*/v1/admin/drives/:id", async ({ request, params }) => {
    const denied = need(request, ["admin", "hub_manager"]);
    if (denied) return denied;
    const drive = communityStore().drives.find((d) => d.id === params.id);
    const role = roleOf(request);
    if (
      !drive ||
      (role === "hub_manager" && drive.hub_id !== null && drive.hub_id !== KHARGHAR_HUB_ID)
    )
      return problem(404, "community.drive_not_found", "No such drive");
    if (role === "hub_manager" && drive.scope === "platform")
      return problem(403, "auth.forbidden", "A hub manager changes their own hub's drives");
    const stale = checkIfMatch(request, drive.version);
    if (stale) return stale;
    const body = /** @type {Record<string, any> | null} */ (await request.json().catch(() => null));
    const before = driveOut(drive);
    /** @type {Record<string, any>} */
    const next = { ...drive };
    const errors = [];
    if (body?.state !== undefined && body.state !== "cancelled")
      errors.push(fieldError("state", "Only cancelled can be set", "literal_error"));
    if (body?.multiplier !== undefined) {
      const m = Number(body.multiplier);
      if (!(m >= 1 && m <= 3 && Number.isInteger(m * 10)))
        errors.push(fieldError("multiplier", "1.0 to 3.0, one decimal"));
      else next.multiplier = m;
    }
    if (body?.goal_items !== undefined) next.goal_items = body.goal_items;
    const whole = (/** @type {any} */ t, /** @type {number} */ max) =>
      ["en", "hi", "mr"].every((l) => {
        const v = String(t?.[l] ?? "").trim();
        return v.length >= 1 && v.length <= max;
      });
    if (body?.name !== undefined) {
      if (!whole(body.name, 80))
        errors.push(fieldError("name", "Give the name in every language (up to 80)", "missing"));
      else {
        next.name = body.name.en.trim();
        next.i18n = { ...(drive.i18n ?? i18nOf(drive)), name: body.name };
      }
    }
    if (body?.description !== undefined) {
      if (body.description !== null && !whole(body.description, 500))
        errors.push(fieldError("description", "Write it in every language (up to 500)", "missing"));
      else {
        next.description = body.description?.en.trim() ?? null;
        next.i18n = {
          ...(next.i18n ?? drive.i18n ?? i18nOf(drive)),
          description: body.description,
        };
      }
    }
    if (body?.codes !== undefined) next.codes = body.codes;
    if (body?.ngo_id !== undefined) {
      const ngo = communityStore().ngos.find((n) => n.id === body.ngo_id);
      if (body.ngo_id !== null && !ngo)
        return problem(404, "community.ngo_not_found", "No such NGO");
      if (ngo && !ngo.accepts.includes("items"))
        return problem(422, "community.ngo_does_not_accept", "That NGO does not take items");
      next.ngo = ngo ? { id: ngo.id, name: ngo.name } : null;
    }
    const dates = before.state === "running" || before.state === "upcoming";
    for (const field of ["starts_on", "ends_on"]) {
      if (body?.[field] === undefined) continue;
      if (!isDate(body[field])) errors.push(fieldError(field, "Pick a date", "date_parsing"));
      else if (dates) next[field] = body[field];
    }
    if (errors.length) return problem(422, "request.invalid", "Check the form", { errors });
    const started = before.state === "running";
    if (
      next.ends_on < next.starts_on ||
      (started && (next.starts_on !== drive.starts_on || next.ends_on < drive.ends_on)) ||
      (before.state === "upcoming" && next.starts_on < TODAY)
    )
      return problem(422, "community.drive_dates_invalid", "Check the dates of the drive", {
        errors: [fieldError("ends_on", "Pick valid dates")],
      });
    if (body?.state === "cancelled" && before.state !== "ended") next.cancelled = true;
    if (JSON.stringify(next) !== JSON.stringify(drive))
      Object.assign(drive, next, { version: drive.version + 1 });
    return HttpResponse.json(driveOut(drive, languageOf(request)), {
      headers: { etag: `"${drive.version}"` },
    });
  }),

  // GET /v1/admin/donations?hub_id=&status=picked_up : oldest first, with the donor's place and 5-minute photo links
  http.get("*/v1/admin/donations", ({ request }) => {
    const denied = need(request, ["admin", "hub_manager"]);
    if (denied) return denied;
    const q = new URL(request.url).searchParams;
    const bad = hubDenied(request, q.get("hub_id"));
    if (bad) return bad;
    const status = q.get("status");
    const items = communityStore()
      .donations.filter((d) => !status || d.status === status)
      .sort(
        (a, b) =>
          (a.picked_up_on ?? "").localeCompare(b.picked_up_on ?? "") || a.id.localeCompare(b.id),
      );
    return page(items.map(queueOut));
  }),

  // POST /v1/donations/{id}/verify : counted by code; the server decides the points
  http.post("*/v1/donations/:id/verify", ({ request, params }) => {
    const denied = need(request, ["admin", "hub_manager"]);
    if (denied) return denied;
    return idempotent(request, (body) => {
      const d = communityStore().donations.find((x) => x.id === params.id);
      if (!d) return problem(404, "community.donation_not_found", "No such donation");
      if (d.status === "verified" || d.status === "rejected")
        return problem(
          409,
          "community.donation_already_verified",
          "This donation is already done",
          { status: d.status },
        );
      if (d.status !== "picked_up")
        return problem(409, "community.donation_not_picked_up", "It has not been picked up yet");
      /** @type {Record<string, number>} */
      const counted = body?.counted ?? {};
      const errors = [];
      for (const [code, qty] of Object.entries(counted)) {
        const rate = RATES.find((r) => r.code === code);
        if (!rate) return problem(422, "community.item_code_unknown", "Unknown item category");
        if (countProblem(rate, Number(qty)))
          errors.push(fieldError(["counted", code], countProblem(rate, Number(qty)) ?? ""));
      }
      if (errors.length)
        return problem(422, "community.donation_qty_invalid", "Check the counted quantities", {
          errors,
        });
      if (!Object.values(counted).some((q) => Number(q) > 0))
        return problem(
          422,
          "community.nothing_counted",
          "Nothing was counted; reject the donation instead",
        );
      const drive = d.drive ? communityStore().drives.find((x) => x.id === d.drive?.id) : null;
      const points = donationPoints(counted, RATES, drive ?? null);
      for (const [code, qty] of Object.entries(counted)) {
        const line = d.items.find((i) => i.code === code);
        if (line) {
          line.counted = Number(qty);
          line.points = points.lines[code];
        } else {
          const rate = /** @type {PointRate} */ (RATES.find((r) => r.code === code));
          d.items.push({
            code,
            unit: rate.unit,
            qty: 0,
            counted: Number(qty),
            points: points.lines[code],
          });
        }
      }
      d.status = "verified";
      d.points_awarded = points.total;
      d.timeline.push({ status: "verified", at: NOW });
      return HttpResponse.json(donationOut(d));
    });
  }),

  // POST /v1/donations/{id}/reject : earns nothing, the items are not returned
  http.post("*/v1/donations/:id/reject", ({ request, params }) => {
    const denied = need(request, ["admin", "hub_manager"]);
    if (denied) return denied;
    return idempotent(request, (body) => {
      const d = communityStore().donations.find((x) => x.id === params.id);
      if (!d) return problem(404, "community.donation_not_found", "No such donation");
      if (d.status === "verified" || d.status === "rejected")
        return problem(
          409,
          "community.donation_already_verified",
          "This donation is already done",
          { status: d.status },
        );
      if (d.status !== "picked_up")
        return problem(409, "community.donation_not_picked_up", "It has not been picked up yet");
      if (!REJECT_REASONS.includes(body?.reason))
        return problem(422, "request.invalid", "Pick a reason", {
          errors: [fieldError("reason", "Pick a reason")],
        });
      d.status = "rejected";
      d.reject_reason = body.reason;
      d.timeline.push({ status: "rejected", at: NOW });
      return HttpResponse.json(donationOut(d));
    });
  }),
];
