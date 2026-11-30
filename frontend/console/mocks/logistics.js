// Logistics mocks: the real M7 contract (docs/modules/M7-logistics.md §3.1 to §3.4) for the console's Vehicles, Routes and
// Deliveries pages. Nothing in M7 is built yet, so these follow the spec text: paths, fields, status codes and problem codes.
//   GET  /v1/hubs/{id}/vehicles?active=&kind=              { items: [Vehicle] }, by label                    (§3.1)
//   POST /v1/hubs/{id}/vehicles                            201 Vehicle; Idempotency-Key                      (§3.1)
//   PATCH /v1/vehicles/{id}                                200 Vehicle; If-Match; any field and `active`      (§3.1)
//   PATCH /v1/routes/{id} { rider_user_id?, vehicle_id? }  200 RouteDetail; If-Match; before start only      (§3.3)
//   PATCH /v1/stops/{id} { rider_mode }                    200 Stop; If-Match: the route's version            (§3.4)
//   GET  /v1/hubs/{id}/route-plans?date=&kind=             { items: [RoutePlan without routes] }, newest first (§3.2)
//   `kind` is box or tiffin (§3.7) on the plan and route lists, on the solve and on a route; no kind lists both. Today's
//   lunch tiffin route: Lata tai's kitchen, then Sunrise Towers and Krishna Kunj, on TW-3 with no rider yet.
//   POST /v1/hubs/{id}/route-plans { date, kind }          202 RoutePlan (queued); 409 logistics.solve_running  (§3.2)
//   GET  /v1/route-plans/{id}                              RoutePlan with routes; a queued plan moves on as it is polled
//   POST /v1/route-plans/{id}/publish { accept_problems? } 200 RoutePlan (published); 409 plan_has_problems       (§3.2)
//   GET  /v1/hubs/{id}/routes?date=&kind=&status=          { items: [RouteSummary] }, by depart, label          (§3.3)
//   GET  /v1/routes/{id}                                   RouteDetail, ETag = version                          (§3.3)
//   GET  /v1/routes/{id}/live                              text/event-stream: a `snapshot` event first           (§3.3)
//   GET  /v1/hubs/{id}/deliveries?date=&status=&cursor=    Page[Delivery], the exceptions board                  (§3.4)
//   POST /v1/deliveries/{order_id}/resolve                 hub manager triage: redeliver or refund               (§3.4)
// The story is today in Kharghar: van EV-1 with rider Arjun Pawar is out; Sunrise Towers (gate 2, 3 crates, 46 bags,
// captain Meena tai) was handed over at 8:07, Krishna Kunj (1 crate, 12 bags) is next. Tomorrow's plan is solved and waits
// to be published. Coordinates are made up around Kharghar. The spec has no field for the hub's location or the flat of a
// delivery; the console reads the hub from GET /v1/hubs/{id} and names societies from GET /v1/societies.
import { HttpResponse, http } from "msw";
import { deny, istDay } from "./adminShared.js";
import { KHARGHAR_HUB_ID } from "./hubs.js";
import { SLOT_ID, SOCIETY_ID } from "./ids.js";
import { PARTNER_ID } from "./partner-ids.js";
import { fieldError, idempotent, mockStore, mockUuid, problem } from "./util.js";

const HUB_ID = KHARGHAR_HUB_ID;
const READERS = ["admin", "hub_manager", "franchise_owner"];
const WRITERS = ["admin", "hub_manager"];
/** Arjun Pawar's user id, the rider the partner mock verifies. */
const ARJUN = { user_id: mockUuid("b310", 2), name: "Arjun Pawar" };
/** The hub's second rider (partner 6 in the partner mock), free for tomorrow's second van. */
const SUNIL = { user_id: mockUuid("b310", 6), name: "Sunil Gaikwad" };
const RIDERS = [ARJUN, SUNIL];

const today = () => istDay(0, 0, 0).slice(0, 10);
const tomorrow = () => istDay(1, 0, 0).slice(0, 10);
/** @param {string} date @param {string} hhmm */
const at = (date, hhmm) => `${date}T${hhmm}:00+05:30`;

const PLACES = {
  sunrise: { id: SOCIETY_ID["sunrise-towers"], name: "Sunrise Towers", lat: 19.052, lng: 73.078 },
  krishna: { id: SOCIETY_ID["krishna-kunj"], name: "Krishna Kunj", lat: 19.009, lng: 73.105 },
  ganesh: {
    id: SOCIETY_ID["shree-ganesh-chs"],
    name: "Shree Ganesh CHS",
    lat: 19.024,
    lng: 73.058,
  },
  panchavati: {
    id: SOCIETY_ID["panchavati-residency"],
    name: "Panchavati Residency",
    lat: 19.041,
    lng: 73.092,
  },
};
const MORNING = { id: SLOT_ID.am, label: "8 to 10 AM", start: "08:00", end: "10:00" };
const LUNCH = { id: mockUuid("b201", 1), label: "12:30 to 1:30 PM", start: "12:30", end: "13:30" };
/** Lata tai's kitchen, the one kitchen of the lunch route (the rider sees her address, so does the hub). */
const KITCHEN = {
  partner_id: PARTNER_ID.lata,
  display_name: "Lata tai",
  area: "Sector 20, Kharghar",
  address: "B-1103, Sunrise Towers, Sector 20, Kharghar",
  lat: 19.047,
  lng: 73.071,
};

// ---- Vehicles (§3.1) ------------------------------------------------------------------------------------------------

