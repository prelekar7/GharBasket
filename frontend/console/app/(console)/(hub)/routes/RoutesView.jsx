"use client";

import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  RouteStopCard,
  SegmentedControl,
  Select,
  Sheet,
  toast,
} from "@gharbasket/ui";
import { MapPanel } from "@gharbasket/ui/console";
import { useRouter } from "next/navigation";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { formatClock, formatDay, formatTime, newKey, plural, rupees } from "@/lib/fleet.js";
import "@/lib/maps.js";
import {
  changeRoute,
  liveSnapshot,
  planStatus,
  publishPlan,
  solvePlan,
  switchToRiderMode,
} from "./actions.js";

const POLL_MS = 15_000;
const SOLVE_POLL_MS = 3_000;
const LEGEND = [
  { kind: /** @type {const} */ ("hub"), label: "Hub" },
  { kind: /** @type {const} */ ("stop"), label: "Stop" },
  { kind: /** @type {const} */ ("van"), label: "Van now" },
  { kind: /** @type {const} */ ("route"), label: "Planned route" },
];
const KINDS_OF_DAY = [
  { value: "box", label: "Boxes" },
  { value: "tiffin", label: "Tiffins" },
];
const DAYS = [
  { value: "today", label: "Today" },
  { value: "tomorrow", label: "Tomorrow" },
];

/** @param {{ stops: { seq: number, status: string, eta_now: string | null }[] } | null} live @param {number} seq */
const liveStopOf = (live, seq) => live?.stops.find((s) => s.seq === seq);

/** What a stop is called when it has no society: a kitchen by her name (tiffin routes, §3.7), a food bank drop. @param {import("./data.js").RouteStop} s */
const stopName = (s) =>
  s.society?.name ??
  (s.kind === "bank"
    ? "Food bank drop"
    : s.kind === "kitchen"
      ? (s.kitchen?.display_name ?? "Kitchen pickup")
      : "Stop");

/** Where a stop is on the map: its society's gate, or a kitchen. @param {import("./data.js").RouteStop} s */
const stopPoint = (s) => s.society?.location ?? s.kitchen?.location ?? null;

/** @param {import("./data.js").RouteStop} s @param {string | null} etaNow */
function windowText(s, etaNow) {
  if (s.handed_over_at)
    return `${s.kind === "kitchen" ? "collected" : "handed over"} ${formatTime(s.handed_over_at)}`;
  if (s.status === "skipped") return "skipped";
  return `ETA ${formatClock(etaNow ?? s.eta)}`;
}

/** The second line of a tiffin route's stop card: what it is, and what rides. @param {import("./data.js").RouteStop} s */
function tiffinWhere(s) {
  const load = plural(s.portions, "portion", "portions");
  return s.kind === "kitchen"
    ? `Kitchen pickup · ready by ${formatClock(s.kitchen?.ready_by)} · ${load}`
    : [s.slot?.label, load].filter(Boolean).join(" · ");
}

/** The card's status: the first stop still to do is the one the van is heading for. @param {import("./data.js").RouteStop[]} stops @param {boolean} running */
function cardStatuses(stops, running) {
  let current = -1;
  if (running) current = stops.findIndex((s) => s.status === "pending" || s.status === "arrived");
  return stops.map((s, i) =>
    s.status === "handed_over"
      ? /** @type {const} */ ("done")
      : s.status === "skipped"
        ? /** @type {const} */ ("issue")
        : s.status === "arrived" || i === current
          ? /** @type {const} */ ("current")
          : /** @type {const} */ ("todo"),
  );
}

/**
 * The live map and stop list of one day's routes, the way the rider and the captains see it, and the day's plan.
 * @param {{ date: string, day: import("./data.js").Day, routes: import("./data.js").RouteRecord[],
 *   kind: import("./data.js").Kind, plan: import("./data.js").RoutePlan | null,
 *   hub: { name: string, lat: number | null, lng: number | null },
 *   capacity: Record<string, number>, canPlan: boolean, fleet: Fleet }} props
 */
