// The prominent disclosure before the rider's background location (Google Play's User Data and
// location policies; handbook 12.10). In the Android app, Android's location prompt never comes
// first: when the permission is not granted at route start, the rider sees GharBasket's own sheet
// (LocationDisclosure.jsx), and only Continue asks Android. Not now keeps the route going without
// sharing (M7 §3.3: the route works without location). Customers and captains never track, so
// they never see it. The web asks nothing here: the browser has its own prompt and a PWA shares
// nothing in the background.
import {
  locationPermission,
  requestLocationPermission,
} from "@/shared/native/backgroundLocation.js";

/** Bumped when the disclosure's wording changes in substance, so a new acceptance is recorded. */
export const DISCLOSURE_VERSION = 1;
const KEY = "gb-location-disclosure";
export const PRIVACY_URL = "https://gharbasket.co.in/privacy";

/**
 * Where location sharing stands for the route in progress:
 * - `idle`: no route in progress, or the permission is being checked;
 * - `disclose`: the disclosure sheet is showing (nothing asked of Android yet);
 * - `asking`: the rider chose Continue and Android's prompt is up;
 * - `tracking`: allowed, the position is being sent;
 * - `declined`: the rider chose Not now (the route goes on without sharing);
 * - `denied`: Android refused, or the permission was taken back (only Settings can allow it).
 * @typedef {"idle" | "disclose" | "asking" | "tracking" | "declined" | "denied"} Phase
 * @typedef {import("@/shared/native/backgroundLocation.js").LocationPermission} LocationPermission
 */

/**
 * The phase after checking the permission at route start (or on coming back to the app). Allowed:
 * tracking. Not allowed: the disclosure, unless the rider already said Not now or Android already
 * refused during this route; then the banner stays and offers the way back.
 * @param {Phase} phase @param {LocationPermission} permission
 * @returns {Phase}
 */
export function afterCheck(phase, permission) {
  if (permission === "granted") return "tracking";
  if (phase === "declined" || phase === "denied") return phase;
  return "disclose";
}

/**
 * Checks, without asking, whether tracking may start. Never shows Android's prompt.
 * @param {Phase} phase
 * @param {{ check?: () => Promise<LocationPermission> }} [deps]
 * @returns {Promise<Phase>}
 */
export async function checkBeforeTracking(phase, { check = locationPermission } = {}) {
  return afterCheck(phase, await check());
}

/**
 * Continue on the disclosure: records the acceptance, then (only then) shows Android's prompt.
 * @param {{ request?: () => Promise<LocationPermission>, storage?: Storage, now?: () => Date }} [deps]
 * @returns {Promise<Phase>} `tracking` when allowed, else `denied`
 */
export async function acceptDisclosure({
  request = requestLocationPermission,
  storage = globalThis.localStorage,
  now = () => new Date(),
} = {}) {
  rememberAcceptance(storage, now());
  return (await request()) === "granted" ? "tracking" : "denied";
}

/**
 * Keeps the rider's acceptance on this phone (version and time). It is a record, not a pass: the
 * disclosure shows again whenever the permission is not granted at route start.
 * @param {Storage | undefined} storage @param {Date} at
 */
export function rememberAcceptance(storage, at) {
  try {
    storage?.setItem(KEY, JSON.stringify({ version: DISCLOSURE_VERSION, at: at.toISOString() }));
  } catch {
    // Storage blocked: the disclosure still shows whenever it is needed.
  }
}

/**
 * The acceptance kept on this phone for the current wording, or null.
 * @param {Storage | undefined} [storage]
 * @returns {{ version: number, at: string } | null}
 */
export function acceptedDisclosure(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? "null");
    return saved?.version === DISCLOSURE_VERSION && typeof saved.at === "string" ? saved : null;
  } catch {
    return null;
  }
}
