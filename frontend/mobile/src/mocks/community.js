// M9 community mocks (docs/modules/M9-community.md §3.1): societies, unlock counts, delivery days
// and society requests in the real shapes, plus impact (§3.7). Referrals follow §3.3. Ids are the UUIDs of the dev database's seeded societies.
import { HttpResponse, http } from "msw";
import { caller, isNewUser } from "./handlers.js";
import { myImpact } from "./kindness.js";

/** @typedef {"prospect" | "unlocking" | "live" | "paused"} SocietyStatus */
/** @typedef {{ id: string, label: string, start: string, end: string }} Slot */
/** @typedef {{ id: string, slug: string, name: string, area: string, status: SocietyStatus, distance_m: number, unlock: { joined: number, threshold: number }, towers: { id: string, label: string }[], flats: number | null, captain: { display_name: string, photo_url: string | null } | null, days: number[] }} Society */

/** The morning slot every mock society is served in (weekday 0 = Monday). @type {Slot} */
const MORNING = {
  id: "0199a000-0000-7000-8000-00000000c001",
  label: "Morning 8-10",
  start: "08:00:00",
  end: "10:00:00",
};

/** @type {Society[]} */
const SOCIETIES = [
  {
    id: "0199a000-0000-7000-8000-00000000b001",
    slug: "sunrise-towers-kharghar",
    name: "Sunrise Towers",
    area: "Sector 20, Kharghar",
    status: "live",
    distance_m: 400,
    unlock: { joined: 20, threshold: 20 },
    towers: [
      { id: "a", label: "A wing" },
      { id: "b", label: "B wing" },
      { id: "c", label: "C wing" },
    ],
    flats: 240,
    captain: { display_name: "Meena tai", photo_url: null },
    days: [1, 4, 6], // Tue, Fri, Sun
  },
  {
    id: "0199a000-0000-7000-8000-00000000b002",
    slug: "green-valley-heights-kharghar",
    name: "Green Valley Heights",
    area: "Sector 35, Kharghar",
    status: "unlocking",
    distance_m: 1100,
    unlock: { joined: 19, threshold: 25 },
    towers: [
      { id: "a", label: "A wing" },
      { id: "b", label: "B wing" },
    ],
    flats: 160,
    captain: null,
    days: [1, 4], // once 25 homes have joined: Tue and Fri (design Core-S4)
  },
  {
    id: "0199a000-0000-7000-8000-00000000b003",
    slug: "shree-ganesh-chs-kharghar",
    name: "Shree Ganesh CHS",
    area: "Sector 12, Kharghar",
    status: "unlocking",
    distance_m: 1900,
    unlock: { joined: 6, threshold: 15 },
    towers: [{ id: "main", label: "Main building" }],
    flats: 90,
    captain: null,
    days: [1],
  },
  {
    id: "0199a000-0000-7000-8000-00000000b004",
    slug: "panchavati-residency-kamothe",
    name: "Panchavati Residency",
    area: "Sector 7, Kamothe",
    status: "prospect",
    distance_m: 6200,
    unlock: { joined: 0, threshold: 20 },
    towers: [{ id: "main", label: "Main building" }],
    flats: null,
    captain: null,
    days: [],
  },
];

/** Finds a society by its UUID or its slug (the app links by id; the slug stays for old links). @param {string} idOrSlug */
const find = (idOrSlug) => SOCIETIES.find((s) => s.id === idOrSlug || s.slug === idOrSlug);

/** Hindi for the words the server would localise; society names stay as people write them. */
const HI = /** @type {Record<string, string>} */ ({
  "Sector 20, Kharghar": "सेक्टर 20, खारघर",
  "Sector 35, Kharghar": "सेक्टर 35, खारघर",
  "Sector 12, Kharghar": "सेक्टर 12, खारघर",
  "Sector 7, Kamothe": "सेक्टर 7, कामोठे",
  "A wing": "A विंग",
  "B wing": "B विंग",
  "C wing": "C विंग",
  "Main building": "मुख्य बिल्डिंग",
  "Meena tai": "मीना ताई",
  "Asha tai": "आशा ताई",
  "Morning 8-10": "सुबह 8-10",
});
/** The caller's words for a label (Accept-Language), like the M3 mocks. */
const word = (/** @type {Request} */ r) => {
  const hi = (r.headers.get("accept-language") ?? "").startsWith("hi");
  return (/** @type {string} */ w) => (hi ? (HI[w] ?? w) : w);
};

