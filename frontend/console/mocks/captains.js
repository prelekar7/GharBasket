// Captain appointment mocks (M9 §3.2): the real contract for the console's society page.
//   GET  /v1/societies/{id}/captains?status=       { items: [Captain] }, newest first              (hub manager, admin)
//   POST /v1/societies/{id}/captains { partner_id, replace? }   201 Captain; 409 captain_exists, already_captain;
//                                                    422 partner_not_eligible, captain_not_resident; Idempotency-Key
//   POST /v1/captains/{id}/end { reason, note? }    200 Captain (ended); 409 captain_already_ended; Idempotency-Key
// Story: Meena tai serves Sunrise Towers (appointed automatically when she was verified; Rekha tai served before her), and
// Krishna Kunj has no captain, so Savita tai (verified, lives there) can be appointed. The mock takes a partner's
// `requested_society` as the society she lives in (the real API checks her household).
import { HttpResponse, http } from "msw";
import { societies } from "./adminCommunity.js";
import { deny, istDay } from "./adminShared.js";
import { KHARGHAR_HUB_ID } from "./hubs.js";
import { SOCIETY_ID } from "./ids.js";
import { partnersStore } from "./partners.js";
import { idempotent, mockStore, mockUuid, problem, roleOf } from "./util.js";

const STAFF = ["admin", "hub_manager"];
const REASONS = ["stepped_down", "hub_decision"];

/**
 * @typedef {{ id: string, society_id: string, hub_id: string, user_id: string, partner_id: string, display_name: string,
 *   photo_url: null, status: "active" | "ended", since: string, until: string | null, appointed_by: "auto" | "hub",
 *   end_reason: "stepped_down" | "replaced" | "hub_decision" | "suspended" | null }} Captain
 */

const captains = () =>
  mockStore("captains", () => {
    /** @type {Captain[]} */
    const list = [
      {
        id: mockUuid("b500", 1),
        society_id: SOCIETY_ID["sunrise-towers"],
        hub_id: KHARGHAR_HUB_ID,
        user_id: mockUuid("b310", 90),
        partner_id: mockUuid("b300", 90),
        display_name: "Rekha tai",
        photo_url: null,
        status: "ended",
        since: istDay(-120, 9, 0),
        until: istDay(-45, 18, 0),
        appointed_by: "hub",
        end_reason: "stepped_down",
      },
      {
        id: mockUuid("b500", 2),
        society_id: SOCIETY_ID["sunrise-towers"],
        hub_id: KHARGHAR_HUB_ID,
        user_id: mockUuid("b310", 3),
        partner_id: mockUuid("b300", 3),
        display_name: "Meena tai",
        photo_url: null,
        status: "active",
        since: istDay(-44, 10, 0),
        until: null,
        appointed_by: "auto",
        end_reason: null,
      },
    ];
    return list;
  });

/** The society, if this role may manage it: an admin any, a hub manager those of the seed hub. @param {Request} request @param {unknown} id */
const societyOf = (request, id) => {
  const s = societies().find((x) => x.id === id);
  return s && (roleOf(request) === "admin" || s.hub?.id === KHARGHAR_HUB_ID) ? s : null;
};

export const captainsHandlers = [
  http.get("*/v1/societies/:id/captains", ({ request, params }) => {
    const refused = deny(request, STAFF);
    if (refused) return refused;
    if (!societyOf(request, params.id)) {
      return problem(404, "community.society_not_found", "No such society");
    }
    const status = new URL(request.url).searchParams.get("status");
    const items = captains()
      .filter((c) => c.society_id === params.id && (!status || c.status === status))
      .toSorted((a, b) => b.since.localeCompare(a.since));
    return HttpResponse.json({ items });
  }),

  http.post(
    "*/v1/societies/:id/captains",
    ({ request, params }) =>
      deny(request, STAFF) ??
      idempotent(request, (body) => {
        const society = societyOf(request, params.id);
        if (!society) return problem(404, "community.society_not_found", "No such society");
        const partner = partnersStore().find((p) => p.id === body?.partner_id);
        if (
          !partner ||
          partner.kind !== "captain" ||
          partner.status !== "active" ||
          partner.hub_id !== society.hub?.id
        ) {
          return problem(
            422,
            "community.partner_not_eligible",
            "Only an active captain partner of this hub can be appointed",
          );
        }
        if (partner.requested_society?.id !== society.id) {
          return problem(
            422,
            "community.captain_not_resident",
            "A captain lives in the society she serves",
          );
        }
        const active = captains().filter((c) => c.status === "active");
        const hers = active.find((c) => c.partner_id === partner.id);
        if (hers) {
          return problem(
            409,
            hers.society_id === society.id
              ? "community.captain_exists"
              : "community.already_captain",
            "This partner is already a captain",
          );
        }
        const current = active.find((c) => c.society_id === society.id);
        if (current && body?.replace !== true) {
          return problem(409, "community.captain_exists", "This society has a captain", {
            captain_id: current.id,
          });
        }
        const now = new Date().toISOString();
        if (current) {
          current.status = "ended";
          current.until = now;
          current.end_reason = "replaced";
        }
        /** @type {Captain} */
        const captain = {
          id: mockUuid("b500", captains().length + 1),
          society_id: society.id,
          hub_id: /** @type {string} */ (society.hub?.id),
          user_id: partner.user_id,
          partner_id: partner.id,
          display_name: partner.display_name,
          photo_url: null,
          status: "active",
          since: now,
          until: null,
          appointed_by: "hub",
          end_reason: null,
        };
        captains().push(captain);
        return HttpResponse.json(captain, { status: 201 });
      }),
  ),

  http.post(
    "*/v1/captains/:id/end",
    ({ request, params }) =>
      deny(request, STAFF) ??
      idempotent(request, (body) => {
        const captain = captains().find((c) => c.id === params.id);
        if (!captain || !societyOf(request, captain.society_id)) {
          return problem(404, "community.captain_not_found", "No such appointment");
        }
        if (!REASONS.includes(body?.reason)) {
          return problem(422, "request.invalid", "Pick a reason", {
            errors: [{ field: "reason", message: "Pick stepped_down or hub_decision" }],
          });
        }
        if (captain.status === "ended") {
          return problem(409, "community.captain_already_ended", "This appointment has ended");
        }
        captain.status = "ended";
        captain.until = new Date().toISOString();
        captain.end_reason = body.reason;
        return HttpResponse.json(captain);
      }),
  ),
];
