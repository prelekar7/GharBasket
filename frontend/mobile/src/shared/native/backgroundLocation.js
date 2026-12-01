// The rider's position while a route is in progress (M7 §3.3). In the Android app the community
// background-geolocation plugin keeps a foreground service running, so updates continue with the
// screen off or the app in the background (ADR-0034). On the web it is navigator.geolocation.
//
// The plugin never asks for the permission itself (`requestPermissions: false`): Google Play wants
// the rider to see GharBasket's own disclosure first (features/logistics/disclosure.js), and only
// then the Android prompt, through `requestLocationPermission`.
import i18n from "@/i18n.js";
import { NATIVE } from "@/lib/env.js";
import { withPlugin } from "./platform.js";

/** @typedef {{ at: string, lat: number, lng: number, accuracy_m: number, speed_mps: number | null, heading: number | null }} Ping */
/** @typedef {{ kind: "denied" | "failed" }} TrackingError `denied`: no location permission, so the UI can offer Open settings. */

/** @param {unknown} n */
const finite = (n) => typeof n === "number" && Number.isFinite(n);

/**
 * A position as the API takes it (PingIn), or null when it cannot be sent. The API refuses the
 * whole batch (422) for one value out of range, so: a bearing of 359.6° rounds to 0, not 360 (the
 * API allows 0 to 359); a speed or bearing the phone does not know (NaN, or -1 on some phones) or
 * above 100 m/s is sent as null; a ping without a usable position or with an accuracy outside 0 to
 * 10 000 m is dropped (the server drops anything worse than 200 m anyway).
 * @param {{ time: number, lat: unknown, lng: unknown, accuracy: unknown, speed: unknown, heading: unknown }} raw
 * @returns {Ping | null}
 */
export function toPing({ time, lat, lng, accuracy, speed, heading }) {
  if (!finite(lat) || !finite(lng) || !finite(accuracy)) return null;
  const [y, x, acc] = /** @type {number[]} */ ([lat, lng, accuracy]);
  if (Math.abs(y) > 90 || Math.abs(x) > 180 || acc < 0 || Math.round(acc) > 10_000) return null;
  const s = /** @type {number} */ (speed);
  const h = /** @type {number} */ (heading);
  return {
    at: new Date(time).toISOString(),
    lat: y,
    lng: x,
    accuracy_m: Math.round(acc),
    speed_mps: finite(speed) && s >= 0 && s <= 100 ? s : null,
    heading: finite(heading) && h >= 0 ? Math.round(h) % 360 : null,
  };
}

/** Metres the phone must move before the plugin reports again (the server also drops pings under 5 s apart). */
const DISTANCE_FILTER_M = 10;

/** @typedef {import("@capacitor-community/background-geolocation").BackgroundGeolocationPlugin} Plugin */

/** The plugin ships no JavaScript, only types: it is registered by name (its README). */
/** @type {Plugin | undefined} */
let plugin;
/**
 * Runs `use` with the plugin inside the Android app. The plugin never leaves `use` as a value
 * (see withPlugin), and is registered once.
 * @template T
 * @param {(plugin: Plugin) => Promise<T>} use
 */
function withTracker(use) {
  return withPlugin(
    () => import("@capacitor/core"),
    ({ registerPlugin }) => {
      /** @type {Plugin} */
      const registered = plugin ?? registerPlugin("BackgroundGeolocation");
      plugin = registered;
      return use(registered);
    },
  );
}

/** @typedef {"granted" | "prompt" | "denied"} LocationPermission `denied`: Android will not ask again, only Settings can allow it. */

/**
 * Capacitor's state of the plugin's `location` alias (ACCESS_FINE + ACCESS_COARSE) as one of three.
 * `prompt-with-rationale` (refused once, Android may still ask) counts as `prompt`.
 * @param {{ location?: string } | undefined} states
 * @returns {LocationPermission}
 */
function toPermission(states) {
  const state = states?.location;
  if (state === "granted") return "granted";
  if (state === "denied") return "denied";
  return "prompt";
}

