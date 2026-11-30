// What the product screen sends (M2 §3.3): `POST /v1/admin/products` (ProductIn) for a new product and
// `PATCH /v1/admin/products/{id}` (ProductPatch, If-Match) for a change. Pure helpers, no imports, so the
// form and its tests share them. Both bodies are closed (additionalProperties false); a PATCH sends only
// what changed and never `slug`, `kind` or `step` (refused with `catalog.field_immutable`).

/**
 * @typedef {{ lang: "en" | "hi" | "mr" | "hinglish", term: string }} Synonym
 * @typedef {object} Form what the fields hold, as typed
 * @property {string} en @property {string} hi @property {string} mr
 * @property {string} synonyms the English and Hinglish spellings, comma-separated
 * @property {string} category the category's id
 * @property {string} kind @property {string} slug
 * @property {string} qty @property {string} unit @property {string} shelf
 * @property {string[]} tags @property {boolean} active
 */

/** The spellings the field edits (written in English letters); Hindi and Marathi ones are kept as they are. */
const LATIN = ["en", "hinglish"];
const DEVANAGARI = /[ऀ-ॿ]/;
/** catalog SLUG: lowercase words joined by single hyphens, 2 to 60 characters. */
export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const LANG_LABEL = { en: "English", hi: "Hindi", mr: "Marathi" };

/** @param {import("@/lib/catalog.js").ProductRecord | null} p @returns {Form} */
export const toForm = (p) => ({
  en: p?.names.en ?? "",
  hi: p?.names.hi ?? "",
  mr: p?.names.mr ?? "",
  synonyms: (p?.synonyms ?? [])
    .filter((s) => LATIN.includes(s.lang))
    .map((s) => s.term)
    .join(", "),
  category: p?.category.id ?? "",
  kind: p?.kind ?? "veg",
  slug: p?.slug ?? "",
  qty: String(p?.step.qty ?? ""),
  unit: p?.step.unit ?? "g",
  shelf: p?.shelf_life_h == null ? "" : String(p.shelf_life_h),
  tags: p?.tags ?? [],
  active: p?.active ?? true,
});

/** A slug from the English name: "Okra (bhindi)" becomes "okra-bhindi". @param {string} name */
export const slugOf = (name) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");

/** @param {string} s */
const whole = (s) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : Number.NaN);

/** The typed spellings, trimmed, without repeats. @param {string} text */
const typedTerms = (text) => [
  ...new Set(
    text
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];

/**
 * The whole list of spellings to save: the Hindi and Marathi ones the product has, untouched, then what the field
 * holds. A spelling that was there keeps its language; a new one is English, or Hindi when typed in Devanagari.
 * (The API replaces the list, so it always gets all of it.)
 * @param {Synonym[]} existing @param {string} text
 * @returns {Synonym[]}
 */
export function mergeSynonyms(existing, text) {
  const langOf = new Map(
    existing.filter((s) => LATIN.includes(s.lang)).map((s) => [s.term, s.lang]),
  );
  return [
    ...existing.filter((s) => !LATIN.includes(s.lang)),
    ...typedTerms(text).map(
      (term) =>
        /** @type {Synonym} */ ({
          lang: langOf.get(term) ?? (DEVANAGARI.test(term) ? "hi" : "en"),
          term,
        }),
    ),
  ];
}

/** @param {Synonym[]} list */
const synonymKey = (list) => JSON.stringify(list.map((s) => `${s.lang}:${s.term}`).sort());

/**
 * The checks the API makes, so people see what to fix before sending. Keys are the API's field names (the last part
 * of a 422's `loc`), so the API's own field errors land on the same fields.
 * @param {Form} f @param {boolean} isNew
 * @returns {Record<string, string>}
 */
export function check(f, isNew) {
  /** @type {Record<string, string>} */
  const e = {};
  for (const lang of /** @type {const} */ (["en", "hi", "mr"])) {
    const name = f[lang].trim();
    if (!name) e[lang] = `Add the ${LANG_LABEL[lang]} name`;
    else if (name.length > 80) e[lang] = "Keep the name to 80 characters";
  }
  if (!f.category) e.category_id = "Pick a category";
  if (isNew) {
    if (!SLUG.test(f.slug) || f.slug.length < 2 || f.slug.length > 60)
      e.slug = "2 to 60 lowercase letters or digits, words joined by single hyphens";
    const qty = whole(f.qty);
    if (!(qty >= 1 && qty <= 100000)) e.qty = "Enter a whole number from 1 to 100000";
  }
  if (f.shelf.trim()) {
    const shelf = whole(f.shelf);
    if (!(shelf >= 1 && shelf <= 8760))
      e.shelf_life_h = "Enter whole hours from 1 to 8760 (a year)";
  }
  const terms = typedTerms(f.synonyms);
  if (terms.some((t) => t.length > 60)) e.synonyms = "Keep each spelling to 60 characters";
  else if (terms.length > 30) e.synonyms = "Up to 30 spellings";
  return e;
}

/** @param {Form} f */
const shelfOf = (f) => (f.shelf.trim() ? whole(f.shelf) : null);
/** @param {Form} f */
const namesOf = (f) => ({ en: f.en.trim(), hi: f.hi.trim(), mr: f.mr.trim() });

/**
 * ProductIn for `POST /v1/admin/products`. A new product starts active; a shelf life left empty is not sent.
 * @param {Form} f
 */
export function createBody(f) {
  const shelf = shelfOf(f);
  return {
    slug: f.slug,
    kind: f.kind,
    category_id: f.category,
    names: namesOf(f),
    step: { qty: whole(f.qty), unit: f.unit },
    ...(shelf === null ? {} : { shelf_life_h: shelf }),
    tags: f.tags,
    synonyms: mergeSynonyms([], f.synonyms),
  };
}

/**
 * ProductPatch for `PATCH /v1/admin/products/{id}`: only the fields that differ from the product as read. An empty
 * object means nothing changed.
 * @param {import("@/lib/catalog.js").ProductRecord} p @param {Form} f
 * @returns {Record<string, unknown>}
 */
export function changesOf(p, f) {
  /** @type {Record<string, unknown>} */
  const patch = {};
  const names = namesOf(f);
  if (names.en !== p.names.en || names.hi !== p.names.hi || names.mr !== p.names.mr)
    patch.names = names;
  if (f.category !== p.category.id) patch.category_id = f.category;
  const shelf = shelfOf(f);
  if (shelf !== (p.shelf_life_h ?? null)) patch.shelf_life_h = shelf;
  if (JSON.stringify([...f.tags].sort()) !== JSON.stringify([...p.tags].sort()))
    patch.tags = f.tags;
  const synonyms = mergeSynonyms(p.synonyms, f.synonyms);
  if (synonymKey(synonyms) !== synonymKey(p.synonyms)) patch.synonyms = synonyms;
  if (f.active !== p.active) patch.active = f.active;
  return patch;
}
