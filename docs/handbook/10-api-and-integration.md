# Chapter 10 — API and Integration

> **In short:**
> - A REST API under `/v1`, described by **OpenAPI**. The frontend client is **generated** (openapi-typescript + openapi-fetch + openapi-react-query, D22) and never hand-written. This contract is the boundary between teammates.
> - Every POST that creates money or orders requires an **`Idempotency-Key`**. Money is always **integer paise**. Errors follow **RFC 9457** problem+json.
> - Auth: Firebase phone OTP → our own short-lived JWT + rotating refresh token (D24). Apps send a Bearer token; browsers get httpOnly cookies. **Roles carry scopes** (society, hub), and the server checks permissions on every request.
> - Modules talk through a **transactional outbox**: a domain change and its event are written in one database transaction, then the API relays it after the commit to idempotent handlers (no broker until the pilot, D21).
> - External integrations: Razorpay, Firebase, WhatsApp Cloud API, OSRM, map tiles, Claude API, Cloudflare R2 (S3 API).

---

## 10.1 API conventions

| Topic | Rule |
|---|---|
| Style | REST under `/v1`. OpenAPI tags = module names. Plural nouns (`/v1/households/{id}/members`). |
| Errors | RFC 9457 `application/problem+json` with `type`, `title`, `status`, `detail`, `code`, `errors[]`. Codes are namespaced: `orders.cutoff_passed`, `billing.insufficient_balance`. |
| Pagination | Cursor-based: `?cursor=…&limit=…` → `next_cursor`. |
| Idempotency | `Idempotency-Key` header **required** on every POST that creates money or orders. Stored in `platform.idempotency_keys` (key, user, request hash, response, 24 h TTL). |
| Concurrency | `version` column + `If-Match` header for editing boxes, plans, prices and households (optimistic locking). `GET` returns `ETag: "<version>"`; a `PATCH` without `If-Match` is 428 `request.precondition_required`, a stale one is 412 `<module>.version_conflict` and the client reloads before retrying. |
| Headers | `Authorization: Bearer <access>`, `X-Active-Role: captain:society_123`, `Accept-Language: hi-IN`. |
| Money | Integer paise (`amount_paise`), never floats. The UI formats Indian style (₹1,23,456). |
| Time | ISO-8601 with offset. Business dates as `YYYY-MM-DD` in Asia/Kolkata. |
| Webhooks in | Signature verified → raw payload stored (`billing.payment_webhooks`) → processed idempotently by a job. |
| Realtime | Server-Sent Events: `GET /v1/orders/{id}/events`, `GET /v1/routes/{id}/live`. |
| Files | `POST /v1/files/presign` (purpose, type, size) → direct upload to the private bucket over the S3 API (Cloudflare R2; SeaweedFS locally). The API stores only the key and metadata; reads use 5-minute signed links (M0 §3.1). |

**Contract-first workflow.** FastAPI generates `openapi.json`. `just gen-api` regenerates `frontend/packages/api-client` (openapi-typescript `schema.d.ts` types + openapi-fetch client + openapi-react-query TanStack Query hooks, D22); it is never edited by hand. CI runs `oasdiff` to block breaking changes unless the PR is labelled `breaking`, and fails if the generated client is stale.

## 10.2 Authentication, roles and permissions

```mermaid
sequenceDiagram
    autonumber
    actor U as User (app / browser)
    participant FB as Firebase Auth
    participant API as api (identity module)
    participant VK as Valkey
    participant DB as PostgreSQL
    U->>FB: phone number
    FB-->>U: OTP via SMS
    U->>FB: enter OTP
    FB-->>U: Firebase ID token
    U->>API: POST /v1/auth/exchange (ID token)
    API->>VK: rate-limit check (fixed window)
    API->>API: verify ID token with PyJWT (Google public keys, cached)
    API->>DB: find or create identity.users (first exchange = signup, customer role), load user_roles
    API->>DB: create session, store refresh token as HMAC-SHA256
    API-->>U: access JWT (15 min) + refresh token + roles[] (JSON for apps, httpOnly cookies for browsers)
    U->>U: role chooser if more than one active role
    U->>API: GET /v1/cycles/current (Bearer or cookie, X-Active-Role)
    API->>VK: session on the sign-out deny-list?
    API->>API: require("subscriptions:read", scope) permission check
    API-->>U: 200 current week
    Note over U,API: access token expired
    U->>API: POST /v1/auth/refresh (refresh token)
    API->>DB: check session, rotate token (2-minute grace), other reuse revokes the session
    API-->>U: new access + new refresh token
```
*Figure 10.1 — Login, token exchange, role selection and refresh*

