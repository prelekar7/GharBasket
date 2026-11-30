import { ApiProblem } from "../api.js";
import { fieldMessages } from "../problem-fields.js";
import { isNotShipped, NOT_SHIPPED_MESSAGE } from "../proposal.js";

/**
 * What a Server Action hands back: the data, or a sentence a person can read. Actions never throw an
 * API problem at the browser and never show its code; they translate it here and the view shows
 * the message with a way to try again.
 * @template T
 * @typedef {{ ok: true, data: T } | { ok: false, message: string, fields: Record<string, string> }} Outcome
 */

/** Plain-words messages for the problem codes the admin pages can meet. */
const MESSAGES = /** @type {Record<string, string>} */ ({
  "auth.forbidden": "You don't have permission to do this.",
  "community.boundary_invalid":
    "The boundary must be one closed shape of 4 to 500 corners inside India that does not cross itself.",
  "community.slug_taken": "That name is busy right now. Try again in a moment.",
  "community.society_not_found": "That society is no longer on the list. Reload the page.",
  "community.captain_not_found": "That appointment is no longer on the list. Reload the page.",
  "community.captain_exists": "This society already has a captain. Choose to replace her.",
  "community.already_captain": "She is already the captain of another society. End that first.",
  "community.captain_already_ended": "That appointment has already ended. Reload the page.",
  "community.partner_not_eligible":
    "Only an active captain partner of this society's hub can be appointed.",
  "community.captain_not_resident":
    "A captain lives in the society she serves, and her home is in another one.",
  "community.request_not_found": "That request is no longer on the list. Reload the page.",
  "community.request_closed": "Someone has already handled this request. Reload the page.",
  "identity.user_not_found": "No account has that number yet. They need to sign in once first.",
  "identity.invalid_scope": "That role needs a hub (or other place) chosen, and admins take none.",
  "identity.role_exists": "They already have this role.",
  "identity.scope_required": "Choose a hub for this role.",
  "identity.role_not_found": "That role was already removed.",
  "identity.role_not_removable": "This role is managed under Partners and KYC.",
  "identity.cannot_remove_own_admin": "You can't remove your own admin role.",
  "hub_ops.slug_taken": "A hub with that name already exists.",
  "hubs.not_found": "That hub is no longer on the list. Reload the page.",
  "catalog.menu_not_found": "That menu is no longer on the list. Reload the page.",
  "catalog.menu_not_submitted": "This menu was already handled. Reload the page.",
  "catalog.menu_not_decided": "This menu is already waiting for approval. Reload the page.",
  "catalog.menu_closed":
    "The order-by time for this menu has passed, so it can no longer be changed.",
  "catalog.menu_invalid":
    "This menu cannot be approved: its product or a recipe is switched off, or its price is not above 0.",
  "hub_ops.hub_not_found": "That hub is no longer on the list. Reload the page.",
  "request.version_mismatch": "Someone changed this hub. Reload the page and try again.",
  "request.idempotency_mismatch": "That did not go through. Try again.",
});

/**
 * Runs an API call for a Server Action and turns an API problem into an `Outcome`.
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<Outcome<T>>}
 */
export async function safely(run) {
  try {
    return { ok: true, data: await run() };
  } catch (error) {
    if (!(error instanceof ApiProblem)) throw error;
    const fields = fieldMessages(error.errors);
    const first = Object.values(fields)[0];
    const message =
      (isNotShipped(error) ? NOT_SHIPPED_MESSAGE : undefined) ??
      MESSAGES[error.code] ??
      first ??
      (error.status >= 500
        ? "Something went wrong on our side. Please try again."
        : "That did not work. Check it and try again.");
    return { ok: false, message, fields };
  }
}

/**
 * Whether a page read was refused because this role may not see the page.
 * @param {unknown} error
 */
export const isForbidden = (error) => error instanceof ApiProblem && error.status === 403;