/** @typedef {"cargo_3w" | "two_wheeler"} VehicleKind */
/**
 * @typedef {{ id: string, hub_id: string, label: string, kind: VehicleKind, registration: string | null,
 *   capacity_kg: number, capacity_crates: number, capacity_tiffins: number,
 *   default_rider: { user_id: string, name: string } | null, active: boolean, version: number, created_at: string }} Vehicle
 */
const DEFAULTS = /** @type {const} */ ({
  cargo_3w: { capacity_kg: 400, capacity_crates: 24, capacity_tiffins: 0 },
  two_wheeler: { capacity_kg: 40, capacity_crates: 0, capacity_tiffins: 30 },
});

const vehicles = () =>
  mockStore("logistics-vehicles-v2", () => {
    /** @type {Vehicle[]} */
    const list = [
      {
        id: mockUuid("b400", 1),
        hub_id: HUB_ID,
        label: "EV-1",
        kind: "cargo_3w",
        registration: "MH46AB1234",
        ...DEFAULTS.cargo_3w,
        default_rider: ARJUN,
        active: true,
        version: 1,
        created_at: istDay(-30, 9, 0),
      },
      {
        id: mockUuid("b400", 2),
        hub_id: HUB_ID,
        label: "EV-2",
        kind: "cargo_3w",
        registration: "MH46CD7310",
        capacity_kg: 350,
        capacity_crates: 20,
        capacity_tiffins: 0,
        default_rider: null,
        active: true,
        version: 1,
        created_at: istDay(-30, 9, 5),
      },
      {
        id: mockUuid("b400", 3),
        hub_id: HUB_ID,
        label: "TW-1",
        kind: "two_wheeler",
        registration: null,
        ...DEFAULTS.two_wheeler,
        default_rider: null,
        active: false,
        version: 2,
        created_at: istDay(-20, 9, 0),
      },
      {
        id: mockUuid("b400", 4),
        hub_id: HUB_ID,
        label: "TW-3",
        kind: "two_wheeler",
        registration: "MH46EF2208",
        ...DEFAULTS.two_wheeler,
        default_rider: null,
        active: true,
        version: 1,
        created_at: istDay(-10, 9, 0),
      },
    ];
    return list;
  });

// ---- Route plans, routes and stops (§3.2, §3.3) ---------------------------------------------------------------------

/** @typedef {"pending" | "arrived" | "handed_over" | "skipped"} StopStatus */
/**
 * A tiffin route's stop (§3.7) has `portions`, and is the kitchen's (`kitchen: true`, no `place`) or a drop at a society;
 * `bags` is then its number of tiffins.
 * @typedef {{ id: string, seq: number, place?: keyof typeof PLACES, kitchen?: boolean, portions?: number, eta: string,
 *   status: StopStatus, crates: number, bags: number, captain: string | null, arrived_at: string | null,
 *   handed_over_at: string | null, eta_now: string | null, riderMode?: boolean }} StopRec
 * @typedef {{ id: string, plan_id: string, kind?: "box" | "tiffin", trip: number, status: "draft" | "published" | "in_progress" | "completed" | "cancelled",
 *   vehicle_label: string, rider: { user_id: string, name: string } | null, depart: string, return_by: string, km: number,
 *   stops: StopRec[], started_at: string | null, completed_at: string | null, version: number }} RouteRec
 * @typedef {{ id: string, delivery_date: string, kind?: "box" | "tiffin", status: "queued" | "solving" | "solved" | "published" | "failed" | "superseded",
 *   trigger: "job" | "manual", source: "ml" | "fallback_previous" | "fallback_nearest" | "nearest" | null,
 *   problems: string[], created_at: string, published_at: string | null, routes: RouteRec[] }} PlanRec
 */

/**
 * @param {number} n @param {number} seq @param {keyof typeof PLACES | undefined} place @param {string} eta
 * @param {number} crates @param {number} bags @param {Partial<StopRec>} [rest]
 * @returns {StopRec}
 */
const stop = (n, seq, place, eta, crates, bags, rest = {}) => ({
  id: mockUuid("b430", n),
  seq,
  place,
  eta,
  status: "pending",
  crates,
  bags,
  captain: place === "krishna" ? null : "Meena tai",
  arrived_at: null,
  handed_over_at: null,
  eta_now: null,
  ...rest,
});