/** SocietySummary: never any captain data, not even for residents. */
const summary = (/** @type {Society} */ s, /** @type {Request} */ r) => ({
  id: s.id,
  slug: s.slug,
  name: s.name,
  area: word(r)(s.area),
  status: s.status,
  distance_m: s.distance_m,
});

const problem = (
  /** @type {number} */ status,
  /** @type {string} */ code,
  /** @type {string} */ title,
  /** @type {Record<string, unknown>} */ extra = {},
  /** @type {Record<string, string>} */ headers = {},
) =>
  HttpResponse.json(
    { type: "about:blank", title, status, code, ...extra },
    { status, headers: { "content-type": "application/problem+json", ...headers } },
  );
const noSociety = () => problem(404, "community.society_not_found", "Society not found");

/** Society requests sent today by key, for replays and the daily limit (mock only). */
const REQUESTS_KEY = "gb-mock-society-requests";
const REQUESTS_PER_DAY = 5;

/** M9 §3.3 referrals: the caller's own code, and the one code they claimed (mock only, kept per phone). */
const REFERRALS_KEY = "gb-mock-referrals";
export const MY_CODE = "K7Q2XD";
/** Codes the mock knows: another household's (works), one whose owner is in the caller's household (self), and one past its window (closed). */
const CODES = { M4N8PQ: "ok", H0M3AA: "self", OLD14D: "closed" };
const REFEREE_POINTS = 250;

/** @returns {Record<string, { key: string, code: string, id: string, joined_on: string }>} */
const claims = () => JSON.parse(localStorage.getItem(REFERRALS_KEY) ?? "{}");

/** Which phone is asking; a signed-out call is 401 like every /v1 route. */
const asker = (/** @type {Request} */ r) => caller(r);

