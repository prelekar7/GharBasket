// Price list mocks (M2 §3.1, §4 catalog.price_lists / catalog.prices): the list in use at a hub and the
// bulk publish, in the real shapes (PriceListOut, PriceListCreated; product ids are uuids). A list is
// the whole list of the hub from its `valid_from` on, not a delta. The list of lists, one list with its items,
// and the replace and delete of a list that has not started (M2 §3.3: PriceListSummary, PriceListDetail with
// an ETag, `If-Match` on PUT) are the real contract. Money is integer paise. Which paths are in the spec is
// listed in mocks/README.md.
import { HttpResponse, http } from "msw";
import { stepLabel, todayIso } from "../lib/catalog.js";
import { catalogStore } from "./catalog.js";
import { withEtag } from "./hubops.js";
import { HUBS, KHARGHAR_HUB_ID } from "./hubs.js";
import { fieldError, idempotent, mockStore, mockUuid, problem, roleOf } from "./util.js";

/**
 * A list of one hub, whole: every priced product at that date. The real list has no status: it is
 * "in use" from `valid_from` until a later list starts. `version` starts at 1 and is the ETag.
 * @typedef {{ id: string, hub_id: string, valid_from: string, created_at: string, updated_at: string,
 *   version: number, published_by: { id: string, name: string },
 *   items: { product_id: string, price_paise: number, mrp_paise: number | null }[] }} PriceList
 */

const PEOPLE = {
  admin: { id: mockUuid("a100", 1), name: "Neha Iyer" },
  hub_manager: { id: mockUuid("a100", 2), name: "Vikram Desai" },
  franchise_owner: { id: mockUuid("a100", 3), name: "Sanjay Mehta" },
};

/** The lists of the hub, oldest first. The seed's last one is the list in use on 6 Oct 2026. */
function lists() {
  return mockStore(
    "prices",
    /** @returns {PriceList[]} */ () => {
      const priced = catalogStore().products.filter((p) => p.price_paise != null);
      return [
        list(1, "2026-09-17", priced.slice(0, 66), "2026-09-16"),
        list(2, "2026-09-24", priced, "2026-09-23"),
        list(3, "2026-10-01", priced, "2026-09-30"),
      ];
    },
  );
}

/** @param {number} n @param {string} from @param {ReturnType<typeof catalogStore>["products"]} products @param {string} publishedOn @returns {PriceList} */
function list(n, from, products, publishedOn) {
  return {
    id: mockUuid("b100", n),
    hub_id: KHARGHAR_HUB_ID,
    valid_from: from,
    created_at: `${publishedOn}T13:00:00Z`,
    updated_at: `${publishedOn}T13:00:00Z`,
    version: 1,
    published_by: PEOPLE.hub_manager,
    items: products.map((p) => ({
      product_id: p.id,
      price_paise: /** @type {number} */ (p.price_paise),
      mrp_paise: p.mrp_paise,
    })),
  };
}

/** The list in use on a date: the latest `valid_from` on or before it. @param {string} hubId @param {string} date */
function inUse(hubId, date) {
  return lists()
    .filter((l) => l.hub_id === hubId && l.valid_from <= date)
    .sort((a, b) => b.valid_from.localeCompare(a.valid_from))[0];
}

/** Puts the list in use today onto the products, so the catalog shows its prices (once per change; `force` after an edit of that list). @param {boolean} [force] */
function syncCatalog(force = false) {
  const store = catalogStore();
  const current = inUse(KHARGHAR_HUB_ID, todayIso());
  if (!current || (!force && store.priceValidFrom === current.valid_from)) return;
  for (const p of store.products) {
    const item = current.items.find((i) => i.product_id === p.id);
    p.price_paise = item?.price_paise ?? null;
    p.mrp_paise = item?.mrp_paise ?? null;
  }
  store.priceValidFrom = current.valid_from;
}

/**
 * The field errors for a body the real PriceListIn (or, without `valid_from`, PriceListItemsIn) would refuse:
 * extra or missing fields, bad values.
 * @param {any} body @param {string[]} [fields]
 */
function badBody(body, fields = ["valid_from", "items"]) {
  /** @type {ReturnType<typeof fieldError>[]} */
  const errors = [];
  const object = (/** @type {any} */ v) => typeof v === "object" && v !== null && !Array.isArray(v);
  const extra = (
    /** @type {any} */ v,
    /** @type {string[]} */ allowed,
    /** @type {string[]} */ at,
  ) => {
    for (const k of Object.keys(v))
      if (!allowed.includes(k))
        errors.push(fieldError([...at, k], "Extra inputs are not permitted", "extra_forbidden"));
  };
  if (!object(body))
    return [fieldError([], "Input should be a valid dictionary", "model_attributes_type")];
  extra(body, fields, []);
  if (
    fields.includes("valid_from") &&
    (typeof body.valid_from !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.valid_from))
  )
    errors.push(
      fieldError("valid_from", "Input should be a valid date", "date_from_datetime_parsing"),
    );
  const items = body.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > 1000)
    errors.push(fieldError("items", "List should have between 1 and 1000 items", "too_short"));
  else
    for (const [i, it] of items.entries()) {
      if (!object(it)) continue;
      extra(it, ["product_id", "price_paise", "mrp_paise"], ["items", String(i)]);
      if (typeof it.product_id !== "string" || !/^[0-9a-f-]{36}$/.test(it.product_id))
        errors.push(
          fieldError(`items.${i}.product_id`, "Input should be a valid UUID", "uuid_parsing"),
        );
      if (!Number.isInteger(it.price_paise) || it.price_paise < 1 || it.price_paise > 10_000_000)
        errors.push(
          fieldError(`items.${i}.price_paise`, "Input should be greater than 0", "greater_than"),
        );
      if (
        it.mrp_paise != null &&
        (!Number.isInteger(it.mrp_paise) || it.mrp_paise < 1 || it.mrp_paise > 10_000_000)
      )
        errors.push(
          fieldError(`items.${i}.mrp_paise`, "Input should be greater than 0", "greater_than"),
        );
    }
  return errors;
}

