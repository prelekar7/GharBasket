"use server";

import { refresh } from "next/cache";
import { ApiProblem, apiPatch, apiPost } from "@/lib/api.js";
import { currentHub } from "@/lib/hub.js";
import { fieldErrors, humanMessage } from "@/lib/ops-errors.js";

const VEHICLE_MESSAGES = {
  "request.version_mismatch":
    "Someone changed this vehicle. The page is up to date now. Try again.",
  "logistics.vehicle_not_found": "That vehicle is gone. The page is up to date now.",
};

/**
 * Adds a vehicle to the selected hub (`POST /v1/hubs/{id}/vehicles`, M7 §3.1). The caller makes one Idempotency-Key per
 * attempt and reuses it on retry. Field problems come back by field name, so the form can show each next to its input.
 * @param {string} idempotencyKey
 * @param {{ label: string, kind: string, registration?: string, capacity_kg?: number, capacity_crates?: number,
 *   capacity_tiffins?: number, default_rider_user_id?: string }} input
 * @returns {Promise<{ ok: true, label: string } | { ok: false, message: string, fields: Record<string, string> }>}
 */
export async function addVehicle(idempotencyKey, input) {
  const hub = await currentHub();
  try {
    const vehicle = await apiPost(`/v1/hubs/${encodeURIComponent(hub.id)}/vehicles`, input, {
      idempotencyKey,
    });
    refresh();
    return { ok: true, label: vehicle.label };
  } catch (e) {
    const fields = fieldErrors(e);
    const code = e instanceof ApiProblem ? e.code : "";
    if (code === "logistics.vehicle_label_taken")
      fields.label = "This label is already on the list.";
    if (code === "logistics.rider_invalid") {
      fields.default_rider_user_id = "That person is not an active rider of this hub.";
    }
    return {
      ok: false,
      fields,
      message: Object.keys(fields).length ? "" : humanMessage(e),
    };
  }
}

/**
 * Changes a vehicle (`PATCH /v1/vehicles/{id}`, M7 §3.1; hub manager): any field of the add form, and `active` to
 * deactivate or activate it (vehicles are never deleted). Only the fields in `patch` are sent; `null` clears the
 * registration or the default rider. `If-Match` carries the version the screen read, so a vehicle someone else
 * changed in the meantime is refused (412) and the page is read again. A change applies to the next solve, never to a
 * route already published.
 * @param {string} id
 * @param {number} version
 * @param {{ label?: string, kind?: string, registration?: string | null, capacity_kg?: number, capacity_crates?: number,
 *   capacity_tiffins?: number, default_rider_user_id?: string | null, active?: boolean }} patch
 * @returns {Promise<{ ok: true, label: string } | { ok: false, message: string, fields: Record<string, string> }>}
 */
export async function updateVehicle(id, version, patch) {
  try {
    const vehicle = await apiPatch(`/v1/vehicles/${encodeURIComponent(id)}`, patch, {
      headers: { "if-match": `"${version}"` },
    });
    refresh();
    return { ok: true, label: vehicle.label };
  } catch (e) {
    const fields = fieldErrors(e);
    if (e instanceof ApiProblem) {
      if (e.code === "request.version_mismatch") refresh();
      if (e.code === "logistics.vehicle_label_taken")
        fields.label = "This label is already on the list.";
      if (e.code === "logistics.rider_invalid") {
        fields.default_rider_user_id = "That person is not an active rider of this hub.";
      }
      if (e.code === "logistics.capacity_invalid") {
        const field = typeof e.extra.field === "string" ? e.extra.field : "capacity_crates";
        fields[field] = "A vehicle of this kind must carry at least 1.";
      }
    }
    return {
      ok: false,
      fields,
      message: Object.keys(fields).length ? "" : humanMessage(e, VEHICLE_MESSAGES),
    };
  }
}