const plans = () =>
  mockStore("logistics-plans", () => {
    const d0 = today();
    const d1 = tomorrow();
    /** @type {PlanRec[]} */
    const list = [
      {
        id: mockUuid("b410", 1),
        delivery_date: d0,
        status: "published",
        trigger: "job",
        source: "ml",
        problems: [],
        created_at: istDay(-1, 23, 15),
        published_at: istDay(-1, 23, 16),
        routes: [
          {
            id: mockUuid("b420", 1),
            plan_id: mockUuid("b410", 1),
            trip: 1,
            status: "in_progress",
            vehicle_label: "EV-1",
            rider: ARJUN,
            depart: "06:30",
            return_by: "11:30",
            km: 18.6,
            started_at: at(d0, "06:32"),
            completed_at: null,
            version: 4,
            stops: [
              stop(1, 1, "sunrise", "08:05", 3, 46, {
                status: "handed_over",
                arrived_at: at(d0, "08:02"),
                handed_over_at: at(d0, "08:07"),
              }),
              stop(2, 2, "krishna", "08:40", 1, 12, { eta_now: "08:47" }),
            ],
          },
        ],
      },
      {
        id: mockUuid("b410", 2),
        delivery_date: d1,
        status: "solved",
        trigger: "job",
        source: "fallback_previous",
        problems: ["van 2: no rider set"],
        created_at: istDay(0, 7, 0),
        published_at: null,
        routes: [
          {
            id: mockUuid("b420", 2),
            plan_id: mockUuid("b410", 2),
            trip: 1,
            status: "draft",
            vehicle_label: "EV-1",
            rider: ARJUN,
            depart: "06:30",
            return_by: "11:30",
            km: 17.9,
            started_at: null,
            completed_at: null,
            version: 1,
            stops: [stop(3, 1, "sunrise", "08:05", 3, 44), stop(4, 2, "krishna", "08:40", 1, 11)],
          },
          {
            id: mockUuid("b420", 3),
            plan_id: mockUuid("b410", 2),
            trip: 1,
            status: "draft",
            vehicle_label: "EV-2",
            rider: null,
            depart: "06:30",
            return_by: "11:30",
            km: 9.4,
            started_at: null,
            completed_at: null,
            version: 1,
            stops: [stop(5, 1, "ganesh", "08:20", 2, 21), stop(6, 2, "panchavati", "08:45", 2, 19)],
          },
        ],
      },
      {
        // Today's lunch tiffins (§3.7), solved at 09:35 and published: Lata tai's kitchen, then two societies. The van's
        // default rider is not set, so the route has no rider yet and the hub manager sets one before it can start.
        id: mockUuid("b410", 3),
        delivery_date: d0,
        kind: "tiffin",
        status: "published",
        trigger: "job",
        source: "nearest",
        problems: [],
        created_at: at(d0, "09:35"),
        published_at: at(d0, "09:35"),
        routes: [
          {
            id: mockUuid("b420", 4),
            plan_id: mockUuid("b410", 3),
            kind: "tiffin",
            trip: 1,
            status: "published",
            vehicle_label: "TW-3",
            rider: null,
            depart: "10:50",
            return_by: "14:30",
            km: 9.8,
            started_at: null,
            completed_at: null,
            version: 1,
            stops: [
              stop(7, 1, undefined, "11:30", 0, 4, { kitchen: true, portions: 6, captain: null }),
              stop(8, 2, "sunrise", "12:40", 0, 3, { portions: 4 }),
              stop(9, 3, "krishna", "12:58", 0, 1, { portions: 2 }),
            ],
          },
        ],
      },
    ];
    return list;
  });

/** @param {RouteRec} r @param {string} date */
const routeSummary = (r, date) => {
  const v = vehicles().find((x) => x.label === r.vehicle_label);
  return {
    id: r.id,
    plan_id: r.plan_id,
    hub_id: HUB_ID,
    delivery_date: date,
    kind: r.kind ?? "box",
    trip: r.trip,
    status: r.status,
    vehicle: { id: v?.id ?? "", label: r.vehicle_label, kind: v?.kind ?? "cargo_3w" },
    rider: r.rider,
    depart: r.depart,
    return_by: r.return_by,
    stops_total: r.stops.length,
    stops_done: r.stops.filter((s) => s.status === "handed_over" || s.status === "skipped").length,
    crates: r.stops.reduce((n, s) => n + s.crates, 0),
    // A tiffin route's tiffins are counted at its kitchens, so a tiffin is not counted again at its drop.
    bags: r.stops.reduce((n, s) => n + (r.kind === "tiffin" && !s.kitchen ? 0 : s.bags), 0),
    km: r.km,
    started_at: r.started_at,
    completed_at: r.completed_at,
    version: r.version,
  };
};

/** @param {StopRec} s */
const stopOut = (s) => {
  const place = s.place && !s.kitchen ? PLACES[s.place] : null;
  const p = place ?? (s.kitchen ? KITCHEN : PLACES.sunrise);
  const portions = s.portions ?? 0;
  const tiffin = s.portions !== undefined;
  return {
    id: s.id,
    seq: s.seq,
    kind: s.kitchen ? "kitchen" : "drop",
    society: place
      ? { id: place.id, name: place.name, location: { lat: p.lat, lng: p.lng } }
      : null,
    slot: s.kitchen ? null : tiffin ? LUNCH : MORNING,
    eta: s.eta,
    late_min: 0,
    eta_now: s.eta_now,
    status: s.status,
    crates: s.crates,
    bags: s.bags,
    redelivery_bags: 0,
    empties_expected: s.place === "sunrise" && !tiffin ? 2 : 0,
    captain: s.captain ? { display_name: s.captain, photo_url: null } : null,
    rider_mode: s.kitchen ? false : !s.captain || !!s.riderMode,
    handover_code: null,
    navigate_url: `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}`,
    arrived_at: s.arrived_at,
    handed_over_at: s.handed_over_at,
    kitchen: s.kitchen
      ? {
          partner_id: KITCHEN.partner_id,
          display_name: KITCHEN.display_name,
          area: KITCHEN.area,
          ready_by: s.eta,
          address: KITCHEN.address,
          location: { lat: KITCHEN.lat, lng: KITCHEN.lng },
        }
      : null,
    portions,
    pickups: null,
    // Read-only here: the tiffins of the stop, one per order (§3.7). Flat labels are the rider's and captain's, not the console's.
    tiffins: tiffin
      ? Array.from({ length: s.bags }, (_, i) => ({
          order_id: mockUuid("b440", s.seq * 100 + i),
          short_code: `T-${String(s.seq * 10 + i).padStart(2, "0")}`,
          portions: i === 0 ? portions - (s.bags - 1) : 1,
          status: "to_collect",
          flat_label: null,
        }))
      : null,
  };
};