/** @typedef {{ product_id: string, price_paise: number, mrp_paise?: number | null }} Item */

/** 422 `catalog.price_above_mrp` or `catalog.product_unknown` (with `product_ids`), as the real publish and replace give. @param {Item[]} items */
function itemsRefused(items) {
  const above = items
    .filter((i) => i.mrp_paise && i.price_paise > i.mrp_paise)
    .map((i) => i.product_id);
  if (above.length)
    return problem(422, "catalog.price_above_mrp", "A price cannot be above the MRP.", {
      product_ids: above,
    });
  const { products } = catalogStore();
  const unknown = [
    ...new Set(
      items
        .filter((i) => !products.some((p) => p.id === i.product_id && p.active))
        .map((i) => i.product_id),
    ),
  ].sort();
  return unknown.length
    ? problem(422, "catalog.product_unknown", "Some products do not exist or are not on sale.", {
        product_ids: unknown,
      })
    : null;
}

/** PriceListSummary: a list without its items. @param {PriceList} l */
function summary(l) {
  const { items, ...rest } = l;
  return { ...rest, items_count: items.length, editable: l.valid_from >= todayIso() };
}

/** PriceListDetail: the summary plus every line with its product's name, slug and step. @param {PriceList} l */
function detail(l) {
  const { products } = catalogStore();
  return {
    ...summary(l),
    items: l.items.flatMap((i) => {
      const p = products.find((x) => x.id === i.product_id);
      return p
        ? [
            {
              product_id: i.product_id,
              slug: p.slug,
              name: p.names.en,
              step: { ...p.step, label: stepLabel(p.step) },
              price_paise: i.price_paise,
              mrp_paise: i.mrp_paise,
            },
          ]
        : [];
    }),
  };
}

/**
 * The checks every price-list route shares: the role (hub manager or admin), the hub, and for a list the
 * list itself (404 `catalog.price_list_not_found`).
 * @param {Request} request @param {Record<string, string | readonly string[] | undefined>} params
 */
function guard(request, params) {
  const role = roleOf(request);
  if (role !== "admin" && role !== "hub_manager")
    return {
      error: problem(403, "auth.forbidden", "Only an admin or the hub manager can do that"),
    };
  if (!HUBS.some((h) => h.id === params.id))
    return { error: problem(404, "hubs.not_found", "No such hub") };
  if (params.list === undefined) return { role };
  const found = lists().find((l) => l.id === params.list && l.hub_id === params.id);
  return found
    ? { role, found }
    : { error: problem(404, "catalog.price_list_not_found", "No such price list") };
}

