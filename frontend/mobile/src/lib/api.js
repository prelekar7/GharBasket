// API client for the frozen auth contract (docs/modules/M1-identity.md §3.1 and Part 3).
// Web (PWA): same-origin relative /v1, httpOnly cookies, `X-GB-Client: web`; JS never sees tokens.
// Native (Capacitor, `--mode native`): absolute VITE_API_BASE_URL, `Authorization: Bearer`.
// On the dev server only, VITE_API_MOCK=true answers from MSW handlers (see lib/env.js).
// Replace with the generated frontend/packages/api-client after `just gen-api`; never hand-edit it.
import i18n from "@/i18n.js";
import { API_BASE as BASE, MOCK, NATIVE } from "@/lib/env.js";
import { tokens } from "@/lib/tokens.js";

/** @typedef {"customer" | "captain" | "kitchen_partner" | "rider" | "packer"} FieldRole */
/** @typedef {{ role: string, scope_type: "society" | "hub" | "ngo" | null, scope_id: string | null, status: "applied" | "kyc_pending" | "verified" | "suspended" }} RoleGrant */
/** @typedef {{ id: string, phone_e164: string, name: string | null, locale: "en-IN" | "hi-IN" | "mr-IN", senior_mode: boolean }} UserOut */
/** @typedef {{ access_token: string | null, access_expires_in: number, refresh_token: string | null, is_new_user: boolean, deletion_cancelled?: boolean, user: UserOut }} ExchangeOut */
/** @typedef {{ firebaseIdToken?: string, devPhone?: string, keepAccount?: boolean }} ExchangeInput */
/** @typedef {{ access_token: string | null, access_expires_in: number, refresh_token: string | null }} TokensOut */
/** @typedef {{ loc: (string | number)[], message: string, type: string }} FieldProblem */

const STANDARD_MEMBERS = new Set([
  "type",
  "title",
  "status",
  "detail",
  "code",
  "instance",
  "request_id",
  "errors",
]);

/**
 * An RFC 9457 problem+json response, the same shape as ApiProblem in packages/api-client (kept as
 * `ApiError` here: nearly every consumer imports that name). Branch on `code`, never on the text.
 */
export class ApiError extends Error {
  /** @param {{ title?: string, status: number, code?: string, detail?: string, request_id?: string, errors?: FieldProblem[] } & Record<string, unknown>} problem the problem body plus the HTTP status */
  constructor(problem) {
    const code = typeof problem.code === "string" ? problem.code : `http.${problem.status}`;
    super(problem.detail ?? problem.title ?? code);
    this.name = "ApiError";
    this.status = problem.status;
    this.code = code;
    this.title = problem.title;
    this.detail = problem.detail;
    /** Extension members, e.g. `household_id` on identity.household_exists, `room_paise` on billing.wallet_limit. */
    this.extra = Object.fromEntries(
      Object.entries(problem).filter(([key]) => !STANDARD_MEMBERS.has(key)),
    );
    /** Field errors of `request.invalid` (422). */
    this.errors = Array.isArray(problem.errors) ? problem.errors : [];
    this.requestId = typeof problem.request_id === "string" ? problem.request_id : null;
  }

  /** @param {Response} res */
  static async from(res) {
    const type = res.headers.get("content-type") ?? "";
    const body = type.includes("json") ? await res.json().catch(() => ({})) : {};
    return new ApiError({ ...(body && typeof body === "object" ? body : {}), status: res.status });
  }
}

/**
 * The message of the first field error of a 422 whose `loc` ends in `name` (the body is
 * `["body", "phone"]`, so "phone" finds it), or undefined.
 * @param {unknown} problem anything: only an ApiError has field errors
 * @param {string} name
 */
export function fieldError(problem, name) {
  if (!(problem instanceof ApiError)) return undefined;
  return problem.errors.find((e) => e.loc.at(-1) === name)?.message;
}

/**
 * `role`: the X-Active-Role to send instead of the current one. The outbox replays an action under
 * the role it was saved under: the server checks only the role in the header (permissions.py), so
 * a captain's handover replayed after she switched to customer would be refused for good.
 * @typedef {{ method?: string, body?: unknown, headers?: Record<string, string>, signal?: AbortSignal, role?: string | null }} RequestOptions
 */

/** @type {string | null} */
let activeRole = null;
/** `X-Active-Role: <role>:<scope_id>` (or just `<role>` when unscoped), set by the session store. */
export function setActiveRoleHeader(/** @type {string | null} */ value) {
  activeRole = value;
}
/** The X-Active-Role value calls are sent with now, or null. */
export const activeRoleHeader = () => activeRole;