/** @param {PlanRec} plan @param {boolean} withRoutes */
function planOut(plan, withRoutes) {
  const solved = plan.status !== "queued" && plan.status !== "solving";
  return {
    id: plan.id,
    hub_id: HUB_ID,
    delivery_date: plan.delivery_date,
    kind: plan.kind ?? "box",
    status: plan.status,
    trigger: plan.trigger,
    source: solved ? plan.source : null,
    distance_source: solved ? (plan.source === "ml" ? "osrm" : "haversine") : null,
    model: solved
      ? plan.source === "ml"
        ? "cvrptw-waves-v0"
        : plan.source === "nearest"
          ? "tiffin-nn-v0"
          : null
      : null,
    summary: solved
      ? {
          stops: plan.routes.reduce((n, r) => n + r.stops.length, 0),
          orders: plan.routes.reduce(
            (n, r) =>
              n + r.stops.reduce((m, s) => m + (r.kind === "tiffin" && !s.kitchen ? 0 : s.bags), 0),
            0,
          ),
          vehicles: new Set(plan.routes.map((r) => r.vehicle_label)).size,
          routes: plan.routes.length,
          km: Math.round(plan.routes.reduce((n, r) => n + r.km, 0) * 10) / 10,
          cost_paise: 412_000,
          on_time: 1,
          late_min: 0,
          problems: plan.problems,
        }
      : null,
    seconds: solved ? 7.9 : null,
    error: null,
    routes: withRoutes ? plan.routes.map((r) => routeSummary(r, plan.delivery_date)) : undefined,
    requested_by:
      plan.trigger === "manual" ? { user_id: mockUuid("b310", 90), name: "Vikram Desai" } : null,
    created_at: plan.created_at,
    published_at: plan.published_at,
  };
}

/** A queued plan moves on each time it is read: queued, then solving, then solved. @param {PlanRec} plan */
function advance(plan) {
  if (plan.status === "queued") plan.status = "solving";
  else if (plan.status === "solving") plan.status = "solved";
}

/**
 * The routes a date shows: those of its newest plan of each kind that is solved or published.
 * @param {string} date @param {"box" | "tiffin" | null} [kind] null: both kinds
 */
function routesOf(date, kind = null) {
  return ["box", "tiffin"]
    .filter((k) => !kind || k === kind)
    .flatMap((k) => {
      const plan = plans()
        .filter(
          (p) =>
            p.delivery_date === date &&
            (p.kind ?? "box") === k &&
            (p.status === "solved" || p.status === "published"),
        )
        .at(-1);
      return plan ? plan.routes : [];
    });
}

/** @param {string} id */
function findRoute(id) {
  for (const plan of plans()) {
    const route = plan.routes.find((x) => x.id === id);
    if (route) return { plan, route };
  }
  return null;
}

/**
 * The edit's optimistic lock (handbook 10): no `If-Match` is 428, one that is not the current version is 412.
 * @param {Request} request @param {number} current
 */