export const pricesHandlers = [
  // GET /v1/prices?hub_id=&date= (M2 §3.1) → PriceListOut: the list in use on the date (default today).
  http.get("*/v1/prices", ({ request }) => {
    const q = new URL(request.url).searchParams;
    const hubId = q.get("hub_id");
    if (!hubId || !/^[0-9a-f-]{36}$/.test(hubId))
      return problem(422, "request.invalid", "hub_id is required", {
        errors: [fieldError(["query", "hub_id"], "Input should be a valid UUID", "uuid_parsing")],
      });
    const found = inUse(hubId, q.get("date") ?? todayIso());
    if (!found)
      return problem(
        404,
        "catalog.price_list_not_found",
        "No price list for this hub on that date",
      );
    const { id, hub_id, valid_from, items } = found;
    return HttpResponse.json({ id, hub_id, valid_from, items });
  }),

  // GET /v1/hubs/{id}/price-lists?from=&to= (M2 §3.3, hub_manager or admin) → { items: [PriceListSummary] },
  // newest first; by default the last 30 days and every future list.
  http.get("*/v1/hubs/:id/price-lists", ({ request, params }) => {
    const { error } = guard(request, params);
    if (error) return error;
    const q = new URL(request.url).searchParams;
    const from =
      q.get("from") ??
      new Date(Date.parse(`${todayIso()}T00:00:00Z`) - 30 * 864e5).toISOString().slice(0, 10);
    const to = q.get("to");
    const items = lists()
      .filter((l) => l.hub_id === params.id && l.valid_from >= from && (!to || l.valid_from <= to))
      .map(summary)
      .sort((a, b) => b.valid_from.localeCompare(a.valid_from));
    return HttpResponse.json({ items });
  }),

  // GET /v1/hubs/{id}/price-lists/{list} → PriceListDetail with `ETag: "<version>"`.
  http.get("*/v1/hubs/:id/price-lists/:list", ({ request, params }) => {
    const { error, found } = guard(request, params);
    return error ?? withEtag(detail(/** @type {PriceList} */ (found)), found?.version ?? 1);
  }),

  // PUT /v1/hubs/{id}/price-lists/{list} (If-Match; body { items }, every item replaced): today's or a future
  // list → 200 PriceListDetail, version + 1. 409 catalog.price_list_locked for a list that started before
  // today, 412 catalog.version_conflict for a stale If-Match, 428 request.precondition_required without it,
  // and the same 422s as the publish.
  http.put("*/v1/hubs/:id/price-lists/:list", async ({ request, params }) => {
    const { error, found } = guard(request, params);
    if (error || !found) return error;
    const ifMatch = request.headers.get("if-match");
    if (ifMatch === null)
      return problem(428, "request.precondition_required", "Send If-Match with the ETag you read");
    if (found.valid_from < todayIso())
      return problem(
        409,
        "catalog.price_list_locked",
        "A list that has started cannot be changed: orders were priced from it.",
      );
    if (Number(ifMatch.replace(/^W\//, "").replace(/"/g, "")) !== found.version)
      return problem(
        412,
        "catalog.version_conflict",
        "This list changed since you opened it. Reload and try again.",
      );
    const body = /** @type {any} */ (await request.json().catch(() => null));
    const errors = badBody(body, ["items"]);
    if (errors.length)
      return problem(422, "request.invalid", "Request validation failed", { errors });
    /** @type {Item[]} */
    const items = body.items;
    const refused = itemsRefused(items);
    if (refused) return refused;
    found.items = items.map((i) => ({
      product_id: i.product_id,
      price_paise: i.price_paise,
      mrp_paise: i.mrp_paise ?? null,
    }));
    found.version += 1;
    found.updated_at = new Date().toISOString();
    syncCatalog(true);
    return withEtag(detail(found), found.version);
  }),

  // DELETE /v1/hubs/{id}/price-lists/{list} → 204, only a list that starts after today; 409
  // catalog.price_list_locked for one that is in use or past.
  http.delete("*/v1/hubs/:id/price-lists/:list", ({ request, params }) => {
    const { error, found } = guard(request, params);
    if (error || !found) return error;
    if (found.valid_from <= todayIso())
      return problem(
        409,
        "catalog.price_list_locked",
        "Only a list that starts after today can be deleted.",
      );
    lists().splice(lists().indexOf(found), 1);
    return new HttpResponse(null, { status: 204 });
  }),

  // POST /v1/hubs/{id}/price-lists (M2 §3.1, hub_manager or admin, Idempotency-Key required): the bulk
  // publish. Body { valid_from, items: [{ product_id, price_paise, mrp_paise }] }, the whole list.
  // → PriceListCreated. 422 catalog.valid_from_past, price_above_mrp (extra.product_ids), product_unknown
  // (extra.product_ids); 409 catalog.price_list_exists.
  http.post("*/v1/hubs/:id/price-lists", ({ request, params }) =>
    idempotent(request, (body) => {
      const role = roleOf(request);
      if (role !== "admin" && role !== "hub_manager")
        return problem(
          403,
          "auth.forbidden",
          "Only an admin or the hub manager can publish prices",
        );
      if (!HUBS.some((h) => h.id === params.id))
        return problem(404, "hubs.not_found", "No such hub");
      const errors = badBody(body);
      if (errors.length)
        return problem(422, "request.invalid", "Request validation failed", { errors });
      if (body.valid_from < todayIso())
        return problem(
          422,
          "catalog.valid_from_past",
          "A price list starts today or later (India time).",
        );
      /** @type {Item[]} */
      const items = body.items;
      const refused = itemsRefused(items);
      if (refused) return refused;
      const all = lists();
      if (all.some((l) => l.hub_id === params.id && l.valid_from === body.valid_from))
        return problem(
          409,
          "catalog.price_list_exists",
          "This hub already has a price list for that date.",
        );

      const now = new Date().toISOString();
      /** @type {PriceList} */
      const next = {
        id: mockUuid("b100", ++mockStore("prices-seq", () => ({ n: 100 })).n),
        hub_id: String(params.id),
        valid_from: body.valid_from,
        created_at: now,
        updated_at: now,
        version: 1,
        published_by: PEOPLE[role],
        items: items.map((i) => ({
          product_id: i.product_id,
          price_paise: i.price_paise,
          mrp_paise: i.mrp_paise ?? null,
        })),
      };
      all.push(next);
      syncCatalog();
      return HttpResponse.json(
        {
          id: next.id,
          hub_id: next.hub_id,
          valid_from: next.valid_from,
          items_count: items.length,
        },
        { status: 201 },
      );
    }),
  ),
];
