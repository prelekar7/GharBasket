import { useEffect, useState } from "react";
import { create } from "zustand";
import i18n from "@/i18n.js";
import { ApiError, authHeaders, refresh, request } from "@/lib/api.js";
import { API_BASE, MOCK, NATIVE } from "@/lib/env.js";
import { startTracking } from "@/shared/native/backgroundLocation.js";
import { withPlugin } from "@/shared/native/platform.js";
import { acceptDisclosure, checkBeforeTracking } from "./disclosure.js";

const EVERY_MS = 15_000;
/** The server drops pings closer than 5 s, older than 10 min or worse than 200 m (M7 §3.3). */
const MIN_GAP_MS = 5000;
const MAX_AGE_MS = 10 * 60_000;
const BATCH = 20;
const PATH = "/v1/riders/me/location";

/**
 * Where location sharing stands for the route in progress (disclosure.js `Phase`). The rider shell
 * shows the disclosure sheet in `disclose`; the route screen's banner offers Share location in
 * `declined` and Open settings in `denied`.
 */
export const useLocationStatus = create(() => ({
  phase: /** @type {import("./disclosure.js").Phase} */ ("idle"),
}));

/** Continue on the disclosure sheet: only now does Android ask (disclosure.js). */
export async function continueDisclosure() {
  useLocationStatus.setState({ phase: "asking" });
  const next = await acceptDisclosure();
  // The route may have ended while Android was asking; then the answer is not needed.
  if (useLocationStatus.getState().phase === "asking") useLocationStatus.setState({ phase: next });
}

/** Not now on the disclosure sheet (or swiped away): the route goes on without sharing. */
export function declineDisclosure() {
  if (useLocationStatus.getState().phase === "disclose")
    useLocationStatus.setState({ phase: "declined" });
}

/** Share location on the banner after Not now: the disclosure again, then Android's prompt. */
export function showDisclosure() {
  useLocationStatus.setState({ phase: "disclose" });
}

/**
 * @typedef {import("@/shared/native/backgroundLocation.js").Ping} Ping
 * @param {string} routeId @param {Ping[]} pings
 */
async function postPings(routeId, pings) {
  const body = { route_id: routeId, pings };
  if (!NATIVE || MOCK) return request(PATH, { method: "POST", body });
  // Android throttles the WebView's own requests once the app has been in the background for about
  // five minutes, so the pings go through the native HTTP client with the same Bearer sign-in.
  const answer = await withPlugin(
    () => import("@capacitor/core"),
    async ({ CapacitorHttp }) => {
      const call = () =>
        CapacitorHttp.post({
          url: API_BASE + PATH,
          headers: {
            accept: "application/json",
            "accept-language": i18n.language,
            "content-type": "application/json",
            ...authHeaders(),
          },
          data: body,
        });
      let res = await call();
      if (res.status === 401 && (await refresh())) res = await call();
      return { status: res.status, data: res.data }; // plain values: never the plugin or its response
    },
  );
  if (!answer || answer.status < 400) return answer?.data ?? null;
  const problem = answer.data && typeof answer.data === "object" ? answer.data : {};
  throw new ApiError({ ...problem, status: answer.status });
}

/**
 * Collects the phone's position and sends it every 15 s in batches of up to 20, oldest first (a
 * backlog after a dead zone goes out in batches once there is signal). Returns a function that stops
 * it. On the phone a location update also triggers a send when 15 s have passed, in case Android has
 * slowed the WebView's timers in the background.
 * @param {string} routeId
 * @param {{ onDenied?: () => void, post?: typeof postPings }} [options]
 */
export function startPinging(routeId, { onDenied, post = postPings } = {}) {
  /** @type {Ping[]} */
  let buffer = [];
  let last = 0;
  let lastSend = 0;
  let sending = false;
  let stopped = false;
  const send = async () => {
    if (sending || stopped) return;
    sending = true;
    lastSend = Date.now();
    try {
      buffer = buffer.filter((p) => Date.now() - Date.parse(p.at) < MAX_AGE_MS);
      while (buffer.length > 0 && navigator.onLine && !stopped) {
        const pings = buffer.slice(0, BATCH);
        try {
          await post(routeId, pings);
          buffer = buffer.slice(pings.length);
        } catch (e) {
          // 409: the route is no longer in progress, so the backlog is useless and so is tracking.
          // 422: the server will refuse this batch every time, so it goes and the rest are sent
          // (toPing keeps values in range; this is the safety net, never a retry loop).
          // Anything else: try again later.
          if (e instanceof ApiError && e.status === 409) {
            buffer = [];
            stop();
          }
          if (e instanceof ApiError && e.status === 422) {
            console.warn("location: batch refused, dropped", pings.length, e.errors);
            buffer = buffer.slice(pings.length);
            continue;
          }
          return;
        }
      }
    } finally {
      sending = false;
    }
  };
  const stopTracking = startTracking({
    onPing: (ping) => {
      const at = Date.parse(ping.at);
      if (at - last < MIN_GAP_MS) return;
      last = at;
      buffer.push(ping);
      if (NATIVE && Date.now() - lastSend >= EVERY_MS) send();
    },
    onError: (error) => {
      if (error.kind === "denied") onDenied?.(); // the route works without it
    },
  });
  const timer = setInterval(send, EVERY_MS);
  function stop() {
    stopped = true;
    clearInterval(timer);
    stopTracking();
  }
  return stop;
}

/**
 * While a route is in progress, sends the phone's position (POST /v1/riders/me/location, M7 §3.3).
 * Nothing is sent before start or after complete. On the phone it keeps going with the app in the
 * background (a notification shows while it does).
 *
 * On the phone the permission is only checked here, never asked: when it is not granted the phase
 * becomes `disclose` and the rider shell shows the disclosure (disclosure.js), whose Continue asks
 * Android. A refusal or Not now is published in `useLocationStatus` for the banner, and coming back
 * from the settings screen checks again.
 * @param {string | undefined} routeId @param {boolean} active
 */
export function useLocationPings(routeId, active) {
  const [attempt, setAttempt] = useState(0);
  const phase = useLocationStatus((s) => s.phase);
  const on = !!routeId && active;
  // The phase belongs to one route in progress: it starts over when the route ends or changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new route id starts the phase over
  useEffect(() => {
    if (!on) return;
    return () => useLocationStatus.setState({ phase: "idle" });
  }, [routeId, on]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` checks again after the rider comes back from Settings
  useEffect(() => {
    if (!on) return;
    let current = true;
    checkBeforeTracking(useLocationStatus.getState().phase).then((next) => {
      if (current) useLocationStatus.setState({ phase: next });
    });
    return () => {
      current = false;
    };
  }, [routeId, on, attempt]);
  const tracking = on && phase === "tracking";
  useEffect(() => {
    if (!tracking || !routeId) return;
    return startPinging(routeId, {
      onDenied: () => useLocationStatus.setState({ phase: "denied" }),
    });
  }, [routeId, tracking]);
  const off = on && (phase === "denied" || phase === "declined");
  useEffect(() => {
    if (!off) return;
    // Only a leave-and-return counts (to Settings), not the resume that follows the permission dialog.
    let left = false;
    const retry = () => {
      if (document.visibilityState === "hidden") left = true;
      else if (left) setAttempt((n) => n + 1);
    };
    document.addEventListener("visibilitychange", retry);
    return () => document.removeEventListener("visibilitychange", retry);
  }, [off]);
}