export function RoutesView({ date, day, kind, routes, plan, hub, capacity, canPlan, fleet }) {
  const [pending, startTransition] = useTransition();
  const [, setKind] = useQueryState(
    "kind",
    parseAsStringLiteral(["box", "tiffin"])
      .withDefault("box")
      .withOptions({ shallow: false, startTransition, clearOnDefault: true }),
  );
  const tiffin = kind === "tiffin";
  const [, setDay] = useQueryState(
    "day",
    parseAsStringLiteral(["today", "tomorrow"])
      .withDefault("today")
      .withOptions({ shallow: false, startTransition, clearOnDefault: true }),
  );
  const [picked, setPicked] = useState(routes[0]?.id ?? "");
  const route = routes.find((r) => r.id === picked) ?? routes[0];

  // The van moves: ask for its position every 15 seconds while the route is out, and keep the last one if a call fails.
  const [live, setLive] = useState(
    /** @type {{ position: import("./data.js").VanPosition | null, stops: { seq: number, status: string, eta_now: string | null }[] } | null} */ (
      null
    ),
  );
  const [prev, setPrev] = useState(route?.id);
  if (route?.id !== prev) {
    setPrev(route?.id);
    setLive(null);
  }
  const routeId = route?.id;
  const running = route?.status === "in_progress";
  useEffect(() => {
    if (!routeId || !running) return;
    let stopped = false;
    const read = async () => {
      if (document.hidden) return;
      const next = await liveSnapshot(routeId);
      if (next && !stopped) setLive(next);
    };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [routeId, running]);

  const van = live?.position ?? null;
  const riderName = route?.rider?.name ?? "No rider yet";

  const markers = useMemo(() => {
    if (!route) return [];
    return [
      ...(hub.lat !== null && hub.lng !== null
        ? [
            {
              id: "hub",
              kind: /** @type {const} */ ("hub"),
              label: hub.name,
              lat: hub.lat,
              lng: hub.lng,
            },
          ]
        : []),
      ...route.stops.flatMap((s) => {
        const point = stopPoint(s);
        return point
          ? [
              {
                id: `stop-${s.seq}`,
                kind: /** @type {const} */ ("stop"),
                n: s.seq,
                label: `${stopName(s)} · ${
                  s.handed_over_at
                    ? `done ${formatTime(s.handed_over_at)}`
                    : `ETA ${formatClock(liveStopOf(live, s.seq)?.eta_now ?? s.eta_now ?? s.eta)}`
                }`,
                lat: point.lat,
                lng: point.lng,
              },
            ]
          : [];
      }),
      ...(van
        ? [
            {
              id: "van",
              kind: /** @type {const} */ ("van"),
              label: `${riderName.split(" ")[0]} · ${formatTime(van.at)}`,
              lat: van.lat,
              lng: van.lng,
            },
          ]
        : []),
    ];
  }, [route, van, hub, riderName, live]);
  const line = useMemo(() => {
    if (!route) return [];
    const ids = route.stops.filter((s) => stopPoint(s)).map((s) => `stop-${s.seq}`);
    return hub.lat !== null ? ["hub", ...ids, "hub"] : ids;
  }, [route, hub]);
  const statuses = route ? cardStatuses(route.stops, running) : [];

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="font-display text-[28px] leading-[34px] font-semibold">
            {tiffin ? "Tiffin routes" : "Routes"} · {formatDay(date)}
          </h1>
          <p className="text-sm leading-5 text-fg-secondary">
            {plan?.published_at
              ? `Published at ${formatTime(plan.published_at)} by the route solver. The ${tiffin ? "rider’s" : "van’s"} position updates every 15 seconds while it’s out.`
              : tiffin
                ? "The route solver plans the lunch tiffin routes from the kitchens’ assignments, and a hub manager publishes them for the riders."
                : "The route solver plans the day’s routes from the locked boxes, and a hub manager publishes them for the riders."}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <SegmentedControl
            label="Kind"
            options={KINDS_OF_DAY}
            value={kind}
            onChange={(v) => setKind(v === "tiffin" ? "tiffin" : "box")}
          />
          <SegmentedControl
            label="Day"
            options={DAYS}
            value={day}
            onChange={(v) => setDay(v === "tomorrow" ? "tomorrow" : "today")}
          />
        </div>
      </div>

      <div
        className={`flex flex-col gap-4 transition-opacity motion-reduce:transition-none ${pending ? "opacity-60" : ""}`}
        aria-busy={pending}
      >
        {!route ? (
          <div className="rounded-md bg-surface p-4">
            <EmptyState
              title={`No route for ${day === "today" ? "today" : "tomorrow"} yet`}
              body={
                tiffin
                  ? "The solver plans the tiffin routes at 09:35 on the day, from the kitchens’ assignments. A hub manager can also solve a plan now."
                  : "The solver plans the routes at 23:15 the night before, from the locked boxes. A hub manager can also solve a plan now."
              }
            />
          </div>
        ) : (
          <div className="grid items-start gap-4 min-[900px]:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-1">
              <MapPanel
                label={`Route ${routes.indexOf(route) + 1} on the map`}
                height={480}
                markers={markers}
                route={line}
                legend={LEGEND}
              />
              <p className="sr-only" aria-live="polite">
                {van ? `${riderName}’s van, last seen ${formatTime(van.at)}` : ""}
              </p>
            </div>
            <div className="flex min-w-0 flex-col gap-3">
              {routes.length > 1 && (
                <Select
                  label="Route"
                  value={route.id}
                  onChange={setPicked}
                  options={routes.map((r, i) => ({
                    value: r.id,
                    label: `Route ${i + 1} · ${r.rider?.name ?? "No rider yet"}`,
                  }))}
                />
              )}
              <section className="flex min-w-0 flex-col gap-3 rounded-md bg-surface p-4">
                <h2 className="text-[17px] leading-6 font-bold">
                  Route {routes.indexOf(route) + 1} · {riderName} · {route.vehicle.label}
                </h2>
                <p className="-mt-2 text-sm leading-5 text-fg-secondary">
                  Leaves {formatClock(route.depart)}, back by {formatClock(route.return_by)}
                  {route.status === "draft" ? " · not published yet" : ""}
                </p>
                {canPlan && (route.status === "draft" || route.status === "published") && (
                  <ChangeRoute
                    key={`${route.id}:${route.version}`}
                    route={route}
                    fleet={fleet}
                    index={routes.indexOf(route) + 1}
                  />
                )}
                {route.stops.map((s, i) => (
                  <div key={s.id} className="flex flex-col gap-1.5">
                    <RouteStopCard
                      n={s.seq}
                      society={stopName(s)}
                      where={tiffin ? tiffinWhere(s) : (s.slot?.label ?? "")}
                      captain={
                        statuses[i] === "current" || s.kind === "kitchen"
                          ? undefined
                          : s.rider_mode
                            ? "The rider hands over"
                            : (s.captain?.display_name ?? undefined)
                      }
                      window={windowText(s, liveStopOf(live, s.seq)?.eta_now ?? s.eta_now)}
                      crates={tiffin ? undefined : s.crates}
                      bags={tiffin ? undefined : s.bags}
                      status={statuses[i]}
                      onNavigate={() => window.open(s.navigate_url, "_blank", "noopener")}
                    />
                    {canPlan &&
                      s.kind === "drop" &&
                      s.captain &&
                      !s.rider_mode &&
                      (s.status === "pending" || s.status === "arrived") &&
                      route.status !== "completed" &&
                      route.status !== "cancelled" && (
                        <RiderModeButton stop={s} routeVersion={route.version} />
                      )}
                  </div>
                ))}
              </section>
            </div>
          </div>
        )}
        <div className="grid items-start gap-4 min-[900px]:grid-cols-2">
          <SolverPanel plan={plan} route={route} capacity={capacity} />
          <PlanPanel plan={plan} date={date} kind={kind} canPlan={canPlan} />
        </div>
      </div>
    </>
  );
}