let onExpired = () => {};
/** Called once a refresh has failed, so the app can show login. */
export function onSessionExpired(/** @type {() => void} */ fn) {
  onExpired = fn;
}

/**
 * The sign-in headers of every call: the active role, and the Bearer token (native) or the web
 * client marker. Exported for the rider's background pings, which go through CapacitorHttp.
 * @param {string | null} [role] the X-Active-Role to send, the current one by default
 * @returns {Record<string, string>}
 */
export function authHeaders(role = activeRole) {
  /** @type {Record<string, string>} */
  const headers = {};
  if (role) headers["x-active-role"] = role;
  if (NATIVE) {
    if (tokens.access) headers.authorization = `Bearer ${tokens.access}`;
  } else {
    headers["x-gb-client"] = "web";
  }
  return headers;
}

/**
 * @param {string} path
 * @param {RequestOptions} [init]
 */
async function send(path, { method = "GET", body, headers: extra, signal, role } = {}) {
  /** @type {Record<string, string>} */
  const headers = { accept: "application/json", "accept-language": i18n.language, ...extra };
  if (body !== undefined) headers["content-type"] = "application/json";
  Object.assign(headers, authHeaders(role ?? activeRole));
  const request = new Request(new URL(BASE + path, location.href), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: NATIVE ? "omit" : "same-origin",
    signal,
  });
  // `DEV` inline (as well as inside MOCK) lets the bundler drop the mocks from every build.
  if (import.meta.env.DEV && MOCK) {
    const { mockFetch } = await import("@/mocks/index.js");
    return mockFetch(request);
  }
  return fetch(request);
}

/**
 * Bumped by every sign-in. A request or refresh that started under an older number belongs to a
 * session that is gone: its late 401 must not wipe the tokens just saved, nor show login.
 */
let epoch = 0;

/** @type {Promise<boolean> | null} */
let refreshing = null;
/** Whether the last refresh failed because the session is over (401), not because the server was busy. */
let ended = false;
/** Whether the last refresh failed only because the server was busy (429, a cold-start 503, a Cloudflare check). */
let busy = false;

/**
 * POST /v1/auth/refresh, single-flight: one refresh at a time in this tab, and on the web one at a
 * time across tabs too (navigator.locks), so a rotating refresh token is never used twice.
 * @returns {Promise<boolean>} whether the session is valid again
 */