function versionProblem(request, current) {
  const header = request.headers.get("if-match");
  if (header === null) {
    return problem(
      428,
      "request.precondition_required",
      'Send If-Match with the ETag from your last read, e.g. If-Match: "3"',
    );
  }
  return header.replace(/^W\//, "").replaceAll('"', "") === String(current)
    ? null
    : problem(
        412,
        "request.version_mismatch",
        "This changed since you loaded it; reload and retry",
      );
}

/** @param {PlanRec} plan @param {RouteRec} route */
const routeDetail = (plan, route) =>
  HttpResponse.json(
    {
      ...routeSummary(route, plan.delivery_date),
      stops: route.stops.map(stopOut),
      source: plan.source,
      left_behind: [],
    },
    { headers: { etag: `"${route.version}"` } },
  );

// ---- Van position and live stream ------------------------------------------------------------------------------------

const vanState = () => mockStore("logistics-van", () => ({ polls: 0 }));
/** The van leaves Sunrise Towers at 8:07 and drives to Krishna Kunj; every snapshot moves it closer. @param {number} polls */
function vanAt(polls) {
  const t = Math.min(0.55 + polls * 0.04, 0.97);
  const a = PLACES.sunrise;
  const b = PLACES.krishna;
  return {
    at: new Date(Date.parse(at(today(), "08:22")) + polls * 15_000).toISOString(),
    lat: a.lat + (b.lat - a.lat) * t,
    lng: a.lng + (b.lng - a.lng) * t,
    heading: 160,
    age_s: 8,
  };
}

// ---- Deliveries (§3.4) -----------------------------------------------------------------------------------------------

/**
 * @typedef {{ order_id: string, attempt: 1 | 2, delivery_date: string, society_id: string,
 *   status: "scheduled" | "on_route" | "with_captain" | "held" | "delivered" | "undelivered" | "redelivery" | "refunded" | "triage",
 *   reason: string | null, hold_until: string | null, proof: "scan" | "otp" | "photo" | null,
 *   by: "captain" | "rider" | "hub" | "system" | null, at: string | null }} Delivery
 */

/** What each order paid, for the refund bound of a triage decision (not part of the Delivery). */
const paid = () =>
  mockStore("logistics-paid", () => /** @type {Map<string, number>} */ (new Map()));

function buildDeliveries() {
  const d = today();
  /** @type {Delivery[]} */
  const list = [];
  let n = 0;
  /** @param {Partial<Delivery> & { society: keyof typeof PLACES }} row */
  const add = ({ society, ...rest }) => {
    n += 1;
    const order_id = mockUuid("b440", n);
    paid().set(order_id, 60_000 + (n % 5) * 5_000);
    list.push({
      order_id,
      attempt: 1,
      delivery_date: d,
      society_id: PLACES[society].id,
      status: "delivered",
      reason: null,
      hold_until: null,
      proof: "scan",
      by: "captain",
      at: at(d, "08:10"),
      ...rest,
    });
  };
  add({
    society: "sunrise",
    status: "refunded",
    reason: "damaged",
    by: "system",
    proof: null,
    at: at(d, "08:31"),
  });
  add({
    society: "sunrise",
    status: "triage",
    reason: "wrong_address",
    proof: null,
    at: at(d, "08:36"),
  });
  add({
    society: "sunrise",
    status: "held",
    reason: "not_home",
    hold_until: "20:00",
    proof: null,
    at: at(d, "08:44"),
  });
  for (let i = 0; i < 40; i++) {
    const minute = 9 + Math.floor(i * 0.55);
    add({ society: "sunrise", at: at(d, `08:${String(minute).padStart(2, "0")}`) });
  }
  for (let i = 0; i < 12; i++) {
    add({ society: "krishna", status: "with_captain", proof: null, by: null, at: at(d, "08:42") });
  }
  return list;
}

const deliveries = () => mockStore("logistics-deliveries-v2", buildDeliveries);

// ---- Handlers --------------------------------------------------------------------------------------------------------

/** @param {unknown} v @param {number} min @param {number} max */
const whole = (v, min, max) => Number.isInteger(v) && Number(v) >= min && Number(v) <= max;

export const logisticsHandlers = [
  // ---- Vehicles
  http.get("*/v1/hubs/:hub/vehicles", ({ request, params }) => {
    const refused = deny(request, READERS);
    if (refused) return refused;
    const url = new URL(request.url);
    const active = url.searchParams.get("active");
    const kind = url.searchParams.get("kind");
    const items =
      params.hub === HUB_ID
        ? vehicles()
            .filter(
              (v) => (active === null || String(v.active) === active) && (!kind || v.kind === kind),
            )
            .toSorted((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }))
        : [];
    return HttpResponse.json({ items });
  }),

  http.post(
    "*/v1/hubs/:hub/vehicles",
    ({ request, params }) =>
      deny(request, WRITERS) ??
      idempotent(request, (body) => {
        if (params.hub !== HUB_ID) return problem(404, "hubs.not_found", "No such hub");
        const label = String(body?.label ?? "").trim();
        /** @type {ReturnType<typeof fieldError>[]} */
        const errors = [];
        if (label.length < 1 || label.length > 20) {
          errors.push(fieldError("label", "Use 1 to 20 characters", "string_length"));
        }
        if (!(body?.kind in DEFAULTS)) errors.push(fieldError("kind", "Pick a kind", "enum"));
        if (body?.capacity_kg != null && !whole(body.capacity_kg, 10, 2000)) {
          errors.push(fieldError("capacity_kg", "Enter whole kilograms, 10 to 2000"));
        }
        if (body?.capacity_crates != null && !whole(body.capacity_crates, 0, 100)) {
          errors.push(fieldError("capacity_crates", "Enter whole crates, 0 to 100"));
        }
        if (body?.capacity_tiffins != null && !whole(body.capacity_tiffins, 0, 100)) {
          errors.push(fieldError("capacity_tiffins", "Enter whole tiffins, 0 to 100"));
        }
        if (errors.length)
          return problem(422, "request.invalid", "Check the vehicle details", { errors });
        if (vehicles().some((v) => v.label.toLowerCase() === label.toLowerCase())) {
          return problem(
            409,
            "logistics.vehicle_label_taken",
            "A vehicle with this label already exists",
          );
        }
        /** @type {Vehicle["default_rider"]} */
        let default_rider = null;
        if (body?.default_rider_user_id) {
          default_rider = RIDERS.find((r) => r.user_id === body.default_rider_user_id) ?? null;
          if (!default_rider) {
            return problem(
              422,
              "logistics.rider_invalid",
              "That person is not a rider of this hub",
            );
          }
        }
        const kind = /** @type {VehicleKind} */ (body.kind);
        /** @type {Vehicle} */
        const vehicle = {
          id: mockUuid("b400", vehicles().length + 1),
          hub_id: HUB_ID,
          label,
          kind,
          registration: String(body?.registration ?? "").trim() || null,
          capacity_kg: body.capacity_kg ?? DEFAULTS[kind].capacity_kg,
          capacity_crates: body.capacity_crates ?? DEFAULTS[kind].capacity_crates,
          capacity_tiffins: body.capacity_tiffins ?? DEFAULTS[kind].capacity_tiffins,
          default_rider,
          active: true,
          version: 1,
          created_at: new Date().toISOString(),
        };
        vehicles().push(vehicle);
        return HttpResponse.json(vehicle, { status: 201 });
      }),
  ),

  // PATCH /v1/vehicles/{id} (§3.1, hub manager, If-Match): any field of the add form, and `active`. Vehicles are
  // deactivated, never deleted. Only a change raises the version.
  http.patch("*/v1/vehicles/:id", async ({ request, params }) => {
    const refused = deny(request, WRITERS);
    if (refused) return refused;
    const vehicle = vehicles().find((v) => v.id === params.id);
    if (!vehicle) return problem(404, "logistics.vehicle_not_found", "No such vehicle");
    const stale = versionProblem(request, vehicle.version);
    if (stale) return stale;
    const body = /** @type {Record<string, any>} */ (await request.json().catch(() => ({})));
    /** @type {ReturnType<typeof fieldError>[]} */
    const errors = [];
    if (
      "label" in body &&
      (typeof body.label !== "string" || body.label.length < 1 || body.label.length > 20)
    ) {
      errors.push(fieldError("label", "Use 1 to 20 characters", "string_length"));
    }
    if ("kind" in body && !(body.kind in DEFAULTS))
      errors.push(fieldError("kind", "Pick a kind", "enum"));
    if (body.registration != null && !/^[A-Z0-9]{4,16}$/.test(body.registration)) {
      errors.push(
        fieldError(
          "registration",
          "Use 4 to 16 capital letters and digits",
          "string_pattern_mismatch",
        ),
      );
    }
    for (const [name, min, max] of /** @type {const} */ ([
      ["capacity_kg", 10, 2000],
      ["capacity_crates", 0, 100],
      ["capacity_tiffins", 0, 100],
    ])) {
      if (body[name] != null && !whole(body[name], min, max)) {
        errors.push(fieldError(name, `Enter a whole number, ${min} to ${max}`));
      }
    }
    if (errors.length)
      return problem(422, "request.invalid", "Check the vehicle details", { errors });
    if (
      typeof body.label === "string" &&
      vehicles().some((v) => v !== vehicle && v.label.toLowerCase() === body.label.toLowerCase())
    ) {
      return problem(
        409,
        "logistics.vehicle_label_taken",
        "A vehicle with this label already exists",
      );
    }
    /** @type {Vehicle["default_rider"]} */
    let rider = vehicle.default_rider;
    if ("default_rider_user_id" in body) {
      rider = RIDERS.find((r) => r.user_id === body.default_rider_user_id) ?? null;
      if (body.default_rider_user_id !== null && !rider) {
        return problem(422, "logistics.rider_invalid", "That person is not a rider of this hub", {
          field: "default_rider_user_id",
        });
      }
    }
    const next = {
      ...vehicle,
      ...Object.fromEntries(
        [
          "label",
          "kind",
          "registration",
          "capacity_kg",
          "capacity_crates",
          "capacity_tiffins",
          "active",
        ]
          .filter((k) => k in body && body[k] !== null)
          .map((k) => [k, body[k]]),
      ),
      ...("registration" in body && body.registration === null ? { registration: null } : {}),
      default_rider: rider,
    };
    const carries = next.kind === "cargo_3w" ? next.capacity_crates : next.capacity_tiffins;
    if (carries < 1) {
      return problem(
        422,
        "logistics.capacity_invalid",
        "A vehicle of this kind must carry at least 1",
        {
          field: next.kind === "cargo_3w" ? "capacity_crates" : "capacity_tiffins",
        },
      );
    }
    const changed =
      JSON.stringify({ ...next, version: 0 }) !== JSON.stringify({ ...vehicle, version: 0 });
    Object.assign(vehicle, next, { version: vehicle.version + (changed ? 1 : 0) });
    return HttpResponse.json(vehicle, { headers: { etag: `"${vehicle.version}"` } });
  }),

  // ---- Route plans
  http.get("*/v1/hubs/:hub/route-plans", ({ request, params }) => {
    const refused = deny(request, READERS);
    if (refused) return refused;
    const url = new URL(request.url);
    const date = url.searchParams.get("date") ?? today();
    const kind = url.searchParams.get("kind");
    const items =
      params.hub === HUB_ID
        ? plans()
            .filter((p) => p.delivery_date === date && (!kind || (p.kind ?? "box") === kind))
            .toReversed()
            .map((p) => planOut(p, false))
        : [];
    return HttpResponse.json({ items });
  }),

  http.post(
    "*/v1/hubs/:hub/route-plans",
    ({ request, params }) =>
      deny(request, ["hub_manager"]) ??
      idempotent(request, (body) => {
        if (params.hub !== HUB_ID) return problem(404, "hubs.not_found", "No such hub");
        if (body?.kind !== "box" && body?.kind !== "tiffin") {
          return problem(422, "request.invalid", "Pick a kind", {
            errors: [fieldError("kind", "Pick box or tiffin", "enum")],
          });
        }
        if (body?.date !== today() && body?.date !== tomorrow()) {
          return problem(422, "logistics.date_out_of_range", "Solve for today or tomorrow");
        }
        const kind = /** @type {"box" | "tiffin"} */ (body.kind);
        const running = plans().some(
          (p) =>
            p.delivery_date === body.date &&
            (p.kind ?? "box") === kind &&
            (p.status === "queued" || p.status === "solving"),
        );
        if (running) {
          return problem(
            409,
            "logistics.solve_running",
            "A solve is already running for this date",
          );
        }
        // The mock solve is the previous-day fallback: the routes of the newest plan for that date, as a new draft.
        const base = plans()
          .filter(
            (p) => p.delivery_date === body.date && (p.kind ?? "box") === kind && p.routes.length,
          )
          .at(-1);
        const n = plans().length + 1;
        /** @type {PlanRec} */
        const plan = {
          id: mockUuid("b410", n),
          delivery_date: body.date,
          kind,
          status: "queued",
          trigger: "manual",
          source: kind === "tiffin" ? "nearest" : "fallback_previous",
          problems: [],
          created_at: new Date().toISOString(),
          published_at: null,
          routes: (base?.routes ?? []).map((r, i) => ({
            ...structuredClone(r),
            id: mockUuid("b420", n * 10 + i),
            plan_id: mockUuid("b410", n),
            status: /** @type {const} */ ("draft"),
            started_at: null,
            version: 1,
          })),
        };
        plans().push(plan);
        return HttpResponse.json(planOut(plan, true), { status: 202 });
      }),
  ),

  http.get("*/v1/route-plans/:id", ({ request, params }) => {
    const refused = deny(request, READERS);
    if (refused) return refused;
    const plan = plans().find((p) => p.id === params.id);
    if (!plan) return problem(404, "logistics.plan_not_found", "No such plan");
    advance(plan);
    return HttpResponse.json(planOut(plan, true));
  }),

  http.post(
    "*/v1/route-plans/:id/publish",
    ({ request, params }) =>
      deny(request, ["hub_manager"]) ??
      idempotent(request, (body) => {
        const plan = plans().find((p) => p.id === params.id);
        if (!plan) return problem(404, "logistics.plan_not_found", "No such plan");
        if (plan.status !== "solved") {
          return problem(409, "logistics.plan_not_solved", "Only a solved plan can be published");
        }
        if (plan.problems.length && body?.accept_problems !== true) {
          return problem(
            409,
            "logistics.plan_has_problems",
            "This plan has problems to accept first",
            {
              problems: plan.problems,
            },
          );
        }
        const old = plans().find(
          (p) =>
            p.delivery_date === plan.delivery_date &&
            (p.kind ?? "box") === (plan.kind ?? "box") &&
            p.status === "published",
        );
        if (old?.routes.some((r) => r.status === "in_progress" || r.status === "completed")) {
          return problem(
            409,
            "logistics.routes_started",
            "A route of the published plan has started",
          );
        }
        if (old) {
          old.status = "superseded";
          for (const r of old.routes) r.status = "cancelled";
        }
        plan.status = "published";
        plan.published_at = new Date().toISOString();
        for (const r of plan.routes) r.status = "published";
        return HttpResponse.json(planOut(plan, true));
      }),
  ),

  // ---- Routes
  http.get("*/v1/hubs/:hub/routes", ({ request, params }) => {
    const refused = deny(request, READERS);
    if (refused) return refused;
    const url = new URL(request.url);
    const date = url.searchParams.get("date") ?? today();
    const status = url.searchParams.get("status");
    const kind = url.searchParams.get("kind");
    const items =
      params.hub === HUB_ID
        ? routesOf(date, kind === "box" || kind === "tiffin" ? kind : null)
            .filter((r) => !status || r.status === status)
            .map((r) => routeSummary(r, date))
            .toSorted(
              (a, b) =>
                a.depart.localeCompare(b.depart) || a.vehicle.label.localeCompare(b.vehicle.label),
            )
        : [];
    return HttpResponse.json({ items });
  }),

  http.get("*/v1/routes/:id", ({ request, params }) => {
    const refused = deny(request, READERS);
    if (refused) return refused;
    const found = findRoute(String(params.id));
    if (!found) return problem(404, "logistics.route_not_found", "No such route");
    return routeDetail(found.plan, found.route);
  }),

  // PATCH /v1/routes/{id} (§3.3, hub manager, If-Match): the rider and the van, before the route starts. A new rider
  // must be one of the hub's; the van an active one of the route's kind that the plan does not use for this trip yet.
  http.patch("*/v1/routes/:id", async ({ request, params }) => {
    const refused = deny(request, ["hub_manager"]);
    if (refused) return refused;
    const found = findRoute(String(params.id));
    if (!found) return problem(404, "logistics.route_not_found", "No such route");
    const { plan, route } = found;
    if (route.status === "completed" || route.status === "cancelled") {
      return problem(409, "logistics.route_closed", `This route is ${route.status}`);
    }
    if (route.status === "in_progress") {
      return problem(409, "logistics.routes_started", "This route has already started");
    }
    const stale = versionProblem(request, route.version);
    if (stale) return stale;
    const body = /** @type {Record<string, any>} */ (await request.json().catch(() => ({})));
    /** @type {RouteRec["rider"]} */
    let rider = route.rider;
    if ("rider_user_id" in body) {
      rider = RIDERS.find((r) => r.user_id === body.rider_user_id) ?? null;
      if (body.rider_user_id !== null && !rider) {
        return problem(422, "logistics.rider_invalid", "The rider must be a rider of this hub", {
          field: "rider_user_id",
        });
      }
    }
    let label = route.vehicle_label;
    if (body.vehicle_id != null) {
      const van = vehicles().find((v) => v.id === body.vehicle_id);
      if (!van) return problem(404, "logistics.vehicle_not_found", "No such vehicle");
      const tiffin = (route.kind ?? "box") === "tiffin";
      if (!van.active || van.kind !== (tiffin ? "two_wheeler" : "cargo_3w")) {
        return problem(
          422,
          "request.invalid",
          `Choose an active ${tiffin ? "two_wheeler" : "cargo_3w"} of this hub`,
          { field: "vehicle_id" },
        );
      }
      if (
        plan.routes.some(
          (r) => r !== route && r.trip === route.trip && r.vehicle_label === van.label,
        )
      ) {
        return problem(422, "request.invalid", `That vehicle already drives trip ${route.trip}`, {
          field: "vehicle_id",
        });
      }
      const load = tiffin
        ? route.stops.filter((s) => s.kitchen).reduce((n, s) => n + (s.portions ?? 0), 0)
        : route.stops.reduce((n, s) => n + s.crates, 0);
      if (load > (tiffin ? van.capacity_tiffins : van.capacity_crates)) {
        return problem(
          422,
          "logistics.vehicle_too_small",
          "The route's load does not fit that vehicle",
        );
      }
      label = van.label;
    }
    if (rider?.user_id !== route.rider?.user_id || label !== route.vehicle_label) {
      route.rider = rider;
      route.vehicle_label = label;
      route.version += 1;
    }
    return routeDetail(plan, route);
  }),

  // PATCH /v1/stops/{id} { rider_mode } (§3.4, hub manager, If-Match: the route's version): the captain is absent today,
  // so the rider hands over. The route's version does not change.
  http.patch("*/v1/stops/:id", async ({ request, params }) => {
    const refused = deny(request, ["hub_manager"]);
    if (refused) return refused;
    const id = String(params.id);
    // Newest plan first: a re-solve copies the stops of the plan it replaces.
    const plan = plans()
      .toReversed()
      .find((p) => p.routes.some((r) => r.stops.some((s) => s.id === id)));
    const route = plan?.routes.find((r) => r.stops.some((s) => s.id === id));
    const stop = route?.stops.find((s) => s.id === id);
    if (!route || !stop) return problem(404, "logistics.stop_not_found", "No such stop");
    if (route.status === "completed" || route.status === "cancelled") {
      return problem(409, "logistics.route_closed", `This route is ${route.status}`);
    }
    const stale = versionProblem(request, route.version);
    if (stale) return stale;
    const body = /** @type {Record<string, any>} */ (await request.json().catch(() => ({})));
    if (typeof body.rider_mode !== "boolean") {
      return problem(422, "request.invalid", "Say whether the rider hands over", {
        errors: [fieldError("rider_mode", "Field required", "missing")],
      });
    }
    if (stop.status === "handed_over") {
      return problem(409, "logistics.already_handed_over", "This stop was handed over");
    }
    stop.riderMode = body.rider_mode;
    return HttpResponse.json(stopOut(stop));
  }),

  // GET /v1/routes/{id}/live (§3.3): SSE. The mock sends the `snapshot` event and ends the stream, which is all the
  // console reads (it asks again every 15 seconds); the real stream stays open and sends `position` and `stop` events.
  http.get("*/v1/routes/:id/live", ({ request, params }) => {
    const refused = deny(request, READERS);
    if (refused) return refused;
    const found = findRoute(String(params.id));
    if (!found) return problem(404, "logistics.route_not_found", "No such route");
    const { route } = found;
    const running = route.status === "in_progress";
    if (running) vanState().polls += 1;
    const snapshot = {
      route_id: route.id,
      status: route.status,
      position: running ? vanAt(vanState().polls) : null,
      stops: route.stops.map((s) => ({ seq: s.seq, status: s.status, eta_now: s.eta_now })),
    };
    return new HttpResponse(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
    });
  }),

  // ---- Deliveries
  http.get("*/v1/hubs/:hub/deliveries", ({ request, params }) => {
    const refused = deny(request, READERS);
    if (refused) return refused;
    const url = new URL(request.url);
    const date = url.searchParams.get("date") ?? today();
    const status = url.searchParams.get("status");
    const items =
      params.hub === HUB_ID
        ? deliveries().filter((x) => x.delivery_date === date && (!status || x.status === status))
        : [];
    return HttpResponse.json({ items, next_cursor: null });
  }),

  http.post(
    "*/v1/deliveries/:order_id/resolve",
    ({ request, params }) =>
      deny(request, WRITERS) ??
      idempotent(request, (body) => {
        const d = deliveries().find((x) => x.order_id === params.order_id);
        if (!d) return problem(404, "logistics.delivery_not_found", "No such delivery");
        /** @type {ReturnType<typeof fieldError>[]} */
        const errors = [];
        if (body?.outcome !== "redeliver" && body?.outcome !== "refund") {
          errors.push(fieldError("outcome", "Pick redeliver or refund", "enum"));
        }
        if (!String(body?.note ?? "").trim())
          errors.push(fieldError("note", "Say why", "string_too_short"));
        if (errors.length) return problem(422, "request.invalid", "Check the decision", { errors });
        if (d.status !== "undelivered" && d.status !== "triage") {
          return problem(
            409,
            "logistics.not_undelivered",
            "This order is not waiting for a decision",
          );
        }
        if (body.outcome === "redeliver") {
          if (d.attempt !== 1) {
            return problem(422, "request.invalid", "The free redelivery was already used", {
              errors: [fieldError("outcome", "A second miss can only be refunded", "value_error")],
            });
          }
          Object.assign(d, {
            status: "redelivery",
            attempt: 2,
            by: "hub",
            at: new Date().toISOString(),
          });
        } else {
          const max = paid().get(d.order_id) ?? 0;
          const amount = body.refund_paise ?? max;
          if (!whole(amount, 0, max)) {
            return problem(422, "logistics.refund_invalid", "That is more than is left to refund", {
              max_paise: max,
            });
          }
          Object.assign(d, { status: "refunded", by: "hub", at: new Date().toISOString() });
        }
        return HttpResponse.json(d);
      }),
  ),
];