export const communityHandlers = [
  // GET /v1/referrals (M9 §3.3): my code, the link of my society with `?ref=`, rewards, the
  // neighbours who joined (none in the mock, which has no second user) and whether I was referred.
  http.get("*/v1/referrals", ({ request }) => {
    const phone = asker(request);
    if (!phone) return problem(401, "auth.invalid_token", "Your session has expired.");
    const society = SOCIETIES[0];
    const link = !isNewUser(phone)
      ? `https://gharbasket.co.in/s/${society.slug}?ref=${MY_CODE}`
      : null;
    const mine = claims()[phone];
    const hi = (request.headers.get("accept-language") ?? "").startsWith("hi");
    return HttpResponse.json(
      {
        code: MY_CODE,
        link,
        share_text: hi
          ? `GharBasket से हफ़्ते का खाना प्लान करें। मेरा कोड ${MY_CODE}: ${link ?? ""}`
          : `Plan your week’s food with GharBasket. Use my code ${MY_CODE}: ${link ?? ""}`,
        rewards: { referrer_points: 250, referee_points: REFEREE_POINTS, monthly_cap: 10 },
        summary: { joined: 3, converted: 2, points_earned: 500 },
        referred_by: mine ? { status: "joined", points: null } : null,
        items: [
          {
            id: "0199a000-0000-7000-8000-00000000f003",
            status: "joined",
            joined_on: "2026-11-24",
            converted_on: null,
            points: null,
          },
          {
            id: "0199a000-0000-7000-8000-00000000f002",
            status: "converted",
            joined_on: "2026-11-10",
            converted_on: "2026-11-16",
            points: 250,
          },
          {
            id: "0199a000-0000-7000-8000-00000000f001",
            status: "converted",
            joined_on: "2026-10-30",
            converted_on: "2026-11-04",
            points: 250,
          },
        ],
      },
      { headers: { "cache-control": "no-store" } },
    );
  }),

  // POST /v1/referrals { code } (Idempotency-Key required): the neighbour's claim. Refusals in the
  // spec's order: household_required 422, unknown 404, self 422, already_referred 409, window 409.
  http.post("*/v1/referrals", async ({ request }) => {
    const phone = asker(request);
    if (!phone) return problem(401, "auth.invalid_token", "Your session has expired.");
    const key = request.headers.get("idempotency-key");
    if (!key)
      return problem(400, "request.idempotency_key_required", "Idempotency-Key header is required");
    const body = /** @type {any} */ (await request.json().catch(() => null));
    const code = typeof body?.code === "string" ? body.code.trim().toUpperCase() : "";
    if (!code || code.length > 16 || Object.keys(body).some((k) => k !== "code"))
      return problem(422, "request.invalid", "Unprocessable Content", {
        errors: [{ loc: ["body", "code"], message: "Invalid code", type: "value_error" }],
      });
    const saved = claims();
    if (saved[phone]?.key === key && saved[phone].code === code)
      return HttpResponse.json(
        {
          id: saved[phone].id,
          status: "joined",
          referee_points: REFEREE_POINTS,
          converts_on: "first_delivered_box",
        },
        { status: 201 },
      );
    if (isNewUser(phone))
      return problem(422, "community.household_required", "Set up your home first");
    const kind = code === MY_CODE ? "self" : /** @type {Record<string, string>} */ (CODES)[code];
    if (!kind) return problem(404, "community.referral_code_unknown", "No one has this code");
    if (kind === "self") return problem(422, "community.referral_self", "That is your own code");
    if (saved[phone])
      return problem(409, "community.already_referred", "You already claimed a code");
    if (kind === "closed")
      return problem(409, "community.referral_window_closed", "The 14 days have passed");
    const id = crypto.randomUUID();
    saved[phone] = { key, code, id, joined_on: new Date().toISOString().slice(0, 10) };
    localStorage.setItem(REFERRALS_KEY, JSON.stringify(saved));
    return HttpResponse.json(
      { id, status: "joined", referee_points: REFEREE_POINTS, converts_on: "first_delivered_box" },
      { status: 201 },
    );
  }),

  // GET /v1/impact?scope=me|society (M9 §3.7). Society numbers are k-anonymous: null until at
  // least 5 households of the society have contributed. The mock does not check residency (403).
  http.get("*/v1/impact", ({ request }) => {
    const url = new URL(request.url);
    if (url.searchParams.get("scope") === "me") {
      const phone = caller(request);
      if (!phone) return problem(401, "auth.invalid_token", "Sign in again");
      return HttpResponse.json(myImpact(phone));
    }
    // A society's numbers are all time only (a month would let a held-back month be worked out).
    if ((url.searchParams.get("period") ?? "all") !== "all")
      return problem(422, "request.invalid", "Unprocessable Content");
    const id = url.searchParams.get("society_id") ?? "";
    if (!id) return problem(422, "request.invalid", "Give the society_id of the society.");
    const found = find(id);
    if (!found) return noSociety();
    const society = found;
    const live = society.status === "live";
    const homes = live ? 50 : society.unlock.joined;
    return HttpResponse.json({
      scope: "society",
      society_id: id,
      period: "all",
      as_of: new Date().toISOString(),
      homes_joined: homes >= 5 ? homes : null,
      items_donated: live ? 18 : null,
      kg_donated: live ? 9.5 : null,
      meals_donated: live ? 7 : null,
      contributors: live ? "5+" : "under_5",
      hub: {
        food_saved_kg: live ? 420.5 : 0,
        meals_served: live ? 31 : 0,
        partners_earned_paise: live ? 1240000 : null,
        partners: live ? "5+" : "under_5",
      },
    });
  }),

  // ?q= filters by name or area; ?near=lat,lng sorts by distance (the mock is already sorted).
  // ?slug= is the exact lookup for /join?s= (M9 §3.1, #549): the society with that slug in any
  // status, 0 or 1 items, compared lowercased; with ?q= or ?cursor=, empty or over 80 characters, 422.
  http.get("*/v1/societies", ({ request }) => {
    const params = new URL(request.url).searchParams;
    const slug = params.get("slug");
    if (slug !== null) {
      if (!slug || slug.length > 80 || params.has("q") || params.has("cursor"))
        return problem(422, "request.invalid", "slug is used alone, 1 to 80 characters.");
      const items = SOCIETIES.filter((s) => s.slug === slug.toLowerCase()).map((s) =>
        summary(s, request),
      );
      return HttpResponse.json({ items, next_cursor: null });
    }
    const q = params.get("q")?.trim().toLowerCase() ?? "";
    const items = SOCIETIES.filter(
      (s) => !q || `${s.name} ${s.area}`.toLowerCase().includes(q),
    ).map((s) => summary(s, request));
    return HttpResponse.json({ items, next_cursor: null });
  }),

  // SocietyOut: towers, flats and, for a resident, the captain's display name (never a flat or phone).
  http.get("*/v1/societies/:id", ({ request, params }) => {
    const found = find(String(params.id));
    if (!found) return noSociety();
    const s = found;
    const w = word(request);
    return HttpResponse.json({
      ...summary(s, request),
      towers: s.towers.map((tw) => ({ ...tw, label: w(tw.label) })),
      flats: s.flats,
      captain: s.captain && { ...s.captain, display_name: w(s.captain.display_name) },
    });
  }),

  http.get("*/v1/societies/:id/unlock", ({ params }) => {
    const found = find(String(params.id));
    if (!found) return noSociety();
    const s = found;
    return HttpResponse.json({ society_id: s.id, status: s.status, ...s.unlock });
  }),

  // Weekday 0 = Monday, in one slot; a society with no days yet answers an empty list.
  http.get("*/v1/societies/:id/delivery-days", ({ request, params }) => {
    const found = find(String(params.id));
    if (!found) return noSociety();
    const w = word(request);
    return HttpResponse.json({
      items: found.days.map((weekday) => ({
        weekday,
        slot: { ...MORNING, label: w(MORNING.label) },
      })),
    });
  }),

  // POST /v1/society-requests (Idempotency-Key required): name 2 to 120 characters, area and
  // location null when not given, at most five a day. The same key replays the same answer.
  http.post("*/v1/society-requests", async ({ request }) => {
    const key = request.headers.get("idempotency-key");
    if (!key)
      return problem(400, "request.idempotency_key_required", "Idempotency-Key header is required");
    const body = /** @type {any} */ (await request.json().catch(() => null));
    const errors = [];
    const known = new Set(["name", "area", "location", "note"]);
    for (const k of Object.keys(body ?? {}))
      if (!known.has(k))
        errors.push({
          loc: ["body", k],
          message: "Extra inputs are not permitted",
          type: "extra_forbidden",
        });
    const name = typeof body?.name === "string" ? body.name : "";
    if (name.length < 2 || name.length > 120)
      errors.push({
        loc: ["body", "name"],
        message: "String should have at least 2 characters",
        type: "string_too_short",
      });
    if (body?.area != null && (typeof body.area !== "string" || body.area.length > 120))
      errors.push({
        loc: ["body", "area"],
        message: "Input should be a valid string of up to 120 characters",
        type: "string_type",
      });
    const at = body?.location;
    if (at != null && !(at.lat >= 6 && at.lat <= 37 && at.lng >= 68 && at.lng <= 98))
      errors.push({
        loc: ["body", "location"],
        message: "Input should be a place in India",
        type: "value_error",
      });
    if (errors.length) return problem(422, "request.invalid", "Unprocessable Content", { errors });
    const saved = JSON.parse(localStorage.getItem(REQUESTS_KEY) ?? "{}");
    const text = JSON.stringify(body);
    const before = saved[key];
    if (before) {
      return before.body === text
        ? HttpResponse.json(before.out, { status: 201 })
        : problem(
            422,
            "request.idempotency_mismatch",
            "That key was used with a different request",
          );
    }
    const today = new Date().toISOString().slice(0, 10);
    if (
      Object.values(saved).filter((r) => r.out.created_at.startsWith(today)).length >=
      REQUESTS_PER_DAY
    )
      return problem(
        429,
        "community.request_rate_limited",
        "Too many requests today",
        {},
        { "retry-after": "86400" },
      );
    const out = {
      id: crypto.randomUUID(),
      status: "received",
      created_at: new Date().toISOString(),
    };
    saved[key] = { body: text, out };
    localStorage.setItem(REQUESTS_KEY, JSON.stringify(saved));
    return HttpResponse.json(out, { status: 201 });
  }),
];
