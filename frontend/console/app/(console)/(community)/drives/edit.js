// What the Drives page sends when an admin or hub manager changes a point rate, an NGO or a drive (M9 sections 3.4 and 3.5).
// Pure helpers, no imports: the forms read text, these turn it into the API's bodies and say what is wrong in words.

/** The languages the API keeps a label in. */
export const LANGS = /** @type {const} */ (["en", "hi", "mr"]);

/**
 * `PUT /v1/admin/point-rates/{code}` (admin): points per kg or piece, the most one donation may declare, and the label in
 * each language. Whole pieces, or kilograms in halves for `max_qty` (M9 §3.4).
 * @param {{ points: string, max_qty: string, label: Record<string, string> }} form
 * @param {"kg" | "each"} unit
 * @returns {{ body: { points: number, max_qty: number, label: Record<string, string> } | null, errors: Record<string, string> }}
 */
export function rateBody(form, unit) {
  /** @type {Record<string, string>} */
  const errors = {};
  const points = /^\d{1,4}$/.test(form.points.trim()) ? Number(form.points) : Number.NaN;
  if (!(points >= 1 && points <= 1000)) errors.points = "A whole number from 1 to 1000";
  const qty = Number(form.max_qty.trim());
  const step = unit === "kg" ? 2 : 1;
  if (!(qty > 0 && qty <= 100 && Number.isInteger(qty * step) && form.max_qty.trim() !== ""))
    errors.max_qty = unit === "kg" ? "Up to 100 kg, in halves (0.5)" : "A whole number up to 100";
  for (const lang of LANGS) {
    const text = (form.label[lang] ?? "").trim();
    if (!text || text.length > 80) errors[`label_${lang}`] = "A name of 1 to 80 characters";
  }
  if (Object.keys(errors).length > 0) return { body: null, errors };
  return {
    body: {
      points,
      max_qty: qty,
      label: Object.fromEntries(LANGS.map((l) => [l, form.label[l].trim()])),
    },
    errors,
  };
}

/**
 * The fields of an NGO that changed, for `PATCH /v1/admin/ngos/{id}` (admin, `If-Match`). A field left as it was is not sent.
 * @param {{ name: string, kind: string, registration_ref: string | null, note: string | null, status: string,
 *   verified: boolean, accepts: string[] }} ngo
 * @param {{ name: string, kind: string, registration_ref: string, note: string, status: string, verified: boolean,
 *   accepts: string[] }} form
 * @returns {{ patch: Record<string, unknown> | null, errors: Record<string, string> }}
 */
export function ngoPatch(ngo, form) {
  /** @type {Record<string, string>} */
  const errors = {};
  const name = form.name.trim();
  if (!name || name.length > 120) errors.name = "A name of 1 to 120 characters";
  if (form.accepts.length === 0) errors.accepts = "Pick at least one thing it takes";
  if (form.note.length > 300) errors.note = "At most 300 characters";
  if (form.registration_ref.length > 60) errors.registration_ref = "At most 60 characters";
  if (Object.keys(errors).length > 0) return { patch: null, errors };
  /** @type {Record<string, unknown>} */
  const patch = {};
  if (name !== ngo.name) patch.name = name;
  if (form.kind !== ngo.kind) patch.kind = form.kind;
  if (form.registration_ref.trim() !== (ngo.registration_ref ?? ""))
    patch.registration_ref = form.registration_ref.trim() || null;
  if (form.note.trim() !== (ngo.note ?? "")) patch.note = form.note.trim() || null;
  if (form.status !== ngo.status) patch.status = form.status;
  if (form.verified !== ngo.verified) patch.verified = form.verified;
  if ([...form.accepts].sort().join() !== [...ngo.accepts].sort().join())
    patch.accepts = form.accepts;
  return { patch, errors };
}

/**
 * A drive's name and description in each language, as the page reads them.
 * @typedef {{ name: Record<string, string>, description: Record<string, string> | null }} DriveTexts
 */

