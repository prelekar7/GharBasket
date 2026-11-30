"use server";

import { revalidatePath } from "next/cache";
import { ApiProblem, apiPatch, apiPost, apiPut } from "@/lib/api.js";
import { fieldMessages } from "@/lib/problem-fields.js";

/** @typedef {{ ok: true } | { ok: false, message: string, fields?: Record<string, string> }} Result */

/**
 * A problem as words for the person, with field errors when the API names them.
 * @param {unknown} e
 * @returns {Result}
 */
function failed(e) {
  if (!(e instanceof ApiProblem)) throw e;
  if (e.code === "community.drive_dates_invalid")
    return {
      ok: false,
      message: "Check the dates: a drive can’t start in the past or end before it starts.",
      fields: { ends_on: "Pick a date on or after the start (and not in the past)" },
    };
  if (e.status === 412 || e.status === 428)
    return {
      ok: false,
      message: "Someone changed this while you were editing. Close this and open it again.",
    };
  if (e.code === "community.drive_not_found" || e.code === "community.ngo_not_found")
    return { ok: false, message: "That is gone or not yours. The page is up to date now." };
  if (e.code === "community.ngo_does_not_accept")
    return { ok: false, message: "That NGO does not take items, so it can’t receive this drive." };
  if (e.status === 422)
    return {
      ok: false,
      message: "Some details need another look.",
      fields: fieldMessages(e.errors),
    };
  if (e.status === 403)
    return {
      ok: false,
      message: "You can’t do that here. Hub managers start drives for their own hub.",
    };
  return { ok: false, message: "We couldn’t save that. Nothing was changed; try again." };
}

/** "Diwali drive" + 2026 → "diwali-drive-2026". @param {string} name @param {string} startsOn */
const codeOf = (name, startsOn) =>
  `${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")}-${startsOn.slice(0, 4)}`;

/**
 * Starts a drive (POST /v1/admin/drives). The name and description go out as the typed text in all three
 * languages until the form takes translations; the multiplier applies to every item category.
 * @param {{ name: string, description: string, starts_on: string, ends_on: string, multiplier: number,
 *   scope: "platform" | "hub", codes: string[] }} drive
 * @param {string} hubId the hub selected in the top bar, for a hub drive
 * @param {string} idempotencyKey one per time the form was opened
 * @returns {Promise<Result>}
 */
export async function createDrive(drive, hubId, idempotencyKey) {
  const name = drive.name.trim();
  const description = drive.description.trim();
  const text = (/** @type {string} */ t) => ({ en: t, hi: t, mr: t });
  try {
    await apiPost(
      "/v1/admin/drives",
      {
        code: name ? codeOf(name, drive.starts_on || "0000") : "",
        name: text(name),
        description: description ? text(description) : null,
        scope: drive.scope,
        hub_id: drive.scope === "hub" ? hubId : null,
        society_id: null,
        codes: drive.codes,
        multiplier: drive.multiplier,
        starts_on: drive.starts_on,
        ends_on: drive.ends_on,
        ngo_id: null,
        goal_items: null,
      },
      { idempotencyKey },
    );
  } catch (e) {
    return failed(e);
  }
  revalidatePath("/drives");
  return { ok: true };
}

/**
 * Adds an NGO (POST /v1/admin/ngos, admin). It starts unverified; its coordinator is a role an admin grants
 * on Users and roles, not something typed here.
 * @param {{ name: string, kind: string, registration_ref: string }} ngo
 * @param {string} hubId the hub it will collect from
 * @param {string} idempotencyKey
 * @returns {Promise<Result>}
 */
export async function addNgo(ngo, hubId, idempotencyKey) {
  try {
    await apiPost(
      "/v1/admin/ngos",
      {
        name: ngo.name.trim(),
        kind: ngo.kind,
        hub_ids: [hubId],
        accepts: ["items", "food", "meals"],
        registration_ref: ngo.registration_ref.trim() || null,
        note: null,
      },
      { idempotencyKey },
    );
  } catch (e) {
    return failed(e);
  }
  revalidatePath("/drives");
  return { ok: true };
}

/** The `If-Match` the API wants for a change: the version the page read, quoted. @param {number} version */
const ifMatch = (version) => ({ headers: { "if-match": `"${version}"` } });

/**
 * Changes a point rate (PUT /v1/admin/point-rates/{code}, admin, audit-logged). It applies to donations verified from now on.
 * @param {string} code
 * @param {{ points: number, max_qty: number, label: Record<string, string> }} rate
 * @returns {Promise<Result>}
 */
export async function saveRate(code, rate) {
  try {
    await apiPut(`/v1/admin/point-rates/${encodeURIComponent(code)}`, rate);
  } catch (e) {
    const res = failed(e);
    // The API names a label's field by its language; the form calls them label_en, label_hi, label_mr.
    if (!res.ok && res.fields)
      res.fields = Object.fromEntries(
        Object.entries(res.fields).map(([k, v]) => [
          ["en", "hi", "mr"].includes(k) ? `label_${k}` : k,
          v,
        ]),
      );
    return res;
  }
  revalidatePath("/drives");
  return { ok: true };
}

/**
 * Changes an NGO (PATCH /v1/admin/ngos/{id}, admin, If-Match).
 * @param {string} id
 * @param {number} version the one the page read
 * @param {Record<string, unknown>} patch only the fields that changed
 * @returns {Promise<Result>}
 */
export async function saveNgo(id, version, patch) {
  try {
    await apiPatch(`/v1/admin/ngos/${encodeURIComponent(id)}`, patch, ifMatch(version));
  } catch (e) {
    return failed(e);
  }
  revalidatePath("/drives");
  return { ok: true };
}

/**
 * Changes a drive (PATCH /v1/admin/drives/{id}, If-Match) or cancels it (`{ state: "cancelled" }`: donations already
 * scheduled keep the multiplier).
 * @param {string} id
 * @param {number} version the one the page read
 * @param {Record<string, unknown>} patch
 * @returns {Promise<Result>}
 */
export async function saveDrive(id, version, patch) {
  try {
    await apiPatch(`/v1/admin/drives/${encodeURIComponent(id)}`, patch, ifMatch(version));
  } catch (e) {
    return failed(e);
  }
  revalidatePath("/drives");
  return { ok: true };
}
