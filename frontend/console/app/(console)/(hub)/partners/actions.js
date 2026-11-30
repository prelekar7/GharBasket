"use server";

import { refresh } from "next/cache";
import { ApiProblem, apiPost, apiPut } from "@/lib/api.js";
import { currentHub } from "@/lib/hub.js";
import { fieldErrors, humanMessage } from "@/lib/ops-errors.js";

/**
 * Decides an application (`POST /v1/partner-applications/{id}/decision`, M8 §3.1): approve (a kitchen also needs the
 * hygiene grade), or reject with a reason the applicant will see. One Idempotency-Key per decision; the caller reuses it
 * if the same decision is retried.
 * @param {string} id
 * @param {string} idempotencyKey
 * @param {{ outcome: "approve" | "reject", reason?: string, hygiene_grade?: string }} input
 * @returns {Promise<{ ok: true, status: string } | { ok: false, message: string, fields: Record<string, string> }>}
 */
export async function decideApplication(id, idempotencyKey, input) {
  try {
    const result = await apiPost(
      `/v1/partner-applications/${encodeURIComponent(id)}/decision`,
      input,
      {
        idempotencyKey,
      },
    );
    refresh();
    return { ok: true, status: result.status };
  } catch (e) {
    if (
      e instanceof ApiProblem &&
      ["partners.not_reviewable", "partners.documents_missing"].includes(e.code)
    ) {
      refresh();
    }
    const fields = fieldErrors(e);
    if (e instanceof ApiProblem && e.code === "partners.reason_required") {
      fields[input.outcome === "reject" ? "reason" : "hygiene_grade"] =
        input.outcome === "reject" ? "Tell the applicant why" : "Pick the hygiene grade";
    }
    return {
      ok: false,
      fields,
      message: Object.keys(fields).length
        ? ""
        : humanMessage(e, {
            "partners.not_reviewable":
              "Someone already decided this application. The list is up to date now.",
            "partners.documents_missing":
              "A required document is missing, so this person cannot be approved yet.",
            "partners.application_not_found": "That application is no longer on the list.",
          }),
    };
  }
}

/**
 * Five-minute links to an application's uploaded files (`POST /v1/kyc-documents/{id}/file-links`). Every call is
 * audit-logged by the API, so it is made only when the reviewer asks to see the files.
 * @param {string} documentId
 * @returns {Promise<{ ok: true, urls: string[] } | { ok: false, message: string }>}
 */
export async function fileLinks(documentId) {
  try {
    const { files } = await apiPost(
      `/v1/kyc-documents/${encodeURIComponent(documentId)}/file-links`,
      {},
    );
    return { ok: true, urls: files.map((/** @type {{ url: string }} */ f) => f.url) };
  } catch (e) {
    return { ok: false, message: humanMessage(e) };
  }
}

/**
 * Saves new partner rates (`PUT /v1/hubs/{id}/partner-rates`, M8 §3.6; admin, audit-logged). Rows are dated: a rate starts on
 * its `valid_from` (today or later) and the rate before it stays in force until then.
 * @param {string} hubId
 * @param {import("@/lib/rate-card.js").Rate[]} rates only the rates that changed
 * @returns {Promise<{ ok: true } | { ok: false, message: string }>}
 */
export async function saveRates(hubId, rates) {
  try {
    await apiPut(`/v1/hubs/${encodeURIComponent(hubId)}/partner-rates`, { rates });
    refresh();
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      message: humanMessage(e, {
        "partners.rate_invalid":
          "A rate or its start date is not allowed. The start date must be today or later.",
      }),
    };
  }
}

/**
 * Starts the application of a rider or packer who has no household (`POST /v1/hubs/{id}/partner-applications`, M8 §3.1):
 * the hub manager types the phone the person signed in to the app with. The person then uploads documents and takes
 * training from the app, as for any application. One Idempotency-Key per attempt; the caller reuses it on a retry.
 * @param {string} idempotencyKey
 * @param {{ kind: "rider" | "packer", phone_e164: string, display_name: string }} input
 * @returns {Promise<{ ok: true, id: string } | { ok: false, message: string, fields: Record<string, string> }>}
 */
export async function createApplication(idempotencyKey, input) {
  const hub = await currentHub();
  try {
    const created = await apiPost(
      `/v1/hubs/${encodeURIComponent(hub.id)}/partner-applications`,
      input,
      { idempotencyKey },
    );
    refresh();
    return { ok: true, id: created.id };
  } catch (e) {
    const fields = fieldErrors(e);
    if (e instanceof ApiProblem) {
      if (e.code === "partners.user_not_found")
        fields.phone =
          "Nobody has signed in to the app with this number. Ask them to sign in once, then add them.";
      if (e.code === "partners.display_name_invalid") fields.name = "Use 2 to 40 characters";
      if (e.code === "partners.already_applied") refresh();
    }
    if ("phone_e164" in fields) {
      delete fields.phone_e164;
      fields.phone = "Enter a 10-digit mobile number";
    }
    if ("display_name" in fields) {
      delete fields.display_name;
      fields.name = "Use 2 to 40 characters";
    }
    return {
      ok: false,
      fields,
      message: Object.keys(fields).length
        ? ""
        : humanMessage(e, {
            "partners.kind_invalid": "Only riders and packers are added this way.",
            "partners.already_applied":
              e instanceof ApiProblem && e.extra.partner_id
                ? "This person is already a partner of this kind."
                : "This person already has an open application. Find it in the lists below.",
            "auth.forbidden": "Only the hub manager or an admin can add an applicant.",
          }),
    };
  }
}