export function refresh() {
  refreshing ??= (async () => {
    const run = async () => {
      const started = epoch;
      busy = false;
      const refreshToken = await tokens.refreshToken();
      ended = NATIVE && !refreshToken;
      if (ended) return false;
      const res = await send("/v1/auth/refresh", {
        method: "POST",
        body: NATIVE ? { refresh_token: refreshToken } : {},
      });
      // Someone signed in while this was in flight: the answer is about the old refresh token.
      // Saving or clearing now would overwrite the new session, so drop it; the tokens are fresh.
      if (epoch !== started) {
        ended = false;
        return true;
      }
      // Only a 401 means the refresh token is dead. A 429 or a cold-start 503 keeps the
      // session, so a busy server never signs anyone out.
      ended = res.status === 401;
      busy = !res.ok && !ended;
      if (ended) await tokens.clear();
      if (!res.ok) return false;
      await tokens.save(await res.json());
      return true;
    };
    try {
      return !NATIVE && navigator.locks
        ? await navigator.locks.request("gb-refresh", run)
        : await run();
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/**
 * Whether an error from a call means "nobody is signed in": a 401 that a refresh could not fix
 * because the session is over. A 401 left over because the refresh itself got a 429 or a 503 does
 * not count, nor does any other error (a busy server, no network): they say nothing about the
 * session, so the app must not show login for them.
 * @param {unknown} e
 */
export function isSignedOut(e) {
  return e instanceof ApiError && e.status === 401 && !busy;
}

/** Whether the last refresh failed only because the server was busy, not because the session is over. */
export const refreshWasBusy = () => busy;

/** True from the start of a sign-out until the next sign-in, see `setSigningOut`. */
let signingOut = false;
/** The only calls a sign-out makes, and the exchange that starts the next session. */
const SIGN_OUT_PATHS = new Set([
  "/v1/auth/logout",
  "/v1/auth/logout-all",
  "/v1/me/push-token",
  "/v1/auth/exchange",
]);

/**
 * From the start of a sign-out until the next sign-in, screens that are still mounted must not hit
 * the API: their calls are refused here without a request, and a 401 that was already in flight is
 * neither refreshed nor reported as an expired session. It has to last past the sign-out itself:
 * clearing the query cache makes the screen that is still showing (Profile) refetch on its next
 * render, after the sign-out has finished (four 401s on the vivo phone). A successful exchange
 * turns it off.
 * @param {boolean} on
 */
export function setSigningOut(on) {
  signingOut = on;
}

/** @param {string} path */
const isSilenced = (path) => signingOut && !SIGN_OUT_PATHS.has(path);

/** Calls that must never trigger a refresh: they are how a session starts or renews. */
const NO_RETRY = new Set(["/v1/auth/exchange", "/v1/auth/refresh"]);

/**
 * Any API call. A 401 triggers one refresh and one retry; if that fails the session has expired.
 * Logout retries too: otherwise, after 15 idle minutes, it would get a 401, the server would never
 * clear the cookies, and the next person on this device would be signed back in.
 * @param {string} path
 * @param {RequestOptions} [init]
 */
export async function request(path, init) {
  if (isSilenced(path)) throw new ApiError({ status: 0, code: "auth.signing_out" });
  const started = epoch;
  let res = await send(path, init);
  if (res.status === 401 && !NO_RETRY.has(path) && !isSilenced(path)) {
    if (epoch !== started) {
      // Sent under the old session, answered after a new sign-in: just send it again.
      res = await send(path, init);
    } else if (await refresh()) {
      res = await send(path, init);
      if (res.status === 401) onExpired();
    } else if (ended) onExpired();
  }
  if (!res.ok) throw await ApiError.from(res);
  return res.status === 204 ? null : res.json();
}

/**
 * Opens a server-sent-events stream (`EventSource` cannot send Authorization, so the app reads the
 * response body itself; M7 §3.3). Same sign-in handling as `request`; the caller reads `res.body`
 * and aborts with `signal`.
 * @param {string} path @param {AbortSignal} signal
 */
export async function openStream(path, signal) {
  const init = { headers: { accept: "text/event-stream" }, signal };
  if (isSilenced(path)) throw new ApiError({ status: 0, code: "auth.signing_out" });
  let res = await send(path, init);
  if (res.status === 401 && !isSilenced(path)) {
    if (await refresh()) res = await send(path, init);
    if (res.status === 401) onExpired();
  }
  if (!res.ok) throw await ApiError.from(res);
  return res;
}

/**
 * POST /v1/auth/exchange with a Firebase ID token, or `dev_phone` against a local dev backend
 * only (never staging).
 * Single-flight: a second call while one runs gets the same answer, so a double submit never
 * creates two sessions.
 * A 409 `identity.deletion_pending` (the account is in its deletion grace period; `purge_on` is in
 * `error.extra`) is thrown as an ApiError and saves no tokens. The caller asks "Keep my account?"
 * and only on a yes repeats the call with `keepAccount: true` (M1 §3.5).
 * @param {ExchangeInput} input
 * @returns {Promise<ExchangeOut>}
 */
export function exchange(input) {
  exchanging ??= doExchange(input).finally(() => {
    exchanging = null;
  });
  return exchanging;
}

/** @type {Promise<ExchangeOut> | null} */
let exchanging = null;

/** @param {ExchangeInput} input */
async function doExchange({ firebaseIdToken, devPhone, keepAccount }) {
  const device = { platform: NATIVE ? "android" : "web", push_token: null };
  const body = {
    ...(firebaseIdToken ? { firebase_id_token: firebaseIdToken } : { dev_phone: devPhone }),
    device,
    ...(keepAccount ? { keep_account: true } : {}),
  };
  const out = await request("/v1/auth/exchange", { method: "POST", body });
  epoch++;
  signingOut = false; // a new session: its screens may call the API again
  await tokens.save(out);
  return out;
}

/** GET /v1/me @returns {Promise<UserOut & { roles: RoleGrant[] }>} */
export const me = () => request("/v1/me");

/**
 * POST /v1/auth/logout: this device only. The server ends the signed-in session and clears the
 * cookies; local tokens are cleared even if the call fails.
 */
export async function logout() {
  try {
    await request("/v1/auth/logout", { method: "POST" });
  } finally {
    await tokens.clear();
  }
}

/** POST /v1/auth/logout-all: every device of this user. */
export async function logoutAll() {
  try {
    await request("/v1/auth/logout-all", { method: "POST" });
  } finally {
    await tokens.clear();
  }
}