/** @typedef {{ vehicles: { id: string, label: string, kind: string, carries: number }[], riders: { user_id: string, name: string }[] }} Fleet  `carries`: crates of a three-wheeler, tiffins of a two-wheeler */

const NO_RIDER = "none";

/**
 * A hub manager sets or changes a route's rider and van before it starts (M7 §3.3). A tiffin route cannot start
 * without a rider set this way (§3.7). The sheet stays open on a refusal and says why in words.
 * @param {{ route: import("./data.js").RouteRecord, fleet: Fleet, index: number }} props
 */
function ChangeRoute({ route, fleet, index }) {
  const [open, setOpen] = useState(false);
  const [rider, setRider] = useState(route.rider?.user_id ?? NO_RIDER);
  const [vehicle, setVehicle] = useState(route.vehicle.id);
  const [problem, setProblem] = useState("");
  const [busy, start] = useTransition();

  // The van must be of the route's kind. The current one stays in the list even if it was deactivated since.
  const vans = fleet.vehicles.filter((v) => v.kind === route.vehicle.kind);
  const vanOptions = [
    ...(vans.some((v) => v.id === route.vehicle.id)
      ? []
      : [{ value: route.vehicle.id, label: `${route.vehicle.label} (deactivated)` }]),
    ...vans.map((v) => ({
      value: v.id,
      label:
        v.carries > 0
          ? `${v.label} · ${
              v.kind === "two_wheeler"
                ? plural(v.carries, "tiffin", "tiffins")
                : plural(v.carries, "crate", "crates")
            }`
          : v.label,
    })),
  ];
  const riderOptions = [
    { value: NO_RIDER, label: "No rider" },
    ...(route.rider && !fleet.riders.some((r) => r.user_id === route.rider?.user_id)
      ? [{ value: route.rider.user_id, label: route.rider.name }]
      : []),
    ...fleet.riders.map((r) => ({ value: r.user_id, label: r.name })),
  ];

  function save() {
    /** @type {{ rider_user_id?: string | null, vehicle_id?: string }} */
    const change = {};
    if (rider !== (route.rider?.user_id ?? NO_RIDER)) {
      change.rider_user_id = rider === NO_RIDER ? null : rider;
    }
    if (vehicle !== route.vehicle.id) change.vehicle_id = vehicle;
    if (Object.keys(change).length === 0) {
      setProblem("Nothing has changed.");
      return;
    }
    start(async () => {
      const r = await changeRoute(route.id, route.version, change);
      if (r.ok) {
        setOpen(false);
        toast(
          change.rider_user_id && route.status === "published"
            ? "Route saved. The new rider is told it is theirs."
            : "Route saved.",
        );
      } else setProblem(r.message);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {!route.rider && (
        <span role="status" className="text-sm leading-5 font-semibold text-danger">
          No rider yet. Set one before the route starts.
        </span>
      )}
      <Button
        onPress={() => {
          setProblem("");
          setOpen(true);
        }}
      >
        Change rider or van
      </Button>
      <Sheet
        title={`Route ${index}: rider and van`}
        description="Allowed until the route starts. A new rider is told when the route is published for them."
        open={open}
        onOpenChange={setOpen}
        footer={
          <>
            <Button onPress={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" isDisabled={busy} onPress={save}>
              Save
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Select label="Rider" options={riderOptions} value={rider} onChange={setRider} />
          <Select label="Van" options={vanOptions} value={vehicle} onChange={setVehicle} />
          {problem && (
            <p role="alert" className="text-sm leading-5 font-semibold text-danger">
              {problem}
            </p>
          )}
        </div>
      </Sheet>
    </div>
  );
}

/**
 * For an absent captain: the route's rider hands over and does the doors at this stop today (M7 §3.4). The change is
 * audited, so it asks first.
 * @param {{ stop: import("./data.js").RouteStop, routeVersion: number }} props
 */
function RiderModeButton({ stop, routeVersion }) {
  const [open, setOpen] = useState(false);
  const [, start] = useTransition();
  const name = stop.society?.name ?? "this stop";
  return (
    <>
      <Button variant="quiet" onPress={() => setOpen(true)} className="self-start">
        Captain absent: the rider hands over
      </Button>
      <Dialog
        title={`The rider hands over at ${name}?`}
        confirmLabel="Switch to the rider"
        cancelLabel="Keep the captain"
        isOpen={open}
        onOpenChange={setOpen}
        onConfirm={() =>
          start(async () => {
            const r = await switchToRiderMode(stop.id, routeVersion);
            toast(r.ok ? `${name}: the rider hands over and does the doors today.` : r.message);
          })
        }
      >
        Only for today. The rider hands the crates over himself and delivers at the doors. The
        switch is recorded in the audit log.
      </Dialog>
    </>
  );
}

const SOURCE_NOTE = /** @type {const} */ ({
  fallback_previous: "The solver was unavailable, so this is the last published stop order.",
  fallback_nearest: "The solver was unavailable, so stops are ordered nearest first.",
});

/**
 * What the solve produced: the plan's summary, and the load of the route being looked at.
 * @param {{ plan: import("./data.js").RoutePlan | null, route: import("./data.js").RouteRecord | undefined, capacity: Record<string, number> }} props
 */
function SolverPanel({ plan, route, capacity }) {
  const summary = plan?.summary;
  const rows = [
    summary ? ["Distance", `${summary.km.toFixed(1)} km`] : null,
    summary ? ["On time", `${Math.round(summary.on_time * 100)}%`] : null,
    summary ? ["Cost", rupees(summary.cost_paise)] : null,
    route
      ? [
          "Load",
          route.kind === "tiffin"
            ? `${route.stops.filter((s) => s.kind === "kitchen").reduce((n, s) => n + s.portions, 0)} of ${capacity[route.vehicle.id] ?? "?"} portions · ${plural(route.bags, "tiffin", "tiffins")}`
            : `${route.crates} of ${capacity[route.vehicle.id] ?? "?"} crates · ${plural(route.bags, "bag", "bags")}`,
        ]
      : null,
    route
      ? [
          "Stops",
          `${route.stops.filter((s) => s.status === "handed_over" || s.status === "skipped").length} of ${route.stops.length} done`,
        ]
      : null,
  ].filter((r) => r !== null);
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-md bg-surface p-4">
      <h2 className="text-[17px] leading-6 font-bold">Solver</h2>
      {rows.length > 0 ? (
        <dl className="m-0">
          {rows.map(([k, v]) => (
            <div
              key={k}
              className="flex justify-between gap-3 border-b border-line py-1.5 text-sm last:border-b-0"
            >
              <dt className="text-fg-secondary">{k}</dt>
              <dd className="m-0 text-right font-bold">{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm leading-5 text-fg-secondary">
          Nothing has been solved for this day yet.
        </p>
      )}
      {plan?.source && plan.source in SOURCE_NOTE && (
        <p className="text-sm leading-5 text-fg-secondary">
          {SOURCE_NOTE[/** @type {keyof typeof SOURCE_NOTE} */ (plan.source)]}
        </p>
      )}
    </section>
  );
}

const PLAN_BADGE = /** @type {const} */ ({
  queued: ["outline", "Waiting to solve"],
  solving: ["accent", "Solving"],
  solved: ["accent", "Solved, not published"],
  published: ["primary", "Published"],
  failed: ["danger", "Failed"],
  superseded: ["neutral", "Replaced"],
});

/**
 * The day's plan: its state, its problems, and for a hub manager the buttons to solve again and to publish.
 * @param {{ plan: import("./data.js").RoutePlan | null, date: string, kind: import("./data.js").Kind, canPlan: boolean }} props
 */
function PlanPanel({ plan, date, kind, canPlan }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  // One Idempotency-Key per click on a button; a new one only after the answer came.
  const keys = useRef({ solve: "", publish: "" });
  const solving = plan?.status === "queued" || plan?.status === "solving";
  const problems = plan?.summary?.problems ?? [];

  // A solve runs in the background (202): poll the plan until it is done, then show the result.
  const planId = plan?.id;
  useEffect(() => {
    if (!planId || !solving) return;
    const timer = setInterval(async () => {
      const status = await planStatus(planId);
      if (status && status !== "queued" && status !== "solving") router.refresh();
    }, SOLVE_POLL_MS);
    return () => clearInterval(timer);
  }, [planId, solving, router]);

  function solve() {
    keys.current.solve ||= newKey();
    start(async () => {
      const r = await solvePlan(keys.current.solve, date, kind);
      if (r.ok) keys.current.solve = "";
      toast(r.ok ? "Solving the routes. This takes a few seconds." : r.message);
    });
  }

  function publish() {
    if (!plan) return;
    keys.current.publish ||= newKey();
    start(async () => {
      const r = await publishPlan(keys.current.publish, plan.id, problems.length > 0);
      if (r.ok) keys.current.publish = "";
      toast(
        r.ok
          ? kind === "tiffin"
            ? "Published. Riders follow the new tiffin routes."
            : "Published. Riders and the packing floor follow the new routes."
          : r.message,
      );
    });
  }

  const [tone, label] = plan
    ? PLAN_BADGE[plan.status]
    : /** @type {const} */ (["outline", "No plan yet"]);
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-md bg-surface p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-[17px] leading-6 font-bold">Plan</h2>
        <Badge tone={tone}>{label}</Badge>
      </div>
      {plan?.status === "failed" && (
        <p role="alert" className="text-sm leading-5 font-semibold text-danger">
          {plan.error ?? "The solve failed."}
        </p>
      )}
      {plan?.status === "solved" && problems.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-sm leading-5 font-semibold">The solver found problems:</p>
          <ul className="m-0 list-disc pl-5 text-sm leading-5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <p className="text-sm leading-5 text-fg-secondary">
            Publishing anyway accepts them, and the decision is recorded.
          </p>
        </div>
      )}
      {plan?.status === "solved" && problems.length === 0 && (
        <p className="text-sm leading-5 text-fg-secondary">
          No problems found. Publish it to send the routes to the riders.
        </p>
      )}
      {plan?.status === "published" && (
        <p className="text-sm leading-5 text-fg-secondary">
          Solving again replaces this plan while no route has started.
        </p>
      )}
      {canPlan ? (
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" block isDisabled={busy || solving} onPress={solve}>
            {solving ? "Solving…" : plan ? "Solve again" : "Solve now"}
          </Button>
          <Button
            variant="primary"
            block
            isDisabled={busy || plan?.status !== "solved"}
            onPress={publish}
          >
            {problems.length > 0 ? "Publish anyway" : "Publish"}
          </Button>
        </div>
      ) : (
        <p className="text-sm leading-5 text-fg-secondary">
          Only the hub’s manager solves and publishes plans.
        </p>
      )}
    </section>
  );
}