- **Firebase ID token check:** the API verifies it itself with PyJWT against Google's published keys (audience, issuer, expiry). It does not use `firebase-admin`.
- **Our tokens:** an access JWT (HS256 with a `kid`), valid 15 minutes; an opaque refresh token stored only as HMAC-SHA256 with a server pepper, in a session of at most 30 days. Refresh tokens rotate on every use. A used token that comes back within 2 minutes while its child is unused (lost response, two tabs) gets a replacement; any other reuse revokes the session (`auth.refresh_reused`).
- **Apps (Capacitor)** send `Authorization: Bearer` and keep the refresh token in secure storage.
- **Browsers (PWA, console)** send `X-GB-Client: web` and never see a token. The API sets httpOnly cookies `__Host-gb_at` (Path=/, 15 minutes) and `__Secure-gb_rt` (Path=/v1/auth; called `gb_rt` until 2026-11, which is still read during the rename, handbook 13 §13.3). Vercel rewrites `/v1/*` to the API, so the cookies are same-origin.
- **Opening the app (PWA and Android):** the app shows login only when the API says the session is over: `GET /v1/me` is a 401 and the refresh is a 401 too (or, on the phone, there is no refresh token). Any other failure (a 429 or a cold-start 503 on either call, Cloudflare's "Just a moment" check, no network) says nothing about the session, so the route shows its error screen with Retry instead (`restore` in `frontend/mobile/src/lib/session.js`). On 2026-11-17 a 429 from Cloudflare sent a signed-in person to login.
- **CSRF:** a cookie-authenticated POST, PATCH, PUT or DELETE without `X-GB-Client: web`, or from an Origin outside `WEB_ORIGINS`, gets 403 `auth.csrf_rejected`.
- **Instant sign-out:** logout, logout-all, device sign-out and refresh reuse put the session on a Valkey deny-list for the access token's remaining life. A refresh always checks the session in Postgres. A staff grant an admin revokes is refused at the person's next request in the same way (handbook 13 §13.3).
- **Rate limits:** fixed windows in Valkey. Exchange: 30 per 10 minutes per address and 10 per 10 minutes per phone (keyed by a hash, never the number). Refresh: 300 per minute per address. If Valkey is down, requests are allowed.
- **Dev login:** `dev_phone` signs in without OTP, only when `APP_ENV=dev` and the database is local (`localhost`); against a shared database it answers 403 `auth.dev_login_disabled`.
- **Roles with scopes:** `identity.user_roles(user_id, role, scope_type, scope_id, status)`.

| Role | Scope | Status flow |
|---|---|---|
| customer | — | active |
| captain | society | applied → kyc_pending → verified → suspended |
| kitchen_partner, rider, packer | hub | applied → kyc_pending → verified → suspended |
| hub_manager, franchise_owner | hub | assigned by admin |
| ngo_coordinator | ngo | assigned by admin |
| admin | global | assigned |

- **Permissions:** a code-level matrix `permission → roles`, enforced by a FastAPI dependency (`require("orders:read", scope=hub_id)`). The role switch in the app is only UX.
- **Defence in depth:** Postgres Row-Level Security was planned for the hub-scoped tables but is **not built**: no table has a policy, and the API sets no `app.hub_ids`. [ADR-0038](../adr/0038-row-level-security-after-the-pilot.md) (Proposed) puts it off until after the pilot and puts tests on the checks in code instead: a route inventory and a cross-tenant matrix.

## 10.3 Events: transactional outbox

```mermaid
flowchart LR
    subgraph TX["One database transaction"]
        SVC["Module service<br/>e.g. orders.lock_order()"] --> W1["Write domain rows<br/>orders, order_events"]
        SVC --> W2["Insert platform.outbox row<br/>event_type, payload"]
    end
    W2 --> RL["Outbox relay (API, after each commit,<br/>plus a scheduled sweep)<br/>SELECT ... FOR UPDATE SKIP LOCKED"]
    RL --> TQ["Handlers in the API<br/>(Taskiq from the pilot)"]
    TQ --> H1["billing handler<br/>debit wallet"]
    TQ --> H2["notify handler<br/>push / WhatsApp"]
    TQ --> H3["ops handler<br/>procurement input"]
    H1 --> DD["Dedupe on event_id<br/>(idempotent consumers)"]
    H2 --> DD
    H3 --> DD
    RL --> MK["Mark outbox row sent_at"]
```
*Figure 10.2 — Outbox event flow (at-least-once, idempotent consumers)*

**Event catalog (v1)**

| Module | Events |
|---|---|
| identity | `identity.household_created`, `identity.data_export_ready` |
| subscriptions | `subscriptions.cycle_generated`, `subscriptions.box_ready`, `subscriptions.cutoff_reminder`, `subscriptions.box_approved`, `subscriptions.box_skipped` |
| orders | `orders.locked`, `orders.shortage_substituted`, `orders.packed`, `orders.dispatched`, `orders.at_society`, `orders.delivered`, `orders.delivery_failed` |
| billing | `billing.wallet_topped_up`, `billing.payment_failed`, `billing.refund_issued` |
| ops | `hub_ops.procurement_plan_ready`, `hub_ops.waste_logged` |
| logistics | `logistics.route_published`, `logistics.route_cancelled`, `logistics.plan_needs_review`, `logistics.pickup_completed` |
| partners | `partners.verified`, `partners.assignment_created` |
| community | `community.donation_verified` |
| intel | `intel.plans_ready`, `intel.forecast_ready` |

## 10.4 Scheduled jobs (IST, per hub; T = delivery day)

Each job is an internal endpoint, `POST /v1/internal/jobs/<name>`, protected by the `JOBS_TOKEN` secret and called by a GitHub Actions scheduled workflow for daily and weekly jobs (`jobs-staging.yml`, D21) and by a scheduler on the staging Oracle VM for minute-level ones (`scripts/jobs_scheduler.py`, D32). Jobs are idempotent, take a Postgres advisory lock and use the scheduled time, not the run time. Long ML jobs (`retrain_models`, forecasts, snapshots) run in `backend/training` on GitHub Actions (`training-jobs.yml`, D25), never inside the ML service or an API request.

| When | Job | Module |
|---|---|---|
| T-3 18:00 | `generate_weekly_plans` (meal plan → box drafts; VM scheduler) | intel → subscriptions |
| T-3 18:30 | `send_box_ready_notices` (draft → awaiting approval; publishes `subscriptions.box_ready`; M11 notifies; VM scheduler) | subscriptions → notify |
| T-1 19:00 | `remind_unapproved` (publishes `subscriptions.cutoff_reminder` once per unapproved box auto-approve will not take; VM scheduler) | subscriptions → notify |
| every minute | `send_deliveries` (push and WhatsApp, VM scheduler) | notify |
| T-1 20:55 | `apply_auto_approve` | subscriptions |
| **T-1 21:00** | **`cutoff_lock`** (Postgres advisory lock; idempotent; VM scheduler) | orders / billing |
| T-1 23:00 | `payment_grace_expiry` (VM scheduler) | orders |
| T-1 23:15 | `solve_routes` (a box plan per active hub for T; published when M7's check finds no problems, else `logistics.plan_needs_review`; also solves manual plans left queued; VM scheduler) | logistics ← intel |
| T 09:35 | `solve_tiffin_routes` (a lunch `tiffin` plan per active hub for T from M8's assignments, kitchens first then societies, in M7 without the ML service; published when M7's check is clean; VM scheduler; M7 §3.7) | logistics ← partners |
| every minute | `persist_gps_pings` (riders' pings from the Valkey stream into `logistics.gps_pings`; every minute in the morning window, plus 12:30 and 14:30 for the lunch tiffin run; VM scheduler) | logistics |
| T 16:00 | `close_routes` (completes routes still in progress; their bags ride back; VM scheduler) | logistics |
| T 20:30 | `hold_expiry` (bags still at the society become undelivered; VM scheduler) | logistics |
| T 20:45 | `schedule_redeliveries` (the one free redelivery for T+1, or the second miss refunded; VM scheduler) | logistics |
| Daily 03:43 | `purge_gps_pings` (pings older than 90 days; GitHub Actions) | logistics |
| Daily 03:33 | `rekey_kyc_documents` (KYC rows to the current key and pepper after a rotation; a no-op otherwise; GitHub Actions; M8 §3.1) | partners |
| T-1 21:10 | `forecast_uncommitted` → `build_procurement_plan` | intel → ops |
| T-1 21:30 | `assign_kitchens` (tiffin for day T) | intel → partners |
| T 05:00 | `build_packing_tasks` | ops |
| T 12:30 | `surplus_cascade` | ops |
| Daily 02:00 | `export_snapshots` (Postgres → Parquet in object storage, S3 API) + data-quality checks | intel |
| Sun 03:00 | `retrain_models` (champion/challenger) | training (GitHub Actions) |
| Hourly / daily / Mon 10:00 | `reconcile_payments` (hourly); `expire_kindness_points` (daily); `weekly_payouts` (partners' payables up to Sunday, eligible partners only, the simulated provider; GitHub Actions; M5 §3.5) | billing ← partners |
| Every 10 min / daily | `build_data_export` (VM scheduler); `expire_data_exports` (daily) | identity |
| Daily 04:18 | `expire_pending_grants` (staff role grants for numbers that never signed in, after 30 days; GitHub Actions; M1 §3.6) | identity |
| Daily 03:33 | `purge_deleted_users` (accounts 30 days after `DELETE /v1/me`; M1 §3.5) | identity |
| Daily 04:33 | `purge_notifications` (messages older than 180 days, with their deliveries) | notify |
| Daily 04:33 | `purge_payment_webhooks` (stored Razorpay webhooks older than 180 days, in batches; GitHub Actions; handbook 13 §13.5) | billing |
| Daily 04:03 | `purge_audit_log` (audit entries older than 3 years, in batches; the only delete the audit log's trigger allows; GitHub Actions; handbook 13 §13.11) | platform |
| Daily 04:03 | `purge_sent_outbox` (outbox events sent more than 30 days ago, in batches; GitHub Actions; handbook 13 §13.5) | platform |
| Every 10 min | `expire_proposals` (VM scheduler) | assistant |
| Daily 03:33 | `monitor_drift` (realised WAPE per hub, delivery day and data source, acceptance per source → `model_metrics`, drift flags against the same hub and source's backtest) | intel |
| Every 15 min / daily 02:40 | `refresh_analytics` (facts for delivery dates T-3 to T+1 and community facts since its last run, then the daily KPI and impact views; VM scheduler); `refresh_analytics_nightly` (the last 35 days, every household, 6 weeks of partner earnings, assignment runs, then every view; GitHub Actions); `rebuild_analytics` by hand (M12 §3.2) | analytics ← every module's facade |

## 10.5 Key endpoints per module (v1)

| Module | Endpoints |
|---|---|
| M0 platform | `/health`, `/ready`, `POST /files/presign`; internal `GET /internal/jobs`, `POST /internal/jobs/{name}` (`JOBS_TOKEN`) |
| M1 identity | `POST /auth/exchange`, `/auth/refresh`, `GET/PATCH /me`, `/households`, `/households/{id}/members`, `/addresses`, `/consents`, `/me/roles`, `POST/GET /me/data-export`, `DELETE /me`; console: `/admin/users`, `/admin/user-roles`, `/hubs/{id}/staff` (M1 §3.6) |
| M2 catalog | `/products`, `/search?q=`, `/products/{id}/substitutes`, `/recipes`, `/prices?hub=`, `/festivals`, `/categories`; console: `/admin/products`, `/admin/recipes`, `/admin/festivals`, `/hubs/{id}/price-lists` (M2 §3.3), `/hubs/{id}/tiffin-menus` with `/tiffin-menus/{id}/approve`, `/send-back`, `/reopen` (M2 §3.4); kitchen app: `/kitchens/me/tiffin-menus` with `PATCH …/{id}` and `…/{id}/withdraw` (M2 §3.5) |
| M3 subscriptions | `/plans`, `/subscriptions`, `/cycles/current`, `/cycles/preview`, `PATCH /cycles/{id}/lines`, `PUT /cycles/{id}/meals`, `POST /cycles/{id}/approve`, `/skip`, `/unskip`, `/feedback`, `/budget-lock`; console: `/hubs/{id}/cutoff`, `/hubs/{id}/delivery-dates`, `/hubs/{id}/delivery-days`, `/admin/plans` (M3 §3.4, §3.5); green slots, off by default (`GREEN_SLOTS_ENABLED`, else 404): `POST /cycles/{id}/slot-quotes`, `PUT /cycles/{id}/slot` (M3 §3.6, M10 §3.8) |
| M4 orders | `/orders` (GET; POST for tiffins), `/orders/{id}`, `/orders/{id}/events` (SSE or JSON), `/orders/{id}/pay`, `/orders/{id}/issues`, `/orders/{id}/addons`, `/orders/{id}/cancel`, `/slots`, `/tiffin-menus`; console: `/admin/order-issues` (M4 §3.3–§3.6); a green-slot move shows as `discount_paise` and `discount_code` on the order (M4 §3.9) |
| M5 billing | `/wallet`, `/wallet/topups`, `/wallet/refund-to-source`, `/wallet/refunds`, `/payments/webhook/razorpay`, `/kindness/balance`, `/kindness/entries`, `/statements?period=` (`&account=earnings` for a partner), `/payouts`; console: `/admin/reconciliation`, `/admin/payouts`, `/admin/payouts/{id}/retry`, `/admin/refunds` (read-only, served by M4, M5 §3.8); `/mandates` at the pilot (M5 §3.3–§3.7) |
| M6 ops | `/hubs/{id}/procurement-plans`, `/purchase-orders`, `/grn`, `/packing-tasks`, `/hubs/{id}/shortages` (M6 §3.6), `/waste-logs`, `/vendors` |
| M7 logistics | `/routes?date&slot`, `/routes/{id}/live` (SSE), `/stops/{id}/handover`, `/deliveries/{order}/proof`, `/pickups` |
| M8 partners | `/partner-applications`, `/kyc-documents`, `/trainings`, `/kitchen-capacity`, `/assignments`, `/earnings`, `/earnings/certificate` (income certificate: a 5-minute link to a PDF, M8 §3.7), `/payouts`; console: `/partners/{id}/earnings/certificate` (hub staff, audit-logged), `/hubs/{id}/fairness` (M8 §3.8); public, no sign-in: `GET /public/cooks/{handle}` (the public cook page, only with the cook's consent; M8 §3.5) |
| M9 community | `/societies`, `/societies/{id}/unlock`, `/referrals`, `/donations`, `/drives`, `/ngos`, `/ngo/offers`, `/ngo-handoffs`, `/impact` (`scope=me` or `society`); console: `GET` and `POST /admin/societies` (created on the shared path of society requests, M9 §3.1), `PATCH /admin/societies/{id}` (boundary polygon and towers, M9 §3.6), `/admin/society-requests` (M9 §3.9) |
| M10 intel (ml, internal) | `/plan/week`, `/basket/rank`, `/substitutes`, `/forecast/run`, `/route/solve`, `/assign/kitchens`, `/slots/price`; admin `/models`, `/health/ai` |
| M11 notify | `/notifications` (inbox, `read`, `read-all`), `/notifications/preferences`; push token via M1 `PUT /me/push-token` |
| M12 analytics | `/analytics/ai-health` (built, admin), `/analytics/*` (KPIs, cohorts, partner earnings, unit economics, impact; no KPI shows one partner's pay); public, no sign-in: `GET /public/societies/{slug}` (the society page, small numbers hidden; M12 §3.7) |
| M13 assistant | `/assistant/messages` (JSON in v0; SSE later), `/assistant/sessions/{id}`, `/assistant/confirm/{proposal}`, `/assistant/proposals/{id}/reject` |

## 10.6 External integrations

```mermaid
flowchart LR
    subgraph GB["GharBasket platform (Render, Vercel, Neon)"]
        API["api<br/>outbox handlers + jobs"]
        ML["ml service<br/>(Render free web service)"]
    end
    MOB["Mobile app<br/>(Capacitor)"] --> FBA["Firebase Auth<br/>phone OTP"]
    MOB --> API
    API --> FBA
    API --> FCM["Firebase Cloud Messaging<br/>push"]
    API --> WA["WhatsApp Cloud API<br/>templates (test number)"]
    API --> RZ["Razorpay<br/>Checkout, UPI Autopay, Route"]
    RZ -->|"signed webhooks"| API
    ML --> OSRM["OSRM (self-hosted)<br/>distance / time matrix"]
    MOB --> TILES["Map tiles<br/>OpenFreeMap / MapTiler"]
    API --> S3["Cloudflare R2 (S3 API)<br/>media, KYC (private), lake"]
    MOB -->|"presigned upload"| S3
    ML --> CL["Claude API<br/>assistant, triage"]
    API --> OTEL["OpenTelemetry<br/>Grafana Cloud"]
    MOB --> PH["PostHog<br/>events, flags, A/B"]
```
*Figure 10.3 — Integration map*

| Integration | Purpose | Prototype mode | Notes |
|---|---|---|---|
| Firebase Auth | Phone OTP | Free tier (test numbers) | Avoids TRAI DLT SMS registration in the prototype; ID tokens verified with PyJWT; real OTPs need the Blaze plan at the pilot |
| FCM | Push notifications | Free | HTTP v1 API with a service-account key; tokens on M1's `identity.sessions` |
| WhatsApp Cloud API | Order/box notifications | Test number | Template messages only |
| Razorpay | Top-ups, UPI Autopay, partner payouts (Route) | Test mode | Our own thin async client on httpx2 (not the official SDK); webhook signatures verified; hourly reconciliation; UPI Autopay from the pilot phase |
| OSRM | Road distance/time matrix | Self-hosted (MMR extract) | No Google Maps bills |
| Map tiles | Map display | OpenFreeMap / MapTiler free | MapLibre GL |
| Claude API | Assistant, complaint triage | Pay-as-you-go, capped | Model chosen after S8 eval |
| Cloudflare R2 (S3 API) | Media, KYC docs, data lake, MLflow artifacts | Free tier (`gb-staging-*` buckets); SeaweedFS locally | Private bucket + signed reads for KYC; code uses the S3 API only |

## Decisions & open questions

- **D3** — FastAPI modular monolith; OpenAPI as the contract ([ADR-0003](../adr/0003-python-fastapi-backend-and-ml-service.md) in [`docs/adr/`](../adr/)).
- **D4** — Closed-loop wallet + UPI Autopay; KYC only for people we pay ([ADR-0004](../adr/0004-closed-loop-wallet-and-upi-autopay.md)).
- **D20** — Free-tier hosting: Render, Vercel, Neon, Cloudflare R2, Infisical ([ADR-0020](../adr/0020-free-tier-hosting-render-vercel-neon-r2.md), supersedes ADR-0011 and ADR-0015).
- **D21** — Jobs without a broker: Postgres outbox and internal job endpoints ([ADR-0021](../adr/0021-jobs-without-a-broker.md)).
- **D22** — Generated API client: openapi-typescript + openapi-fetch + openapi-react-query ([ADR-0022](../adr/0022-api-client-openapi-fetch.md)).
- **D24** — Sign-in: Firebase phone OTP, then our own tokens; cookies and CSRF checks for browsers ([ADR-0024](../adr/0024-sign-in-firebase-otp-own-tokens.md)).
- **Open:** confirm Razorpay Checkout behaviour inside the Capacitor WebView and Firebase phone auth on Capacitor (Sprint 0 spikes).

Related: [Chapter 06 — Domain lifecycles](06-domain-lifecycles.md) · [Chapter 07 — Workflows](07-workflows.md) · [Chapter 13 — Security and compliance](13-security-and-compliance.md)