/**
 * Capacitor's Plugin base class gives every plugin with an @Permission alias `checkPermissions`
 * and `requestPermissions` (@capacitor/android Plugin.java); this plugin's types do not list them.
 * @typedef {{
 *   checkPermissions: () => Promise<{ location?: string }>,
 *   requestPermissions: (options: { permissions: string[] }) => Promise<{ location?: string }>,
 * }} PermissionMethods
 */

/**
 * Whether the app may read the position, without asking. On the web it is always `granted`: the
 * browser asks on its own, and a PWA has no location in the background to disclose.
 * @returns {Promise<LocationPermission>}
 */
export async function locationPermission() {
  if (!NATIVE) return "granted";
  try {
    return toPermission(
      await withTracker((tracker) =>
        /** @type {PermissionMethods} */ (/** @type {unknown} */ (tracker)).checkPermissions(),
      ),
    );
  } catch {
    return "prompt";
  }
}

/**
 * Shows Android's location prompt. Call it only after the rider has accepted the disclosure
 * (features/logistics/disclosure.js). When Android will not ask again it answers `denied` at once.
 * @returns {Promise<LocationPermission>}
 */
export async function requestLocationPermission() {
  if (!NATIVE) return "granted";
  try {
    return toPermission(
      await withTracker((tracker) =>
        /** @type {PermissionMethods} */ (/** @type {unknown} */ (tracker)).requestPermissions({
          permissions: ["location"],
        }),
      ),
    );
  } catch {
    return "denied";
  }
}

/**
 * Starts watching the position. On the phone, call it only once `locationPermission` is `granted`:
 * the plugin does not ask, it reports `denied`. Returns at once; the function it returns stops the
 * watch (on the phone, also when the stop comes before the plugin has finished starting).
 * @param {{ onPing: (ping: Ping) => void, onError?: (error: TrackingError) => void }} handlers
 * @returns {() => void}
 */
export function startTracking({ onPing, onError }) {
  return NATIVE ? watchNative(onPing, onError) : watchWeb(onPing);
}

/** @param {(ping: Ping) => void} onPing */
function watchWeb(onPing) {
  if (!("geolocation" in navigator)) return () => {};
  const watch = navigator.geolocation.watchPosition(
    ({ timestamp, coords }) => {
      const ping = toPing({
        time: timestamp,
        lat: coords.latitude,
        lng: coords.longitude,
        accuracy: coords.accuracy,
        speed: coords.speed,
        heading: coords.heading,
      });
      if (ping) onPing(ping);
    },
    () => {}, // no permission or no fix: the route works without it
    { enableHighAccuracy: true, maximumAge: 5000 },
  );
  return () => navigator.geolocation.clearWatch(watch);
}

/**
 * @param {(ping: Ping) => void} onPing
 * @param {((error: TrackingError) => void) | undefined} onError
 */
function watchNative(onPing, onError) {
  let stopped = false;
  /** @type {string | null} */
  let watcherId = null;
  const started = withTracker(async (tracker) => {
    watcherId = await tracker.addWatcher(
      {
        backgroundTitle: i18n.t("rider.location.notificationTitle"),
        backgroundMessage: i18n.t("rider.location.notificationBody"),
        requestPermissions: false, // asked only after the disclosure (requestLocationPermission)
        stale: false,
        distanceFilter: DISTANCE_FILTER_M,
      },
      (position, error) => {
        if (stopped) return;
        if (error)
          return onError?.({ kind: error.code === "NOT_AUTHORIZED" ? "denied" : "failed" });
        if (!position) return;
        const ping = toPing({
          time: position.time ?? Date.now(),
          lat: position.latitude,
          lng: position.longitude,
          accuracy: position.accuracy,
          speed: position.speed,
          heading: position.bearing,
        });
        if (ping) onPing(ping);
      },
    );
  }).catch(() => onError?.({ kind: "failed" }));
  return () => {
    stopped = true;
    // A stop that comes while the plugin is still starting waits for the watcher id, so the
    // notification does not stay behind.
    started.then(() => {
      const id = watcherId;
      watcherId = null;
      if (id) withTracker((tracker) => tracker.removeWatcher({ id })).catch(() => {});
    });
  };
}

/** Opens the app's settings page so the rider can allow location (after a `denied`). Does nothing on the web. */
export function openLocationSettings() {
  return withTracker((tracker) => tracker.openSettings()).catch(() => {});
}
