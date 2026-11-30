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
