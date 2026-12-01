// Staff-assisted account deletion (M1 §3.5): an admin schedules the deletion of a person who asked support
// (`POST /v1/admin/users/{id}/deletion`). The words and checks the Users page needs, kept here so they are tested.
import { shortDate } from "./dates.js";
import { formatRupees } from "./money.js";

/** How support checked the request came from the account's own number (the API's `verified_by`). */
export const VERIFIED_BY_OPTIONS = [
  { value: "call_to_registered_number", label: "We called the number and they confirmed" },
  { value: "message_from_registered_number", label: "They confirmed in a message from the number" },
  { value: "in_person_with_phone", label: "In person, with the phone" },
];

/** A partner's open work that blocks the deletion (`duties[].kind` on 409 deletion_blocked_open_duties). */
const DUTY_LABEL = /** @type {Record<string, (n: number) => string>} */ ({
  rider_route: (n) => `${n === 1 ? "A route" : `${n} routes`} for today or a coming day (rider)`,
  captain_bags: (n) => `${n === 1 ? "A bag" : `${n} bags`} still with her at the society (captain)`,
  kitchen_tiffins: (n) =>
    `${n === 1 ? "A tiffin" : `${n} tiffins`} accepted and not handed over (kitchen)`,
  packing: (n) => `${n === 1 ? "A bag" : `${n} bags`} being packed (packer)`,
});

// The API refuses a phone number or an email address in the reason or note (they stay in the support inbox,
// never in the audit log); the same rule here, so the admin hears it before sending.
const CONTACT_DETAIL = /@|(?<!\d)(?:\+?91[\s-]?|0)?[6-9](?:[\s-]?\d){9}(?!\d)/;
const NO_CONTACT = "Leave out phone numbers and email addresses; they stay in the support inbox.";

/**
 * The request body, or what to fix first.
 * @param {{ reason: string, verifiedBy: string, note: string }} input
 * @returns {{ body: { reason: string, verified_by: string, note?: string } } | { error: Record<string, string> }}
 */
export function deletionBody({ reason, verifiedBy, note }) {
  const tidy = (/** @type {string} */ s) => s.split(/\s+/).filter(Boolean).join(" ");
  const r = tidy(reason);
  const n = tidy(note);
  /** @type {Record<string, string>} */
  const error = {};
  if (r.length < 3) error.reason = "Say where the request came from, e.g. the ticket number.";
  else if (r.length > 200) error.reason = "Keep it under 200 characters.";
  else if (CONTACT_DETAIL.test(r)) error.reason = NO_CONTACT;
  if (n.length > 500) error.note = "Keep it under 500 characters.";
  else if (CONTACT_DETAIL.test(n)) error.note = NO_CONTACT;
  if (!VERIFIED_BY_OPTIONS.some((o) => o.value === verifiedBy))
    error.verifiedBy = "Choose how you checked it was them.";
  if (Object.keys(error).length) return { error };
  return { body: { reason: r, verified_by: verifiedBy, ...(n ? { note: n } : {}) } };
}

/**
 * Plain words for a refused deletion, with the partner's open work listed when that is the reason.
 * @param {string} code the problem's `code`
 * @param {Record<string, unknown>} extra the problem's extension members
 * @returns {{ message: string, duties: string[] }}
 */
export function deletionRefusal(code, extra) {
  if (code === "identity.deletion_blocked_open_duties") {
    const duties = Array.isArray(extra.duties) ? extra.duties : [];
    return {
      message:
        "They still have work others depend on. Ask their hub manager to hand it to someone else, then try again.",
      duties: duties.map((/** @type {{ kind: string, count: number }} */ d) =>
        (DUTY_LABEL[d.kind] ?? ((n) => `${d.kind} (${n})`))(d.count),
      ),
    };
  }
  const purgeOn = typeof extra.purge_on === "string" ? extra.purge_on : null;
  const messages = /** @type {Record<string, string>} */ ({
    "identity.staff_account": "This account has staff roles. Remove them above first.",
    "identity.deletion_already_scheduled": purgeOn
      ? `This account is already being deleted; it goes on ${shortDate(purgeOn)}.`
      : "This account is already being deleted.",
    "identity.account_blocked": "This account is blocked, so it can't be deleted here.",
    "identity.user_not_found": "That account no longer exists. Reload the page.",
    "identity.not_admin": "Your admin role has been removed. Sign in again.",
    "auth.forbidden": "You don't have permission to do this.",
    "request.invalid": NO_CONTACT,
  });
  return { message: messages[code] ?? "That did not work. Check it and try again.", duties: [] };
}

/**
 * What support writes back to the person (the app can't tell them: every device is signed out).
 * @param {{ purge_on: string, wallet_refund: { amount_paise: number } | null }} scheduled
 */
export function supportReply({ purge_on, wallet_refund }) {
  const refund = wallet_refund
    ? ` Your wallet balance of ${formatRupees(wallet_refund.amount_paise)} is on its way back to the UPI account or card you paid with.`
    : "";
  return (
    `We have scheduled the deletion of your GharBasket account, as you asked. You have been signed out on every device.${refund}` +
    ` Your account will be deleted on ${shortDate(purge_on)}. If you change your mind before then, sign in to GharBasket with your mobile number and choose "Keep my account".`
  );
}
