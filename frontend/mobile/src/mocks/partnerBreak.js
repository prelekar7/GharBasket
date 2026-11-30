// M8 §3.3 pause and resume (docs/modules/M8-partners.md): `POST /v1/partners/{id}/pause` and
// `/resume` for a kitchen, a rider or a packer (a captain is 409 `partners.pause_not_allowed`).
// Pausing a paused partner, or resuming an active one, answers 200 and changes nothing. The status
// is kept per kind in localStorage, and the kitchen mock reads it for her own `GET /v1/partners/me`.
// A rider and a packer get their `GET /v1/partners/me` here (the kitchen and the captain have theirs).
import { HttpResponse, http } from "msw";
import { caller } from "./handlers.js";
import { HUB_ID } from "./packer.js";

const KEY = "gb-mock-partner-break";
/** Ids are UUIDs: the namespace picks the kind, the number the row (as in mocks/packer.js). @param {string} ns @param {number} n */
const uid = (ns, n) => `0199${ns}000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;

/** The seed's field people (backend/api/README.md): Arjun Pawar the rider, Kavita More the packer. */
const PEOPLE = /** @type {Record<string, { id: string, user_id: string, name: string }>} */ ({
  kitchen: { id: uid("8", 5), user_id: uid("9", 5), name: "Lata Shinde" },
  rider: { id: uid("8", 6), user_id: uid("9", 6), name: "Arjun Pawar" },
  packer: { id: uid("8", 7), user_id: uid("9", 7), name: "Kavita More" },
});

/** @returns {Record<string, "active" | "paused">} */
const load = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
};

/** A kind's status now. @param {string} kind */
export const breakStatus = (kind) => load()[kind] ?? "active";

/** @param {string} kind */
const partnerOut = (kind) => ({
  id: PEOPLE[kind].id,
  user_id: PEOPLE[kind].user_id,
  kind,
  hub_id: HUB_ID,
  display_name: PEOPLE[kind].name,
  photo_url: null,
  status: breakStatus(kind),
  rating: null,
  verified_at: "2026-09-01T04:00:00Z",
  suspension: null,
  version: 1,
});

const problem = (
  /** @type {number} */ status,
  /** @type {string} */ code,
  /** @type {string} */ title,
) =>
  HttpResponse.json(
    { type: "about:blank", title, status, code },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** The partner kind of the acting role header ("kitchen_partner:<hub>", "rider:<hub>"…). @param {Request} request */
const kindOf = (request) => {
  const role = request.headers.get("x-active-role")?.split(":")[0];
  return role === "kitchen_partner" ? "kitchen" : (role ?? "");
};

/** @param {"pause" | "resume"} action */
const change =
  (action) =>
  /** @param {{ request: Request, params: Record<string, any> }} ctx */
  ({ request, params }) => {
    if (!caller(request)) return problem(401, "auth.invalid_token", "Sign in again");
    if (!request.headers.get("idempotency-key"))
      return problem(400, "request.idempotency_key_required", "Idempotency-Key header is required");
    const kind = kindOf(request);
    if (kind === "captain")
      return problem(409, "partners.pause_not_allowed", "A captain cannot pause");
    if (!PEOPLE[kind] || PEOPLE[kind].id !== params.id)
      return problem(404, "partners.partner_not_found", "No such partner");
    localStorage.setItem(
      KEY,
      JSON.stringify({ ...load(), [kind]: action === "pause" ? "paused" : "active" }),
    );
    return HttpResponse.json(partnerOut(kind));
  };

export const breakHandlers = [
  http.get("*/v1/partners/me", ({ request }) => {
    const kind = kindOf(request);
    return kind === "rider" || kind === "packer"
      ? HttpResponse.json({ items: [partnerOut(kind)] })
      : undefined;
  }),
  http.post("*/v1/partners/:id/pause", change("pause")),
  http.post("*/v1/partners/:id/resume", change("resume")),
];
