// Reading the audit history of a catalog row (M2 §3.3 GET /v1/admin/products/{id}/history): the entries
// come as `{ at, by, action, changed: { field: { from, to } } }` and are shown as plain sentences.
// Plain JS, no React.

/**
 * @typedef {{ at: string, by: { id: string, name: string | null } | null, action: string,
 *   changed: Record<string, { from: unknown, to: unknown }> }} HistoryEntry
 */

const FIELDS = {
  names: "Names",
  "names.en": "English name",
  "names.hi": "Hindi name",
  "names.mr": "Marathi name",
  synonyms: "Other spellings",
  category: "Category",
  category_id: "Category",
  step: "Step size",
  shelf_life_h: "Shelf life (hours)",
  tags: "Tags",
  active: "Active",
};

/** "catalog.product_updated" is "Changed", "…_created" is "Added", "…_deleted" is "Deleted". @param {string} action */
export function actionLabel(action) {
  if (action.endsWith("_created")) return "Added";
  if (action.endsWith("_deleted")) return "Deleted";
  if (action.endsWith("_updated")) return "Changed";
  return action.replace(/^catalog\./, "").replace(/_/g, " ");
}

/** The field as a person reads it. @param {string} field */
export function fieldLabel(field) {
  return FIELDS[/** @type {keyof typeof FIELDS} */ (field)] ?? field.replace(/_/g, " ");
}

/**
 * A value from the audit log as short text: "none" for null or empty, "yes" and "no", lists joined,
 * a step as "250 g", other objects as `key: value`.
 * @param {unknown} v
 * @returns {string}
 */
export function showValue(v) {
  if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0))
    return "none";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (Array.isArray(v)) return v.map(showValue).join(", ");
  if (typeof v === "object") {
    const o = /** @type {Record<string, unknown>} */ (v);
    if (typeof o.qty === "number" && typeof o.unit === "string") return `${o.qty} ${o.unit}`;
    return Object.entries(o)
      .map(([k, x]) => `${k}: ${showValue(x)}`)
      .join(", ");
  }
  return String(v);
}

/**
 * The lines of one entry: "Active: yes → no". A newly created row has no "from", so it reads "Active: yes".
 * @param {HistoryEntry} entry
 * @returns {{ field: string, from: string | null, to: string }[]}
 */
export function changeLines(entry) {
  return Object.entries(entry.changed ?? {}).map(([field, { from, to }]) => ({
    field: fieldLabel(field),
    from: entry.action.endsWith("_created") || from === undefined ? null : showValue(from),
    to: showValue(to),
  }));
}