/**
 * The fields of a drive that changed, for `PATCH /v1/admin/drives/{id}` (`If-Match`). A running drive's dates may only be
 * extended (its start stays, its end may only move later); an upcoming drive's dates are free; an ended or cancelled drive
 * keeps its dates. The multiplier is 1.0 to 3.0 with one decimal. The name and description are kept in all three languages
 * (`drive.texts`, read with Accept-Language): they go out together, and only when one of the six texts changed. A
 * description left blank in every language is `null`.
 * @param {{ state: string, starts_on: string, ends_on: string, multiplier: number, goal_items: number | null,
 *   ngo: { id: string } | null, texts: DriveTexts }} drive
 * @param {{ starts_on: string, ends_on: string, multiplier: string, goal_items: string, ngo_id: string,
 *   name: Record<string, string>, description: Record<string, string> }} form
 * @param {string} today IST date
 * @returns {{ patch: Record<string, unknown> | null, errors: Record<string, string> }}
 */
export function drivePatch(drive, form, today) {
  /** @type {Record<string, string>} */
  const errors = {};
  const mult10 = /^\d(\.\d)?$/.test(form.multiplier.trim())
    ? Math.round(Number(form.multiplier) * 10)
    : Number.NaN;
  if (!(mult10 >= 10 && mult10 <= 30))
    errors.multiplier = "From 1 to 3, one decimal (for example 1.5)";
  const goalText = form.goal_items.trim();
  const goal = goalText === "" ? null : /^\d{1,6}$/.test(goalText) ? Number(goalText) : Number.NaN;
  if (goal !== null && !(goal >= 1 && goal <= 100000))
    errors.goal_items = "Leave empty, or 1 to 100,000 items";
  for (const lang of LANGS) {
    const name = form.name[lang].trim();
    if (!name || name.length > 80) errors[`name_${lang}`] = "A name of 1 to 80 characters";
    if (form.description[lang].trim().length > 500)
      errors[`description_${lang}`] = "At most 500 characters";
  }
  const written = LANGS.filter((l) => form.description[l].trim() !== "").length;
  if (written > 0 && written < LANGS.length)
    for (const lang of LANGS)
      if (!form.description[lang].trim())
        errors[`description_${lang}`] = "Write it in every language, or clear all three";
  const running = drive.state === "running";
  if (form.ends_on < form.starts_on) errors.ends_on = "The end can’t be before the start";
  else if (running && form.ends_on < drive.ends_on)
    errors.ends_on = "A running drive can only be extended";
  else if (drive.state === "upcoming" && form.starts_on < today)
    errors.starts_on = "An upcoming drive can’t start in the past";
  if (Object.keys(errors).length > 0) return { patch: null, errors };
  /** @type {Record<string, unknown>} */
  const patch = {};
  const texts = (/** @type {Record<string, string>} */ t) =>
    Object.fromEntries(LANGS.map((l) => [l, t[l].trim()]));
  const was = (/** @type {Record<string, string> | null} */ t) => (t ? texts(t) : null);
  const name = texts(form.name);
  if (JSON.stringify(name) !== JSON.stringify(was(drive.texts.name))) patch.name = name;
  const description = written === 0 ? null : texts(form.description);
  if (JSON.stringify(description) !== JSON.stringify(was(drive.texts.description)))
    patch.description = description;
  if (!running && form.starts_on !== drive.starts_on) patch.starts_on = form.starts_on;
  if (form.ends_on !== drive.ends_on) patch.ends_on = form.ends_on;
  if (mult10 !== Math.round(drive.multiplier * 10)) patch.multiplier = mult10 / 10;
  if (goal !== drive.goal_items) patch.goal_items = goal;
  if ((form.ngo_id || null) !== (drive.ngo?.id ?? null)) patch.ngo_id = form.ngo_id || null;
  return { patch, errors };
}

/**
 * Who may change a drive: an admin any live one, a hub manager only a hub or society drive (the platform's are the admin's).
 * Ended and cancelled drives are history.
 * @param {string | null} role
 * @param {{ scope: string, state: string }} drive
 */
export const canEditDrive = (role, drive) =>
  (drive.state === "running" || drive.state === "upcoming") &&
  (role === "admin" || (role === "hub_manager" && drive.scope !== "platform"));
