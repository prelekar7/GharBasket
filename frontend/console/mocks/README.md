# Console mock API

Pages are built before the backend exists, so the console answers API calls in-process from
[MSW](https://mswjs.io) handlers. Nothing is intercepted over the network and no service worker is
involved: `lib/api.js` builds a `Request` and resolves it with `getResponse(handlers, request)`
(the same idea as `frontend/mobile/src/mocks/index.js`). Switch to the real API with
`GB_API_MOCK=false GB_API_URL=http://localhost:8000`; page code does not change.

The public pages (society invite `/s/<slug>`, cook page `/cook/<handle>`) have their own switch, `GB_PUBLIC_API_MOCK`,
which defaults to `GB_API_MOCK`: `GB_PUBLIC_API_MOCK=false GB_API_URL=…` reads real societies and cooks while the staff
screens stay on mocks (`lib/public-source.js`). The mock cooks (`mocks/public.js`) follow M8 §3.5's `PublicCookOut`:
`/cook/k7m2qx4rta` has every field, `/cook/p3wz6nb2ka` is a new cook with the nullable ones null.

## Real mode

`GB_API_MOCK=false GB_API_URL=http://localhost:8000 pnpm dev` (the API on :8000, the console on :3000; a dev API
allows that origin, any other port must be in the API's `WEB_ORIGINS`). Sign in with the dev buttons (they call `POST /v1/auth/exchange`
with `dev_phone`, so the API needs `APP_ENV=dev`) or the phone form with the code 123456.

- **Session:** the API's cookies `__Host-gb_at` (access, 15 min, Path=/) and `__Secure-gb_rt` (refresh, Path=/v1/auth; `gb_rt` until 2026-11) are relayed to the
  browser by the sign-in Server Action and by `app/v1/auth/session/route.js`; `gb_session` remembers which staff role
  (admin, hub_manager, franchise_owner, ngo_coordinator) they work as. Details: `lib/auth-api.js`.
- **Refresh:** when the access cookie is gone, `proxy.js` redirects a page navigation to `/v1/auth/session?next=…`, which
  refreshes and returns. `SessionKeeper` refreshes every 12 minutes while a tab is open.
- **Staff only:** every console sign-in sends `staff_only: true` (M1 §3.1). A number with no staff role gets 403 `auth.not_staff`,
  no account is made, and the console shows `/not-staff`.
- **Who is signed in:** `GET /v1/me` (`lib/auth.js`). Someone with no staff role sees `/not-staff`.
- **Every API call** carries `X-Active-Role: <role>[:<scope id>]` (`hub_manager:<hub uuid>`; `admin` alone).
- **Hubs:** `GET /v1/hubs` (the hubs the caller works in; an admin gets every hub), narrowed to the hubs of the
  role's own grants in `/v1/me`. `ngo_coordinator` and `catalog_editor` do not hold `hubs:read` (403), so they get the
  seed hub (`lib/hub.js`). The Hubs page adds `GET /v1/hubs/{id}` for each hub.
- Pages for endpoints that have not shipped show their error screen (404), as designed.

## Calling the API from a page

```js
import { apiGet, apiPost, ApiProblem } from "@/lib/api.js";

// Server Component (below the console's loading.jsx Suspense, so it may read cookies)
const { items } = await apiGet("/v1/products", { searchParams: { kind: "veg", category: "leafy-greens" } });

// Server Action: one Idempotency-Key per user intent, made when the form renders
await apiPost("/v1/hubs/kharghar/price-lists", body, { idempotencyKey });

// Errors are RFC 9457 problem+json: branch on `code`
try { await apiPost(...); } catch (e) { if (e instanceof ApiProblem && e.code === "orders.cutoff_passed") ... }
```

`apiGet(path, { searchParams, headers })`, `apiPost(path, body, { idempotencyKey, headers })`,
`apiPatch`, `apiPut` and `apiDelete`. They return the parsed JSON (`null` for 204) or throw
`ApiProblem` (`status`, `code`, `errors`, `extra`, `requestId`). The selected hub is not sent for
you: read it with `currentHub()` from `lib/hub.js` and put it in the path or query.

Money is integer paise (`price_paise`), never a float. Dates are ISO strings.

## Adding mocks for a domain

1. Create `mocks/<domain>.js` exporting `<domain>Handlers` (an array of `http.get/post/...`).
2. Register it in `mocks/index.js`.
3. Follow the contract in `docs/modules/Mx-*.md` and, when it exists, the generated OpenAPI types:
   the same paths (`*/v1/...`), the same field names, `{ items, next_cursor }` for lists.
4. Keep state in `mockStore(name, init)` (`mocks/util.js`), not in a module variable: Next can load
   a module once per bundle layer, and the store lives on `globalThis` so all layers share it. State
   lives for one server process and resets when the dev server restarts.
5. Errors come from `problem(status, "module.code", "Title")`. POSTs that create money or orders
   wrap their work in `idempotent(request, async (body) => ...)`, which implements the Idempotency-Key
   rules (missing key 400, same key and body replays, same key and other body 422).
6. `roleOf(request)` gives the signed-in console role (`x-gb-role`) when a handler must scope data.

```js
import { HttpResponse, http } from "msw";
import { idempotent, mockStore, problem } from "./util.js";

const lists = () => mockStore("prices", () => []);

export const pricesHandlers = [
  http.get("*/v1/prices", () => HttpResponse.json({ items: lists(), next_cursor: null })),
  http.post("*/v1/hubs/:hub/price-lists", ({ request }) =>
    idempotent(request, (body) => {
      if (!body.lines?.length) return problem(422, "request.invalid", "Add at least one line");
      lists().push(body);
      return HttpResponse.json(body, { status: 201 });
    }),
  ),
];
```

A request no handler matches throws `ApiProblem` with `code: "mock.not_implemented"` that names the
missing route.

## Tests and the contract guard

Mock tests import `getResponse` from `mocks/contract.js`, never from `msw` (`contract-guard.test.js` checks). Before a
handler runs, the guard checks the request against `backend/api/openapi.json`:
- `If-Match` and `Idempotency-Key` where the operation declares them (428, 400).
- Path and query parameters, and any query parameter the operation does not take.
- The JSON body against the requestBody schema: closed objects, required fields, types, enums, patterns, formats.

A request that breaks the contract fails the test, with every field named. This way a mock cannot accept what the API
refuses. A test that sends an invalid request on purpose, to test a mock's own refusal, wraps that call:
`await invalidOnPurpose(() => call(...))`. It fails if nothing inside was invalid. Paths the contract does not have
(proposals) are not checked. The guard only knows the schema: rules the service checks at run time, such as a field
that may not be null, still belong in the handler.

## What exists

| File | Endpoints |
|---|---|
| `hubs.js` | The real `GET /v1/hubs` (HubsOut: id, slug, name, status) and `GET /v1/hubs/{id}` (HubOut: address, location, service area, timings, version); Kharghar for everyone, admins also see Taloja; 403 for `ngo_coordinator` and `catalog_editor` |
| `catalog.js` | `GET /v1/products`, `/v1/products/{id}`, `/v1/search` (frozen S1 contract, 68 seed products with made-up Kharghar prices in paise; ids are uuids) the admin product proposals, and the real `GET /v1/admin/products/{id}/history` (M2 §3.3; each PATCH adds an audit entry) |
| `admin.js` | One list of the admin pages' mocks: `community.js` (the real `GET /v1/societies` (SocietySummary), `GET /v1/societies/{id}` (SocietyOut) and `/unlock`; the proposed `GET`, `POST` and `PATCH /v1/admin/societies` with the boundary, hub, threshold and towers, and `GET /v1/admin/society-requests` with its `accept`, `duplicate` and `PATCH` steps), `identity.js` (the real `POST /v1/admin/user-roles` with `{ phone_e164, role, scope_id? }` and `POST /v1/admin/users/{id}/deletion` (M1 §3.5 staff-assisted: `{ reason, verified_by, note? }`, 409 staff account, open duties, already scheduled); the proposed `GET /v1/admin/users` and `DELETE /v1/admin/user-roles/{id}`), `tiffin.js` (the real `GET /v1/hubs/{hub}/tiffin-menus` of every status and `POST /v1/tiffin-menus/{id}/approve`, `send-back`, `reopen`, M2 §3.4: TiffinMenuReview, no Idempotency-Key) and `hubadmin.js` (`POST /v1/admin/hubs` and `PATCH /v1/admin/hubs/{id}` (admin, `If-Match`, HubPatch; 412, 428, `hub_ops.timings_invalid`); both write to the store `hubs.js` reads). Paths the module specs name are used; the rest are proposals (`@proposal`), which a page treats as "not available yet" when the real API answers 404 (`lib/proposal.js`). They check the caller's role (`x-gb-role`) the way the API will. |

| `notifications.js` | The real M11 §3.2: `GET` and `PUT /v1/admin/notification-templates` (`{ kinds, items }`; the PUT is collection-level and adds the next active version in en-IN, hi-IN and mr-IN; 422 `notifications.template_invalid`), `POST …/preview` (sample values, nothing saved) and `GET /v1/admin/notifications?user_id&cursor&limit` (the delivery log with each message's deliveries; admin and hub_manager). Seeds the copy of six kinds, so the other kinds show as new in the editor. The log is by user id: the Delivery log page turns a mobile number into one with the proposed `GET /v1/admin/users?phone=` (or takes the id typed in). |
| `prices.js` | `GET /v1/prices` (PriceListOut), `POST /v1/hubs/{id}/price-lists` (whole list, PriceListCreated), `GET /v1/hubs/{id}/price-lists` (PriceListSummary), `GET`, `PUT` (`If-Match`; 412 `catalog.version_conflict`, 409 `catalog.price_list_locked`) and `DELETE …/price-lists/{list}` (only a list after today) |
| `orders.js` | `GET /v1/orders` (OrderSummaryOut, paged by `cursor`, `from` and `to`), `GET /v1/slots` (SlotsOut), `POST /v1/admin/slots`, `PATCH /v1/admin/slots/{id}`, and the proposed `GET /v1/hubs/{id}/delivery-dates` and `GET /v1/hubs/{id}/cutoff` |
| `orderIssues.js` | `GET /v1/admin/order-issues` (IssueTriage, oldest first), `GET /v1/admin/order-issues/{id}` (photos, contact), `POST /v1/admin/order-issues/{id}/resolve` (credit or reject; `orders.issue_not_open`, `orders.issue_credit_invalid`, `billing.wallet_limit`), `GET /v1/orders/{id}/events` (JSON timeline) |
| `cycles.js` | `GET` and `PUT /v1/societies/{id}/delivery-days` (weekday 0 = Monday, 1 to 3 items) and `GET /v1/hubs/{id}/delivery-days` (M3 §3.5: every society of the hub with its status); the hub cycles read is still a proposal |
| `plans.js` | The real `GET /v1/plans` (PlanOut, live plans only) and `GET /v1/admin/plans` (AdminPlanOut, admin only). Read-only: plan create and edit were dropped (M3 §3.5) |
| `adminCommunity.js` | The staff side of M9, inside `admin.js` (its row above still calls these proposals; they are the real endpoints now): `GET` and `POST /v1/admin/societies` (AdminSociety; the POST takes no `status`, a new society is a prospect), `PATCH /v1/admin/societies/{id}` (unlock threshold, status, `boundary`, `towers`; `hub_id`, `flats`, `name` and status `prospect` are 422) and the request review. A hub manager works in the seed hub and never sees a hub-less society. |
| `kits.js` | The real M2 §3.6 kits from recipes: `GET /v1/admin/kits/preview`, `POST /v1/admin/kits` (KitIn, Idempotency-Key; 409 `catalog.kit_exists` with `product_id`, 422 `catalog.kit_empty`, `catalog.recipe_inactive`, `catalog.kit_ingredient_inactive`), `GET /v1/admin/kits/{product_id}` (AdminKit with `stale`) and `POST …/regenerate`. Lines come from `recipes.js`; a kit is also an inactive product of kind `kit` in `catalog.js`, so `GET /v1/admin/products?kind=kit` lists the kits. Admins write; admins, hub managers and catalog editors read |
| `festivals.js` | The real M2 calendar, one row per date: `GET /v1/festivals` (FestivalOut), `POST /v1/admin/festivals` (FestivalIn with `names` en, hi and mr; 409 `catalog.festival_exists`), `PATCH` and `DELETE /v1/admin/festivals/{day}/{code}/{region}` (a day that has started: 409 `catalog.festival_past`). The console saves a run as one call per day (`planFestivalSave` in `lib/festivals.js`) |
| `partners.js` | The real M8: `GET /v1/hubs/{id}/partners` and `GET /v1/partners/{id}` (PartnerStaff), `POST …/suspend` (`reason_code`, `note`) and `…/reinstate`, `GET /v1/partners/{id}/card`, `GET /v1/hubs/{id}/partner-applications` (ApplicationReview, `status` defaults to `kyc_pending`), `POST /v1/hubs/{id}/partner-applications` (a rider or packer without a household; `partners.user_not_found`, `partners.kind_invalid`, `partners.already_applied`; the signed-up phones are `+919820011041` to `…43` and the seed people), `POST /v1/partner-applications/{id}/decision` (approve, resubmit, reject), `POST /v1/kyc-documents/{id}/file-links`, `POST /v1/kitchens/{id}/inspection`, `GET /v1/hubs/{id}/partner-rates`; the proposed fairness dashboard (`GET /v1/hubs/{id}/fairness`, `PUT …/fairness-weight`) stays here. Seed partner ids are in `partner-ids.js`. |
| `tiffin-board.js` | The real M8 §3.4: `GET /v1/hubs/{id}/tiffin-board?date=`, `POST …/tiffin-assignments/run` and `…/manual` (manual closes 2 hours before `ready_by`, so past days are closed; 409 `partners.order_not_assignable`, `partners.assignment_closed`; 404 `partners.kitchen_not_found`). |
| `payouts.js` | The real M5 §3.5: `GET /v1/admin/payouts?week=&status=&hub_id=` (ISO weeks relative to today; admin and hub_manager) and `POST /v1/admin/payouts/{id}/retry` (admin, a held or failed payout goes to `pending`) |
| `logistics.js` | The real M7 (nothing is built yet, so the spec text): `GET` and `POST /v1/hubs/{id}/vehicles`, `GET` and `POST /v1/hubs/{id}/route-plans` (202, polled through `GET /v1/route-plans/{id}`), `POST /v1/route-plans/{id}/publish`, `GET /v1/hubs/{id}/routes`, `GET /v1/routes/{id}` (ETag), `GET /v1/routes/{id}/live` (a one-event SSE stream the console reads with `lib/sse.js`), `GET /v1/hubs/{id}/deliveries` and `POST /v1/deliveries/{order_id}/resolve`. Dates are today and tomorrow in IST. |

Proposals (marked `@proposal (not in the contract yet)` in the mocks; in real mode they 404 and the page says "not available yet",
see `lib/proposal.js`): `GET /v1/admin/products` (`?active=false`), `GET /v1/admin/products/{id}`, `POST/PATCH /v1/admin/products`.
The real contract has no category list, no `q` or `include_inactive` on products, and no `active` on
a product: pages derive categories from the products, filter in the browser, and treat a missing `active` as active.
Slots, societies and orders have uuids too (`ids.js`, `mockUuid`); the real order has no flat, society name or item summary, so the Orders board shows the society (named from `GET /v1/societies`), the kind and the slot. Product ids are uuids (`mockUuid` in `util.js`); the slug is in `slug`.

## Gotchas

- `@gharbasket/ui` has no `"use client"` barrel: import it from Client Components only. Server
  Components use plain markup and Tailwind token classes.
- Anything that reads cookies (`apiGet`, `getRole`, `currentHub`) must sit below a Suspense boundary
  (cacheComponents). Pages get one from `app/(console)/loading.jsx` for free.
- Page filters (search, date, status) go in the URL with nuqs (`NuqsAdapter` is in the console
  layout); the hub is a cookie, see `lib/hub.js`.
