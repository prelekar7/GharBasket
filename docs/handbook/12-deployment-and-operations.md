# Chapter 12 — Deployment and Operations

> **In short:**
> - Staging is **live** at `https://api.gharbasket.co.in` (D35; `https://gharbasket-api.onrender.com` still works) and runs on **free tiers only** (D20): the API on a **Render** free web service in Singapore (Docker image built by Render from the repo), **Render Free Key Value** (Valkey), the PWA and console on **Vercel**, files on **Cloudflare R2**. No server of our own to patch; TLS comes from the platforms.
> - **PostgreSQL 18 is on Neon** (Singapore): one shared database for the Infisical `dev` and `staging` environments, with guardrails. There is no database branch per PR. Daily work uses local Docker Postgres.
> - **Deploys:** every green CI run on `main` triggers `deploy-staging.yml`, which runs `alembic upgrade head` on Neon, calls the Render deploy hook and runs a smoke test. CI on `main` cancels a superseded run, so only the newest commit deploys. The repository is public, so Actions minutes are free. Scheduled jobs are internal endpoints called by a GitHub Actions schedule for daily and weekly jobs (D21) and by a scheduler on the staging **Oracle VM** for minute-level ones (D32). Training and data jobs run in GitHub Actions (`training-jobs.yml`, `backend/training`). Secrets live in **Infisical**.
> - **Backups:** staging is a Neon child branch with no point-in-time restore. Its restore points are the `before-demo-*` branches of `just staging-demo`, and a daily `pg_dump` to a private R2 bucket, kept 30 days (`backup-staging.yml`, §12.4).
> - **Observability:** structlog JSON logs, UptimeRobot (which also keeps the free API awake), PostHog. Explicit SLOs; runbooks are planned and written before the pilot (S10).
> - **ML runtime (D25, serving host amended by D30):** the ML service is a second free **Render web service** (`gharbasket-ml`) without OSRM (routing uses haversine; Hugging Face Docker Spaces now need a paid plan, [ADR-0030](../adr/0030-ml-service-on-render-free.md)); models and the data lake live on R2 with a `latest.json` pointer per model; MLflow stays local. No keep-alive pings: both free web services share the workspace's 750 instance hours a month.
> - **Still open:** paid plans plus the pilot database location (Neon Singapore or a paid Mumbai Postgres), decided before P6.

---

## 12.1 Deployment topology

```mermaid
flowchart TB
    subgraph DEV["User devices"]
        PH["Android phone<br/>GharBasket app (Capacitor)"]
        PWA["Browser<br/>PWA (iPhone, desktop)"]
        ADM["Laptop browser<br/>Console"]
    end

    subgraph VERCEL["Vercel"]
        WPWA["PWA<br/>Vite build"]
        CON["console<br/>Next.js 16"]
    end

    subgraph RENDER["Render, Singapore (free)"]
        API["api<br/>FastAPI + uvicorn (Docker)<br/>outbox relay, internal job endpoints"]
        VK[("Key Value (Valkey)<br/>rate limits, sign-out deny-list")]
    end

    subgraph NEON["Neon, Singapore"]
        PG[("Postgres 18<br/>shared dev + staging database")]
    end

    R2[("Cloudflare R2<br/>gb-staging-* buckets")]

    subgraph MLR["Render free web service gharbasket-ml (Singapore, D30)"]
        MLS["ml<br/>FastAPI (rule planner fallback, routing by haversine, inference)"]
    end

    subgraph EXT["External services"]
        FB["Firebase<br/>Auth + FCM"]
        RZ["Razorpay"]
        WA["WhatsApp Cloud API"]
        CL["Claude API"]
        GH["GitHub Actions<br/>CI, migrations, deploy hook,<br/>daily/weekly jobs, training"]
        CJ["Oracle VM (Mumbai)<br/>minute-level jobs"]
        INF["Infisical<br/>secrets"]
        OBS["UptimeRobot, PostHog"]
    end

    PH -->|"HTTPS + Bearer"| API
    PWA --> WPWA
    ADM --> CON
    WPWA -->|"same-origin /v1/* rewrite"| API
    CON -->|"same-origin /v1/* rewrite"| API
    API --> PG
    API --> VK
    API --> R2
    API -.-> MLS
    MLS -.->|"polls latest.json"| R2
    API --> FB
    API --> WA
    API --> RZ
    MLS -.-> CL
    INF -->|"synced secrets"| GH
    GH -->|"alembic upgrade head"| PG
    GH -->|"Render deploy hook"| API
    GH -->|"POST /v1/internal/jobs/{name}"| API
    CJ -->|"POST /v1/internal/jobs/{name}"| API
    GH -->|"lake and models"| R2
    OBS -->|"/v1/health every 5 min"| API
```
*Figure 12.1 — Deployment diagram (UML-style: nodes as subgraphs, containers inside)*

### What runs where

| Piece | Where | Purpose | Notes |
|---|---|---|---|
| api | Render free web service (Singapore) | FastAPI modular monolith; relays outbox rows after each commit; serves `POST /v1/internal/jobs/<name>` | Sleeps after 15 minutes idle; UptimeRobot calls `/v1/health` every 5 minutes (750 free hours a month cover 24×7). `/v1/health` never touches the database, so Neon can still go idle |
| valkey | Render Free Key Value (same region) | Rate-limit counters, sign-out deny-list | In-memory, may lose data on restart; the API keeps working without it |
| postgres | Neon (Singapore) | All module schemas, the outbox (the job queue, D21) | One shared database for `dev` and `staging` |
| files | Cloudflare R2 (S3 API, region `auto`) | Media, private KYC files and proofs | SeaweedFS locally; the code uses the S3 API only |
| PWA and console | Vercel | Static PWA build and the Next.js console | `/v1/*` rewrites to the API, so browser cookies are same-origin; preview deployment per PR |
| ml | Render free web service `gharbasket-ml` (Singapore, Docker `backend/ml/Dockerfile.render`; ADR-0030) | The pantry twin, routing, kitchen assignment, slot pricing, the basket ranker; the CP-SAT weekly planner is too slow at 0.1 CPU, so staging plans come from the rule planner | No OSRM: `OSRM_URL` is unset and routing prices with haversine. 512 MB and 0.1 CPU; sleeps after 15 idle minutes and wakes in about a minute, and the API's fallbacks cover that. Render deploys it by itself for each commit on `main` that changes `backend/ml/**`, `pyproject.toml`, `uv.lock` or `.dockerignore` (`autoDeployTrigger: commit` in `render.yaml`; no deploy hook). No keep-alive pings: it shares the 750 free instance hours with the API. `Smoke ML` (`smoke-ml.yml`) checks every endpoint by hand and daily at 06:40 IST. The full image with OSRM (`backend/ml/Dockerfile`) is for local runs and a paid host |
| training and data jobs | GitHub Actions (`training-jobs.yml`, `backend/training`) | Data collection, training, forecasts, snapshots | Reads Neon (read-only role) and R2; hands results to the API's internal endpoints with `JOBS_TOKEN` |
| models and lake | Cloudflare R2 (`gb-lake`, `gb-mlflow`) | Snapshots, external data, model versions with a `latest.json` pointer per model | Promotion is manual (`just promote`, D25); the ML service on Render follows `latest.json` every 10 minutes with a read-only token (`S3_*` on `gharbasket-ml`) |
| MLflow | Local only (Docker Compose) | Experiment tracking | Never hosted (D25) |
| worker | None until the pilot | — | No broker for now (D21): the outbox relay and the job endpoints do the work. Taskiq returns when a paid worker exists |

Production for the pilot is not set up yet. Its plan is ADR-0036; the repository side (deploy, backup and usage workflows) and the owner's setup checklist are §12.9. Before P6 we decide on paid plans (the API host, a worker, Firebase Blaze for real OTPs) and on where the pilot database lives.

## 12.2 Hosted services used

| Need | Service | Notes |
|---|---|---|
| Compute (API) | Render free web service, Singapore | Docker image built by Render from the repo |
| Cache and short-lived data | Render Free Key Value | Not durable; only rate limits and the deny-list |
| Database | Neon (Postgres 18) | Shared `dev` + `staging` database; guardrails in §12.3 |
| Object storage | Cloudflare R2 | `gb-staging-*` buckets; private files are read through short-lived signed URLs |
| Web hosting | Vercel | PWA and console; PR previews |
| Secrets | Infisical (`dev`, `staging`, `prod`) | `infisical run --env=…`; synced to GitHub Actions secrets; never in the repo |
| Builds, migrations, schedules | GitHub Actions | CI, `alembic upgrade head` on Neon, Render deploy hook, daily and weekly job calls (`jobs-staging.yml`), training and data jobs (`training-jobs.yml`) |
| Minute-level schedules | Oracle Cloud Always Free VM, Mumbai | `scripts/jobs_scheduler.py` (service `gharbasket-jobs`): the 21:00 cut-off, the outbox sweep every few minutes, proposal expiry: `POST /v1/internal/jobs/<name>` with `JOBS_TOKEN` (D32). The same VM runs the mandi collector |
| Alerts | healthchecks.io (free) and UptimeRobot (free) | Three healthchecks (`scheduler`, `cutoff`, `ops`) tell a team Telegram group and email when a job fails or the cut-off is missed; UptimeRobot watches `/v1/health` every 5 minutes (D33, §12.5) |
| ML serving | Render free web service, a second one next to the API | The ML service, without OSRM (D30) |
| DNS and TLS | Cloudflare DNS for `gharbasket.co.in` (D35) | Records are DNS only (not proxied); TLS by Render and Vercel. §12.2 "Pointing the domain" |
| Cost | Free tiers only until the pilot | Nothing here can bill us during development. The repository is public, so GitHub Actions minutes are free |

### How a change reaches staging
1. A PR merges into `main`, and CI runs on the merge commit. CI's concurrency group is per ref with `cancel-in-progress`, so a newer push to `main` cancels the older run; a cancelled run never deploys, and only the newest commit does.
2. When CI passes (`workflow_run` on a push, never on a PR), `.github/workflows/deploy-staging.yml`:
   - runs `alembic upgrade head` on Neon (the direct URL);
   - calls the Render deploy hook with `?ref=<commit>`;
   - waits until `/v1/health` reports that commit;
   - runs the smoke test (`scripts/smoke-staging.sh`, also `just cloud <url>`).

   The workflow queues deploys (one at a time, no cancelling, so a migration is never cut off half-way) and skips with a notice while any of its four secrets is missing. It can also be started by hand (`workflow_dispatch`).
3. Render builds `backend/api/Dockerfile` (uv, Python 3.13, non-root) and starts uvicorn on `$PORT` with `--no-proxy-headers` (the caller's address comes from the PWA proxy's header or `CLIENT_IP_SOURCE`, M0 §6.3). Render's own auto-deploy is off (`render.yaml`), so a commit is never deployed before its migrations.
4. Migrations are expand-then-contract (add first, remove a release later), so the old API keeps working while they apply.

**One-time setup (owner: Prathamesh Relekar):**
1. Add `APP_ENV`, `JWT_SIGNING_KEY`, `REFRESH_TOKEN_PEPPER`, `KYC_ENCRYPTION_KEY`, `KYC_HASH_PEPPER` and `JOBS_TOKEN` (each `openssl rand -base64 48`; the API refuses to start with one shorter than 32 bytes) to Infisical `staging`. `KYC_KEY_VERSION` (default 1) names the KYC key; raise it when the key is rotated.
2. Sign up to Render with GitHub and give it access to this repository only. Then Render → New → **Blueprint** → this repo, which reads `render.yaml`. Enter the `sync: false` values from Infisical.
3. Copy the API's deploy hook (Settings → Deploy Hook).
4. Add the GitHub Actions secrets `DATABASE_URL_DIRECT` (Neon, direct), `RENDER_DEPLOY_HOOK_URL`, `JOBS_TOKEN` and `STAGING_API_URL` (done; the deploy workflow needs exactly these four).
5. Add an UptimeRobot monitor on `/v1/health` every 5 minutes (email alerts), and the three healthchecks.io checks of ADR-0033 (`scheduler`, `cutoff`, `ops`; §12.5) with a Telegram group and email as their notifications. Their ping URLs go into Infisical `staging` as `HC_PING_URL`, `HC_CUTOFF_URL` and `HC_OPS_URL`; `HC_OPS_URL` is also a GitHub Actions secret.
6. Minute-level jobs (ADR-0032): every `runner: vm` entry of `infra/jobs/schedule.yaml`, the one schedule of every job, is called by `scripts/jobs_scheduler.py` on the Oracle VM (the minute-level ones run only in short windows around the events that need them, to let Neon sleep; set the Neon compute to a fixed 0.25 CU). It reads the crons in IST and calls `POST <STAGING_API_URL>/v1/internal/jobs/<name>` with `Authorization: Bearer <JOBS_TOKEN>` and the minute as `scheduled_for`; a call that does not reach the app (429, 502–504, connection error, timeout) is tried again three times. Once per VM: `just jobs-vm setup <ip> <key>`, then `infisical run --env=staging -- just jobs-vm env <ip> <key>` (writes `API_URL` and `JOBS_TOKEN` to a mode-600 file and starts the service; the optional `HC_PING_URL`, `HC_CUTOFF_URL` and `HC_OPS_URL` turn on the healthchecks.io alerts, ADR-0033). The service pulls `main` every 15 minutes, so a merged schedule needs nothing more; run `env` again after a new `JOBS_TOKEN`. `just jobs-vm status <ip> <key>` shows the last calls, `just jobs-vm due <ip> <key> 2026-11-05T21:00` the jobs of a minute. The `actions` entries run from `jobs-staging.yml`. Production has its own instance on the same VM and its own workflow (§12.9, "Production's scheduled jobs").
7. Training jobs (`training-jobs.yml`, ADR-0025): add the GitHub Actions secrets `DATA_GOV_IN_API_KEY` (data.gov.in → My account → API key), `S3_ENDPOINT_URL`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`: an R2 token that can read and write the staging buckets `gb-staging-lake` and `gb-staging-mlflow` (the `gb-lake` / `gb-mlflow` names are the local SeaweedFS defaults; staging's buckets are `gb-staging-*`, set in `training-jobs.yml`, `render.yaml` and `scripts/mandi-on-vm.sh` and `scripts/mandi-on-mac.sh`). Best its own token (Object Read & Write on those two buckets), kept in Infisical `staging` as `TRAINING_S3_ACCESS_KEY` / `TRAINING_S3_SECRET_KEY` and copied to the GitHub secrets without printing them; the VM and Mac collectors fall back to the API's `S3_*` keys when it is absent, and `DATABASE_URL_RO`: `infisical run --env=staging -- scripts/neon-ro-role.sh` creates the read-only role `gharbasket_ro` (SELECT on the catalog, subscriptions, orders and intel schemas and the two household tables only; every transaction read-only), checks it cannot write or read `identity.users`, and sets the secret without printing it. Running it again rotates the password. Until the secrets exist each job skips with a notice. `collect_mandi` cannot run on Actions (api.data.gov.in refuses connections from outside India): it runs on an Oracle Cloud Always Free VM in Mumbai (VM.Standard.E2.1.Micro, Ubuntu 24.04): `scripts/mandi-on-vm.sh setup <ip> <key>` installs it with a daily systemd timer at 18:45 IST (a run missed while the VM was down runs at boot; each run pulls `main` first), `infisical run --env=staging -- scripts/mandi-on-vm.sh env <ip> <key>` copies its secrets, and `run` and `status` show the log and the timer. A Mac in India with `scripts/mandi-on-mac.sh install` (launchd, daily 18:45; needs `infisical login`) is the fallback; it ran the job until the VM took over and is now uninstalled.

8. The caller's address (M0 §6.3). One name, `ORIGIN_SECRET`, in Infisical, on Vercel and on Render. Do this **before** merging the API change that reads it, because staging refuses to start without `ORIGIN_SECRET` and `CLIENT_IP_SOURCE`.
   1. Generate the secret once with `openssl rand -hex 32`. It must be 64 hex characters, with no space or line break: the API refuses a secret with spaces, line breaks or non-ASCII characters, or one shorter than 32 bytes. Store it in Infisical `staging` as `ORIGIN_SECRET`.
   2. Vercel, PWA project → Settings → Environment Variables: add `ORIGIN_SECRET` with the same value, for Production only, type Secret, never with a `VITE_` prefix. Redeploy production, so the `/v1/*` route sends it. The deployed API ignores it until step 4.
   3. Render, `gharbasket-api` → Environment: set `ORIGIN_SECRET` (the same value), `CLIENT_IP_SOURCE=header:true-client-ip` and `PROXY_CLIENT_IP_SOURCE=header:x-gb-visitor-ip` (set by the PWA's middleware, `frontend/mobile/middleware.js`; `xff:4` was used until 28 Nov 2026 and is the fallback if the middleware stops running), and delete `PROXY_CLIENT_IP_HEADER` (`x-real-ip` never arrives, and Vercel passes a visitor's own `x-vercel-forwarded-for` through; handbook 13 §13.3). `render.yaml` lists them, but a Blueprint may not apply a changed value to an existing service, so check them in the dashboard. Saving restarts the running API, which ignores them.
   4. Merge the API change. After its deploy, run the checks of handbook 13 §13.3, check 1 first. Render's logs must show no `client_ip_proxy_secret_mismatch`.
   - **Rotating the secret**, without a gap:
     1. Render: set `ORIGIN_SECRET_PREVIOUS` to the old value and `ORIGIN_SECRET` to the new one. The API now accepts both.
     2. Vercel: set `ORIGIN_SECRET` to the new value and redeploy the PWA. Update Infisical.
     3. Render: remove `ORIGIN_SECRET_PREVIOUS`.

     A PWA request whose secret matches neither value is counted by Vercel's address, one counter shared by every PWA user. It is logged as `client_ip_proxy_secret_mismatch` (at most once a minute, without the value).
9. Which Razorpay money is in play (M5 §3.10, ADR-0037). `RAZORPAY_MODE` is `test` (the default when unset; `render.yaml` lists it with `sync: false`, so Render keeps whatever value is set in its dashboard) or `live`. Set it in Infisical `staging` and on Render together, with the keys of that mode. The API refuses to start when they disagree: `test` takes only `rzp_test_` keys, and `live` takes only `rzp_live_` keys, needs `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`, and runs only with `APP_ENV` staging or prod. The start-up log line `api_started` and `/v1/ready` (operator token) report `payments_mode`; `/v1/health` does not. Each payment records its mode, and only the running mode's payments are credited, refunded to and reconciled. Switch with the cut-over procedure, [`live-cutover.md`](../runbooks/live-cutover.md): flush test refunds, switch keys and mode together, run `billing_cutover_prepare` until it reports no blockers, then `billing_cutover_live`.

### Vercel projects (PWA and console)

Two Vercel projects are imported from this repository (Git integration, production branch `main`, a preview per PR). Prathamesh Relekar creates and owns them on his Vercel account (§12.8): Vercel connects a repository only through its owner's GitHub account, and the free Hobby plan has no team members, so a collaborator cannot create or join them. Yash Salunkhe supplies the settings below and checks each site after a deploy. Hobby is for non-commercial use, which covers staging on Razorpay test keys; taking real payments needs the Pro plan or another host (a pilot decision).

| Setting | PWA (`frontend/mobile`) | Console (`frontend/console`) |
|---|---|---|
| Framework preset | Vite | Next.js |
| Root Directory | `frontend/mobile` | `frontend/console` |
| Include source files outside the Root Directory | on (the default for new projects; needed for `frontend/packages/ui` and the pnpm workspace) | on |
| Install, build and output commands | the defaults. **Do not override the install command**: a plain `pnpm install` there makes Vercel use its oldest pnpm (6) | the defaults |
| Environment, both projects | `ENABLE_EXPERIMENTAL_COREPACK=1` (so the pinned `packageManager` pnpm is used) | the same |

The root `prepare` script installs the git hooks (`lefthook install`), which exits with an error where there is no `.git` directory; it now skips itself when `VERCEL` is set, as it is in every Vercel build. (`LEFTHOOK=0` does not help: it turns the hooks off, not their installation.)

**PWA.** The Routing Middleware `frontend/mobile/middleware.js` sends `/v1/*` to the API, and `frontend/mobile/vercel.json` sends every other path except `/v1/` to `index.html` (the single-page app), so browsers use the API's cookies same-origin (ADR-0024). The API origin is fixed in `middleware.js` (`API_ORIGIN`): moving to another API means editing it. The service worker already keeps `/v1/` out of its navigation fallback. The middleware sets two request headers, replacing any value the visitor sent: `x-origin-secret` to the project's `ORIGIN_SECRET` (Production only, type Secret, never `VITE_`; removed when unset, as on previews), so the API can tell its own proxy from a direct caller, and `x-gb-visitor-ip` to Vercel's own visitor address, which the API counts its per-address limits by (handbook 13 §13.3). `vercel.json` must not use `routes`: a `routes` entry that sends `/v1/*` to another host is answered before the middleware runs, so on 27 Nov 2026 the visitor header never arrived and a caller's own header reached the API. Because the fallback skips `/v1/`, a deployment where the middleware does not run answers `/v1/*` with 404 instead of the app. The middleware runs on the Node.js runtime (`config.runtime: "nodejs"`) and reads the secret as `process.env.ORIGIN_SECRET`, written out in full: on the Edge runtime only such direct reads are filled in, and passing `process.env` along as an object left the secret empty, so the API saw no proxy at all (28 Nov 2026, reverted in #615). Environment (public values, from Infisical `staging`; `pnpm env:pull` in `frontend/mobile` prints them): the five `VITE_FIREBASE_*`, `VITE_FIREBASE_TEST_MODE` (`true` only while using Firebase's fictional test numbers), and `VITE_PUBLIC_WEB_URL` = `https://gharbasket.co.in`, the **console's** address, not the PWA's: neighbour invite links are `<that>/s/<slug>`, and the `/s/` landing page lives on the console (the PWA has no `/s/` route). Leaving it unset gives the same default (`features/community/invite.js`); setting it to the PWA's address sent every invite to a not-found page (2026-11-13). Infisical keeps the Firebase values **without** the prefix (`FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_APP_ID`, `FIREBASE_MESSAGING_SENDER_ID`); `env:pull` adds `VITE_` for a local `.env.local`, but on Vercel each one is entered by hand under its `VITE_` name. Vercel refuses a `VITE_` name of type Secret (the prefix puts the value in the browser bundle), so these five are type **Config**: Firebase's web config is public by design. Nothing else from Infisical ever gets a `VITE_` name. Vite bakes the values into the build, so a value added after a deploy needs a redeploy (without the build cache), and an open tab keeps the old build until its "New version available" banner is accepted. A missing value shows as "We couldn't send the code" on every number (2026-11-13). Never set `VITE_API_MOCK`: builds drop the mocks anyway. Also add the PWA's domain under Firebase console → Authentication → Settings → Authorized domains, or phone sign-in is refused.

**Console.** It does **not** use a `/v1/*` rewrite, by design (`lib/auth-api.js`): its server calls the API and copies the cookies, and nothing in the browser calls the API, so a rewrite would only publish the whole API on the console's address. In real mode it needs `GB_API_MOCK=false` and `GB_API_URL=https://api.gharbasket.co.in`; with `GB_API_MOCK` unset, Vercel's **production** deployment (`VERCEL_ENV=production`) uses the real API and previews keep the demo data (`lib/sign-in.js`). **Staff sign in with their phone and a Firebase SMS code** (`app/(auth)/login/PhoneSignIn.jsx`): the browser proves the number with the Firebase JS SDK (invisible reCAPTCHA), and the server action sends the Firebase ID token to `POST /v1/auth/exchange` with `staff_only`, so a number that is not staff gets no account. It needs the staging Firebase project's web config on the console project: `GB_FIREBASE_API_KEY`, `GB_FIREBASE_AUTH_DOMAIN`, `GB_FIREBASE_PROJECT_ID` and `GB_FIREBASE_APP_ID` (the same values as the PWA's `VITE_FIREBASE_*`; a web config is public by design), and `gharbasket.co.in` as an authorised domain in Firebase. `GB_FIREBASE_TEST_MODE=true` is for fictional test numbers on a developer machine only. Without the Firebase values the page says sign-in is not available. **`GB_DEV_LOGIN` must not be set on the live console:** it shows development "Continue as" buttons, which in mock mode sign anyone in over demo data (against the real API they fail, since the API allows dev login only with `APP_ENV=dev` and a local database). The public pages have their own switch, `GB_PUBLIC_API_MOCK` (it follows `GB_API_MOCK` when unset): set it to `false` with `GB_API_URL` so a neighbour invite link (`/s/<society>`) shows the real society, and a cook's shared link (`/cook/<handle>`, M8 §3.5) her real page. In that mode the landing page has no "Home cooks" link, because a cook page exists only once a kitchen turns hers on.

**After the first deploy:**
1. Point the domains at them ("Pointing the domain" below), then send both addresses (`https://gharbasket.co.in`, `https://app.gharbasket.co.in`) to Prathamesh to add to `WEB_ORIGINS` on Render. The API's origin check applies to browser requests, so the PWA needs it; the console's server calls carry no `Origin`, so it probably does not. A preview deployment has its own address that is not in `WEB_ORIGINS`, so signing in on a preview is expected to be refused until that address is added.
2. Smoke test the PWA: `curl https://<pwa-address>/v1/health` answers `{"status":"ok",...}` through the rewrite; deep links such as `/week` load; sign in with a Firebase test number and reload the page (the session survives).

### Pointing the domain (D35)

`gharbasket.co.in` is registered with its DNS on Cloudflare. Every record is **DNS only** (grey cloud): Render and Vercel issue their own certificates, and Cloudflare's proxy would sit in front of them. Cloudflare's SSL/TLS mode is Full (strict), so a record proxied by mistake still checks the certificate. The platform addresses (`*.onrender.com`, `*.vercel.app`) keep working, so a record can be removed at any time without an outage.

| Name | Serves | Record | State |
|---|---|---|---|
| `api.gharbasket.co.in` | The API (Render `gharbasket-api`) | CNAME `gharbasket-api.onrender.com`, added under Render → Settings → Custom Domains | Live since 2026-11-11 |
| `gharbasket.co.in`, `www` | The console: its public pages (`/s/<slug>`) and the staff console. `www` redirects to the bare name | The records Vercel shows under the console project → Settings → Domains | When the console is on Vercel |
| `app.gharbasket.co.in` | The PWA | The CNAME Vercel shows under the PWA project → Settings → Domains | When the PWA is on Vercel |

Both web names are already authorised in Firebase (Authentication → Settings → Authorized domains). When a name goes live, set the values that point at it:
- **Render:** `WEB_ORIGINS` (`https://gharbasket.co.in,https://app.gharbasket.co.in`), `PUBLIC_WEB_URL`, `APP_WEB_URL`, `CONSOLE_URL`.
- **Vercel:** `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL` and `GB_API_URL` on the console; `VITE_PUBLIC_WEB_URL` on the PWA. Redeploy after a change: Vite and `NEXT_PUBLIC_*` values are baked into the build. Vercel builds through Turborepo, which passes a build only the variables `turbo.json` declares (plus `NEXT_PUBLIC_*` and `VITE_*`); the console's `GB_*` switches are declared there, so a new build-time variable with another prefix must be added to its `build.env` too, or the prerendered pages (the landing page) never see it.
- **Infisical `staging` and GitHub Actions:** `STAGING_API_URL` and `API_BASE_URL` (the Capacitor build) are `https://api.gharbasket.co.in`. After changing `STAGING_API_URL`, run `just jobs-vm env` and `scripts/mandi-on-vm.sh env` again so the Oracle VM uses it.
- **Outside the repo:** the Razorpay test webhook and the UptimeRobot monitor use `https://api.gharbasket.co.in`.

## 12.3 Database hosting and the latency note

- **Neon** hosts one shared database for the Infisical `dev` and `staging` environments, with PostGIS and pgvector. There is no branch per PR.
- **Guardrails** on the shared database:
  - migrations reach Neon only from the GitHub Actions deploy workflow after merge (`GB_ALLOW_REMOTE_MIGRATIONS=1`);
  - each migration run on a shared database writes its `APP_ENV` into the one-row `platform.environment` ([ADR-0036](../adr/0036-production-environment-for-the-pilot.md)): `deploy-staging.yml` sets `APP_ENV=staging`, and a run without `APP_ENV` writes `prod`, as the API treats it. A `prod` mark is never replaced by a later run. If staging ever gets marked `prod` by mistake (a hand-run migration without `APP_ENV`), the owner fixes it by hand after checking the host: `UPDATE platform.environment SET name = 'staging'`. The local Docker database is never marked;
  - downgrades on a remote database are refused;
  - tests refuse any non-local database; `just seed` and `just sim` refuse one unless the run has both `--allow-remote` and `GB_ALLOW_REMOTE_SEED=<the database host>` (only `scripts/staging-demo.sh` does that, below);
  - `just seed`, `just sim --allow-remote`, `just staging-demo` and `just staging-rollback` refuse production outright (exit 2, ADR-0036 "Guards in code"): `APP_ENV=prod` in their environment (Infisical `prod`), or a database marked `prod` in `platform.environment`. The mark catches a production URL pasted into a staging shell. A shared database with no mark is refused too, since it cannot be shown not to be production; a staging redeploy writes the mark again (after a rollback to a restore point older than the mark, for example). ADR-0036 names the Neon project id, but a connection URL carries only the endpoint, and looking the project up needs the Neon API key, which the seed and the simulator do not have; hence the mark;
  - while staging takes real money, `just seed`, `just sim --allow-remote`, `just staging-demo` and `just staging-rollback` refuse it outright (exit 2, [ADR-0037](../adr/0037-live-razorpay-on-staging-with-a-cut-over.md) §4, M5 §3.10). Each one checks two things: `RAZORPAY_MODE=live` in its environment (Infisical `staging`), and a `test_mode_closed` entry in `billing.journal_entries` (the cut-over). The second catches a forgotten or overridden variable, and a database that cannot be read is refused too. The local Docker database is never checked. The check is `gharbasket.tools.live_guard`, one helper for all four commands;
  - synthetic rows carry `data_source='synthetic'`.
- **Latency:** Neon has no India region; it runs in Singapore, about 60 ms per round-trip from Mumbai. The API also runs in Singapore, so API-to-database calls are short; the user-to-API leg carries the distance. Mitigate by:
  - batching queries and avoiding N+1 ORM patterns;
  - connection pooling (Neon pooled endpoint);
  - caching hot reads (catalog, prices, slots) where it helps.
- **Decision before Phase 6 (pilot):** keep the pilot database on Neon (Singapore) or move it to a paid Postgres in Mumbai (open question Q3).

### Staging demo data (`just staging-demo`)

Staging has the seed (people, societies, hub, catalog; copied from a local database on 27 Oct) but no activity of its own. So the ranker and the pantry refit have nothing to learn from, and the app demos are empty. `scripts/staging-demo.sh` loads activity, all of it marked `data_source='synthetic'`.

**Before you run it.** The simulator drains staging's whole outbox (real users' events too) through the module consumers of your checkout. So:
- run it from the exact commit staging runs, after its deploy has finished. The script compares `git rev-parse HEAD` with `/v1/health`'s `commit` and refuses a mismatch or uncommitted changes (`--skip-commit-check` overrides, not recommended);
- merge nothing and run no migration while it runs. A deploy mid-run would put two versions of the code on one database.

```
infisical run --env=staging -- just staging-demo                                    # 1. host, counts, plan, unlock check; writes nothing
GB_ALLOW_REMOTE_SEED=<host it printed> infisical run --env=staging -- just staging-demo   # 2. loads it
```

Both steps need `NEON_PROJECT_ID` in Infisical `staging`, next to `NEON_API_KEY`. Without it the script lists the projects the key sees. A personal key does not list an organisation's projects, so the lookup fails unless the key is an organisation key.

What step 2 does, in order:
1. **Restore point.** A Neon branch `before-demo-<UTC time>` of the database's branch, made through the Neon API (`scripts/neon_restore_point.py create`). It has no compute, so it costs only the storage of what changes afterwards. The script prints how to roll back. `--no-backup` skips this; don't use it on staging.
   - First it deletes earlier `before-demo-*` points of the same branch that nothing hangs off: no child branch, no compute, not the default. Those are loads that were kept.
   - It refuses (exit 1, before writing anything) when the project would pass Neon's free 10 branches with this point plus a rollback from it.
2. **Seed, adds only.** On a shared database `just seed` only creates what is missing and leaves every existing row as it is: hub, societies, people (with their roles), categories, the price list, festival days and trainings. A role revoked in the console stays revoked. Products and recipes are only ever added, and `--refresh` is refused there, so nothing edited in the console is overwritten.
3. **Simulated weeks.** `just sim --write-db --pause-after` (M3 → M4 → M5, as in the simulator README).
   - Each week's add-ons go on the approved box as add-on lines through M4 (`set_addons`), before the cut-off, so the top-up and the debit cover them: the forecast's uncommitted demand ([ADR-0031](../adr/0031-uncommitted-demand-is-add-on-lines-and-tiffins.md)), from the same derivation as the eval harness (`gharbasket_sim.uncommitted`). `--no-uncommitted` leaves them out. Tiffins are not placed: the demo writes no tiffin menus (kitchens write their own, M2 §3.5).
   - The weeks are the last `--weeks` full weeks before this IST week (default 8). Every simulated delivery is in the past, and the current week stays with staging's own jobs.
   - The households are a share of the seed societies' flats: `--adoption`, default 0.015, gives 13 households with phones +91 98001 00001 to 00013.
   - At the end their subscriptions are paused (until 2099), so staging's weekly job drafts no boxes for them: no ML calls and no box-ready or reminder messages. The next run resumes them for its weeks.
   - The ground truth goes to `data/sim_truth/staging-<UTC time>/` on the owner's machine.
4. **Counts.** Households, cycles, orders, add-on lines, box lines, edit feedback and pantry taps, before and after.

**Safety.**
- **Two confirmations.** `just seed` and `just sim` write to a non-local database only with both `--allow-remote` and `GB_ALLOW_REMOTE_SEED` equal to that database's host, so a URL pointing at the wrong database stops there. The tools print the host, never the URL or a password.
- **Never on production, never while live.** On a shared database the script first runs the guard (§12.3 guardrails, ADR-0036, ADR-0037 §4). It refuses before the dry run, the restore point or anything else when `APP_ENV=prod`, the database is marked `prod` (or not marked), `RAZORPAY_MODE=live` or the cut-over's `test_mode_closed` entry is there. The seed and the simulator check again themselves.
- **No double weeks.** A week the simulator already replayed (a locked, skipped or cancelled cycle of a +91 98001 household) is never simulated again. Such a window is refused, and `--add-weeks` simulates only the weeks after the latest one.
- **No society unlock.** Simulated households count towards their society's unlock (M9 §3.6). If a run would take an `unlocking` society to its threshold, that society would go live for its real households too: `community.society_live` to their owners, and the end of their pre-live fee. Step 1 prints joined + new against the threshold for every `unlocking` society the run adds to, and the script refuses such a run (exit 5). It checks again after the seed. This is a check at one point in time: the simulated households stay in the count after the run, so a later threshold recompute (the weekly stop-cost job) or new real households can still tip the society live.
- **No real account taken over.** On a shared database the simulator refuses a run in which a +91 98001 phone already belongs to a real account. That number may be a stranger's. The refusal comes before anything is committed.
- **Only its own boxes.** The simulator shows the household only its own draft (`send_box_ready_notices(cycle_ids=…)`), never another household's draft that happens to be in the window.
- **No pushes.** Simulated people are synthetic accounts. M11's `send_deliveries` skips push and WhatsApp for synthetic accounts outside dev and test (M11 §6), so their messages stay in their inbox and none reaches a phone. That includes a team phone signed in to a seed account.
- **Who else is touched.** The simulated events themselves are addressed to the simulated owners only: every hub move is the `hub` actor, so no captain or rider earns from them. But the relay also delivers any real event that is pending at the time (see "Before you run it").
- **Money.** The simulated wallet top-ups post to the platform accounts `razorpay_clearing` and `unearned_revenue` like real ones; only their reference (`sim:<household>:<date>`) tells them apart. Staging's reconciliation and M12's money figures include them, so subtract the `sim:` entries, or read staging's money figures as demo figures.
- **No false drift.** Staging's forecast job runs on synthetic orders, but the simulated weeks stop at the last full week. M10's `monitor_drift` does not score a hub, source and day that has no sold order of that source at all, so the days after a load raise no drift alert (no actuals is not a 100 % error, M10 §6).

**Size and cost.** One household-week is about 280 statements, 170 rows and 30 s, measured locally through a proxy that adds Neon's 60 ms round trip. On the direct (non-PgBouncer) URL the seed and the simulator keep their prepared statements (`create_engine(cache_statements=True)`), which makes them about three times faster.
- The defaults (13 households × 8 weeks = 104 household-weeks) are about 18,000 rows and 44 to 68 minutes from India. `--weeks 6` is about 33 to 51 minutes. The script prints its own estimate first.
- Neon's compute stays awake only for the run, inside the free plan's monthly compute hours.

**What it trains.**
- The ranker learns from the box edits.
- The pantry refit learns from the taps: at least 3 tapping households per cohort and product (`MIN_HOUSEHOLDS`). At the default `--adoption 0.015` that gives priors for 2 of the 3 cohorts (small and medium; the large cohort has 1 household). All 3 need about `--adoption 0.025`, which is about 1.7 times the rows and time.
- The **forecast** learns from the add-on lines (its uncommitted demand, ADR-0031; about 6 lines a household-week, mostly fruit, since a shortfall of a product already on the box is a box edit). Its backtest needs about 11 complete weeks: 7 before a series is modelled, then 3 origins with the 2-week horizon. A run meant to train it uses **`--weeks 12`**: 13 households × 12 weeks = 156 household-weeks, about 66 to 102 minutes against Neon (the add-ons add a few statements a household-week). On a local run of 8 households × 3 weeks (2 Nov) the job's data query read 151 add-on lines over 12 products, and `jobs.forecast` answered "buy last week" for them (no backtest yet).
- **Staging's load, 7 Nov 2026:** 12 weeks from 10 Aug at commit 7bb49d67, with add-ons: 156 weekly cycles, 147 orders, 770 add-on lines (restore point `before-demo-20261107T0758Z`). It replaced the 2 Nov load (box orders only, so the forecast had no data) and a 6 Nov load that placed no add-ons (#490). Both were rolled back from their restore points.

**If a run fails** part-way, households are left partly simulated: some committed weeks, some not. A rerun of that window is refused, and `--add-weeks` cannot fill a gap before the latest replayed week. The run also resumed the simulated subscriptions at its start, and did not reach the pause at its end, so staging's weekly job will draft their boxes again. Either restore from the branch and run again, or at least pause them:

```
infisical run --env=staging -- sh -c 'psql "$DATABASE_URL_DIRECT" -c "UPDATE subscriptions.subscriptions SET status = '\''paused'\'', paused_until = '\''2099-12-31'\'' WHERE status <> '\''ended'\'' AND household_id IN (SELECT h.id FROM identity.households h JOIN identity.users u ON u.id = h.owner_user_id WHERE u.phone_e164 LIKE '\''+9198001%'\'')"'
```

**To undo** the load, restore the database's branch from its restore point. The connection string stays the same, and anything written to staging after the point is lost, so check first:

```
GB_ALLOW_REMOTE_SEED=<host> infisical run --env=staging -- just staging-rollback before-demo-<UTC time>
```

It restores from the point's head, keeps the replaced state as `staging-with-demo-<UTC time>`, and waits until Neon has finished.
- **Refused on production.** `APP_ENV=prod`, or a database marked `prod` (or not marked) in `platform.environment`, is refused before Neon is called. Production has Neon's instant restore instead (ADR-0036).
- **Refused while live.** Once staging takes real money (`RAZORPAY_MODE=live`, or the `test_mode_closed` entry), a rollback would erase rows of money that really moved, so it is refused before Neon is called. The `before-demo-*` points stay for history. A restore then follows the "live money" section of `restore-from-backup.md`.
- **Each rollback leaves two branches for good.** Staging is a child branch, so Neon gives it no point-in-time restore or snapshots (root branches only). A restore makes the restore point staging's parent, and the replaced state is the restore point's parent. Neon cannot delete a branch with children, so the chain grows by these two with every rollback.
- **Keeping a load costs nothing.** Its restore point is a leaf, and the next load deletes it.
- **Branch count, 7 Nov 2026:** 8 of 10, from the rollbacks of 2 and 6 Nov. The two archived dev branches can be deleted if nobody uses them.

Delete old `before-demo-*` branches in the console; the free plan allows 10 branches.

## 12.4 Backups and recovery

| What | How | Retention | Restore test |
|---|---|---|---|
| Postgres | Staging is a Neon child branch, so it has **no point-in-time restore**. Two ways back: the `before-demo-*` restore points (`just staging-demo`, rolled back with `just staging-rollback`, §12.3), and a daily `pg_dump` to R2 (`backup-staging.yml`, below) | The 30 newest daily dumps (30 days); restore points until a rollback or the next demo load replaces them | One restore drill before the pilot (Rhythm Thakur / Manish Raje run the checklist in `docs/runbooks/restore-from-backup.md` (written with the second part of the runbooks)) |
| Valkey | Not backed up | — | Nothing to restore: it only holds rate-limit counters and the sign-out deny-list |
| R2 files | Staging holds test files only | — | Strategy decided with the pilot plans before P6 |
| Models, lake | R2 (`gb-mlflow`, `gb-lake`); MLflow runs stay local | Every promoted model version is kept | Point `latest.json` back at the previous version |
| OSRM | Baked into the full ML image (`backend/ml/Dockerfile`, local runs and a paid host); not on staging (ADR-0030) | — | Rebuilt from `infra/osrm/prepare.sh` |
| Config | Dockerfile, Compose files and workflows in git; secrets in Infisical | git history | Redeploy-from-scratch drill once before the pilot |

### Daily staging dump (`backup-staging.yml`)

Neon on the free plan keeps no history of a child branch, so the workflow `.github/workflows/backup-staging.yml` takes one. Its steps are `scripts/neon-backup.sh`, which production's daily `backup-prod.yml` runs too (§12.9):
- **When:** daily at 03:43 IST (cron `13 22 * * *`, UTC; weekly until staging took real money, ADR-0037) and by hand (`workflow_dispatch`). That is a minute the daily `purge_gps_pings` job already wakes Neon, so it adds a few minutes to an existing wake and keeps the compute-hours budget of `infra/jobs/schedule.yaml`.
- **What:** `pg_dump --format=custom --no-owner --no-acl` of the whole database through `DATABASE_URL_DIRECT` (the direct URL, as for migrations). The client is the official `postgres:18` image, so its major version matches Neon's Postgres 18; move the tag when Neon moves. The workflow checks that `pg_restore --list` reads the dump and finds `identity.users` before it uploads anything.
- **Where:** the R2 bucket `gb-staging-backups`, key `staging/YYYY-MM-DD.dump` (the IST date), uploaded with the S3 API. It keeps the newest 30 and deletes older keys of that form. Nothing else in the bucket is touched.
- **Secrets** (GitHub Actions, and Infisical `staging` for the restore): `BACKUP_S3_ENDPOINT_URL`, `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY`, plus the existing `DATABASE_URL_DIRECT`. They are separate from the training jobs' `S3_*` secrets so that the token covers this bucket alone. Until they exist, the workflow skips with a notice. When it fails, it pings the healthchecks `ops` alert (`HC_OPS_URL`, ADR-0033).
- **Privacy.** The dump holds the personal data of every staging user (handbook 13 §13.1). So the bucket must be **private**: no public access, no custom domain, no `r2.dev` URL. The token is Object Read & Write on that bucket only, and the access is limited to Prathamesh Relekar, with Rhythm Thakur and Manish Raje for the restore drill. Encryption at rest is R2's (handbook 13 §13.5). A downloaded dump is deleted after use.
- **Limits.** One dump a day means up to a day of data can be lost; the ledger of real payments can also be rebuilt from Razorpay's dashboard (`reconcile_payments`). The pilot database's backups are decided with Q3.

**One-time setup (owner: Prathamesh Relekar):**
1. Cloudflare → R2 → create the bucket `gb-staging-backups`. Leave public access off.
2. R2 → Manage API tokens → a token with Object Read & Write on `gb-staging-backups` only. Keep the three values (endpoint, access key, secret) in Infisical `staging` as `BACKUP_S3_ENDPOINT_URL`, `BACKUP_S3_ACCESS_KEY` and `BACKUP_S3_SECRET_KEY`.
3. Copy them to the GitHub Actions secrets of the same names without printing them: `infisical run --env=staging -- sh -c 'printf %s "$BACKUP_S3_ACCESS_KEY" | gh secret set BACKUP_S3_ACCESS_KEY'`, and the same for the other two.
4. Run the workflow once by hand (Actions → Backup staging → Run workflow). Check the key in the bucket and the byte count in the log.
5. Do the restore drill below once, so the first real need is not the first try. Done on 14 November 2026 with the manual dump of 11 November, into a local container: it restored without errors and its counts matched staging (the runbook's "Drill log").

**Restoring a dump** (details and checks in `docs/runbooks/restore-from-backup.md` (written with the second part of the runbooks)): download the file, make a new empty database in a **new Neon branch** (never the live staging branch), and run `pg_restore --no-owner --no-acl --dbname "$RESTORE_URL" <file>` with a `pg_restore` of version 18 or newer (the `postgres:18` image has one). Check it, and only then decide whether it replaces anything. A restore goes into the live staging branch only through the rollback procedure of §12.3, which keeps the replaced state as a branch.

## 12.5 Observability

| Signal | Tool | What we watch |
|---|---|---|
| Errors and logs | structlog JSON logs (Render log view) | Errors. Every line inside a span carries `trace_id` and `span_id`. Sentry is not used |
| Traces | OpenTelemetry (API and ML service) → Grafana Cloud free tier over OTLP/HTTP (M0 §6.2), on when `OTEL_EXPORTER_OTLP_ENDPOINT` is set on Render | Slow and failing requests (`<METHOD> <route template>`), database calls, outgoing calls (ML, Razorpay, FCM, Firebase, WhatsApp, R2) and job and consumer runs; one trace across the API and the ML service. Traces only: no OpenTelemetry metrics or logs |
| Jobs | healthchecks.io (below); GitHub Actions run history; the VM scheduler's journal (`just jobs-vm status <ip> <key>`); `just job-runs` (the runs endpoint, M0 §3) | Scheduled job calls and training runs that failed or ran late |
| Uptime | UptimeRobot | `/v1/health` every 5 minutes (also keeps the free API awake); `/v1/ready` (operator token) checks the database and Valkey and reports `payments_mode` (`test` or `live`, M5 §3.10). The ML service is not pinged (ADR-0030: a keep-alive would starve the API of the shared 750 free hours); the daily `Smoke ML` run (06:40 IST) checks `/health` and every endpoint |
| Product | PostHog | Funnels (onboarding, approve week), feature flags, A/B experiments. No names or phone numbers in events |
| AI health | Console "AI health" page | Forecast WAPE vs actual, plan acceptance, waste %, model versions |

**Alerts, as built ([ADR-0033](../adr/0033-ops-alerts-healthchecks-and-uptimerobot.md)).** They go to a team Telegram group and email through healthchecks.io (free plan), because the thing that raises the alarm must live outside the API. UptimeRobot sends email. Each alert names its runbook (`docs/runbooks/README.md`):

| Alert | Raised by | Fires when | Runbook |
|---|---|---|---|
| healthchecks `cutoff` | The VM scheduler pings `HC_CUTOFF_URL` after `cutoff_lock` answers ok | No ok ping by 21:10 IST (cron `0 21 * * *` Asia/Kolkata, 10 minutes of grace): the cut-off was missed or late | [`cutoff-failed.md`](../runbooks/cutoff-failed.md) |
| healthchecks `scheduler` | The VM scheduler pings `HC_PING_URL` every full hour | No ping for 1 hour and 15 minutes: the VM or its service is dead | [`jobs-scheduler-down.md`](../runbooks/jobs-scheduler-down.md) |
| healthchecks `ops` | `/fail` on `HC_OPS_URL`, with the error as the body: a VM job that fails or gives up after four tries; a failed `jobs-staging.yml` or `training-jobs.yml` run (and `backup-staging.yml`). A clean `ops_check` pings ok | At once on `/fail`; or no ok in 12 hours plus 1 hour of grace | The one the body names |
| `ops_check` probes (06:30, 12:30, 21:15 and 23:45 IST, inside windows that already wake Neon) | Each module registers probes; the job fails with one line per problem | Any probe in the table below finds a problem | The probe's runbook, README "Reading an `ops` alert" |
| UptimeRobot | `GET /v1/health` every 5 minutes | The API does not answer | [`deploy-rollback.md`](../runbooks/deploy-rollback.md) |
| Admin message "Payment check: N to look at" | Reconciliation (M5), routed by M11 | A run opened items | [`razorpay-down.md`](../runbooks/razorpay-down.md) |
| Hub manager and admin message "Routes for <hub> need a look" | Route planning (M7), routed by M11 | A plan has problems and was not published | [`route-solve-failed.md`](../runbooks/route-solve-failed.md) |
| healthchecks `ops`, from `neon-usage.yml` (daily 06:50 IST) | `scripts/neon_usage_check.py` reads the project's CU-hours from Neon's console API (it never wakes the database) | The hours used since the monthly reset reach 80 % of the free 100 (`NEON_CU_HOURS_LIMIT`, `NEON_CU_HOURS_WARN_PCT`), or, from the fourth day of the period, the pace so far would cross 100 before the reset | README "Reading an `ops` alert": find the job running outside its window (`infra/jobs/schedule.yaml`), stop demo loads, or plan the paid database (Q3) |
| `smoke-ml.yml` red; AI health page `down` | GitHub Actions (daily 06:40 IST); the console | The ML service is asleep, failing or gone | [`ml-service-down.md`](../runbooks/ml-service-down.md) |

**Probes registered, as built (`@platform.ops.probe`, M0 §6.1).** Each returns one line per problem, naming what is wrong; a probe reads only its own module's schema. A probe that raises counts as a problem and the others still run. A problem goes away when its cause does (the next clean `ops_check` brings the `ops` check back up).

| Probe | Module | Detects | Runbook |
|---|---|---|---|
| `platform.failed_jobs` | M0 | A `failed` job run in the last 24 hours with no later `ok` run of the same job (`ops_check` itself is left out) | [`cutoff-failed.md`](../runbooks/cutoff-failed.md) for the cut-off; the job's own runbook; else README "Any other failed job" |
| `platform.jobs_with_failed_hubs` | M0 | A per-hub job (`assign_kitchens`, `assignment_acceptance_timeout`, `refund_unassigned_tiffins`, `surplus_cascade`, `generate_weekly_plans`) that ended `ok` but listed `failed_hubs` in its summary, with no later clean run; names the hub ids | README "Any other failed job": the failed hub's error is in the API log (Render); once fixed, run the job again for the same `scheduled_for` (each hub's work is idempotent) |
| `platform.jobs_with_failed_households` | M0 | A job (today `generate_weekly_plans`) that ended `ok` but listed `failed_households` in its summary, with no later run clean of that key; names up to 10 household ids | README "Any other failed job": the household's error is in the API log (Render); once fixed, run the job again for the same `scheduled_for` |
| `platform.outbox_stuck` | M0 | An outbox event unsent for 30 minutes after 3 or more attempts, counted by event type | README "Any other failed job" (step 4: a consumer keeps failing; the error is in `platform.outbox.last_error`) |
| `platform.database_size` | M0 | `pg_database_size` above 80 % of `OPS_DB_LIMIT_MB` (default 512, Neon's free tier) | README "Reading an `ops` alert": delete old demo branches and data, or plan the paid database (Q3) |
| `billing.webhook_backlog` | M5 | A payment webhook unprocessed for more than 15 minutes (normally impossible: the endpoint stores and processes in one transaction) | [`razorpay-down.md`](../runbooks/razorpay-down.md) |
| `billing.reconciliation_open` | M5 | A reconciliation item open for more than 24 hours, counted by kind | [`razorpay-down.md`](../runbooks/razorpay-down.md) "Reconciliation items" |
| `billing.refunds_stuck` | M5 | Refund parts still pending after 3 tries, with the total in rupees | [`razorpay-down.md`](../runbooks/razorpay-down.md) "Stuck refunds" |
| `billing.live_mode_mixed` | M5 | The API runs `live`, test money is still open and no `test_mode_closed` entry exists 24 hours after the API started live or after the first live payment (whichever was first); or a `topup` entry after that entry credited a `test` payment (M5 §3.10) | [`live-cutover.md`](../runbooks/live-cutover.md) |
| `logistics.plans_failed` | M7 | A `failed` route plan for the delivery day being prepared (tomorrow from the 23:15 solve, today until the routes close at 16:00) that no published plan replaced | [`route-solve-failed.md`](../runbooks/route-solve-failed.md) |
| `logistics.plans_unreviewed` | M7 | A plan left `solved` for a manager's review (it had problems) at 06:30 on its day | [`route-solve-failed.md`](../runbooks/route-solve-failed.md) |
| `orders.revenue_unrecognised` | M4 (reads `orders.*`; money through `billing.api`) | An order delivered more than an hour ago, within 7 days, that still holds money in `unearned_revenue` (M5 recognises it on `orders.delivered`) | Run `recognise_delivered_revenue` by hand (`just job recognise_delivered_revenue`, M5 §3.9; idempotent), then README "Run a job by hand" |
| `partners.kyc_key_missing` | M8 | A stored KYC row whose `key_version` or `hash_version` has no configured key or pepper (its number cannot be read, or matched as a duplicate), or a configured key or pepper that fails on a sample row of its version (does not decrypt, does not reproduce the hash); names the versions and row counts, never a number | [`rotate-secrets.md`](../runbooks/rotate-secrets.md) "KYC_ENCRYPTION_KEY and KYC_HASH_PEPPER" |

**Not built yet:** the error-rate alert. The traces it needs are built (M0 §6.2); the owner makes the rule in Grafana Cloud (the share of request spans with a 5xx status over 15 minutes, to the same Telegram group and email), and it is written down here when it exists.

## 12.6 Service-level objectives (pilot)

| SLO | Target |
|---|---|
| API latency p95 | < 300 ms (reads), < 800 ms (writes) |
| Cut-off lock job | < 60 s for ~2,000 orders |
| Route solve | < 30 s per slot |
| Weekly plan batch | < 30 min for 5,000 households on 4 cores |
| Uptime | 99% during the pilot |
| Cut-off on time | 100% of delivery days |

## 12.7 Runbooks

Start at [`docs/runbooks/README.md`](../runbooks/README.md): which runbook goes with which alert, how to read an `ops` alert, and how to run a job by hand. All are written: `ml-service-down.md` (2 Nov 2026) and the other eight (11 Nov 2026). Rhythm Thakur and Manish Raje walk through `cutoff-failed.md` and `restore-from-backup.md` on staging as the pre-pilot drill (§12.4), and file fixes as PRs:

| Runbook | Covers |
|---|---|
| [`cutoff-failed.md`](../runbooks/cutoff-failed.md) (written) | Re-run `cutoff_lock` through the staging jobs workflow with that evening's 21:00 as `scheduled_for` (advisory lock, debits keyed per order), check the Cut-off page, repair procurement, kitchen offers and routes that ran before it, tell the hub |
| [`razorpay-down.md`](../runbooks/razorpay-down.md) (written) | Boxes go on from the wallet; top-ups answer 503 until Razorpay is back; run `reconcile_payments` and `send_refunds` after it; what each reconciliation item needs; stuck refunds |
| [`ml-service-down.md`](../runbooks/ml-service-down.md) (written) | Confirm the rule-based fallback is active (`ml_fallback` log lines; `circuit_open` means the API's breaker is skipping the service for 60 s, handbook 08 §8.2); restart the service; point `latest.json` back at the previous version if a promotion caused it. `smoke-ml.yml` runs daily at 06:40 IST and names the endpoint that broke |
| [`route-solve-failed.md`](../runbooks/route-solve-failed.md) (written) | A `failed` plan is a data problem (no vehicle, no society location); a `solved` one has problems to review; fix, solve again from the console, publish (accepting problems is audited) |
| [`jobs-scheduler-down.md`](../runbooks/jobs-scheduler-down.md) (written) | The Oracle VM's `gharbasket-jobs` service: status, restart, secrets, a stopped or lost VM; run the missed evening jobs by hand (missed minutes are not replayed) |
| [`restore-from-backup.md`](../runbooks/restore-from-backup.md) (written) | The honest version: staging is a Neon child branch with no point-in-time restore. Roll back to a `before-demo-*` restore point with `just staging-rollback`, or restore the weekly dump from R2 into a new database (never into the live branch); what to redo afterwards (sessions, erasures, the day's jobs, reconciliation); verification queries |
| [`rotate-secrets.md`](../runbooks/rotate-secrets.md) (written) | Every secret, where it lives and how to rotate it. The JWT key rotates without sign-outs (`JWT_RETIRED_KEYS`); `JOBS_TOKEN` and `ML_SERVICE_TOKEN` have several homes; `KYC_ENCRYPTION_KEY` and `KYC_HASH_PEPPER` are never rotated until re-encryption exists; `REFRESH_TOKEN_PEPPER` only on a leak (everyone signs in again) |
| [`deploy-rollback.md`](../runbooks/deploy-rollback.md) (written) | Roll back to the previous Render deploy (code only); downgrades are refused on Neon, so schema mistakes are fixed forward with a new migration; never re-run the deploy workflow on an older ref; smoke test with `just cloud <url>` |
| [`live-cutover.md`](../runbooks/live-cutover.md) (written) | **Going live on staging:** the whole go-live checklist and the risks accepted for the team test (19 Nov 2026), then switching staging to live money once (M5 §3.10, ADR-0037): flush test refunds in test mode, set the live keys and `RAZORPAY_MODE=live` together, run `billing_cutover_prepare` until no blockers, run `billing_cutover_live`, then the ₹100 top-up and refund test |
| [`dpdp-breach.md`](../runbooks/dpdp-breach.md) (written) | The breach process of handbook 13 §13.6: contain, assess, notify the Data Protection Board and the affected people as the current DPDP Rules require; it states no deadline |

## 12.8 Ownership

| Area | Owner |
|---|---|
| Infra (Render, Neon, R2, Vercel projects, Infisical, Compose, the ML service, OSRM, MLflow, the Oracle VM), API, deploy, job and training workflows | Prathamesh Relekar |
| Mobile release builds (APK, AAB) | Yash Salunkhe |
| Backup restore tests, runbook drills, uptime checks, load tests | Rhythm Thakur, Manish Raje |

## 12.9 Production for the pilot (ADR-0036)

**State:** not built, and not planned: staging is the production environment ([ADR-0039](../adr/0039-staging-is-production.md), 22 Nov 2026). This section stays as the record of ADR-0036's design. not set up. The repository side is built and inert until its secrets exist: `deploy-prod.yml`, `backup-prod.yml`, `jobs-prod.yml`, the `prod` jobs of `neon-usage.yml` and `smoke-ml.yml`, and the `prod` target of the VM scheduler (`scripts/jobs-on-vm.sh`). Everything that needs an account is an owner step below. [ADR-0037](../adr/0037-live-razorpay-on-staging-with-a-cut-over.md) runs the real-money test on staging first; this section is for the launch after it, if the owner chooses a separate production then (ADR-0037 §6).

Production is a second copy of staging's deployment that shares nothing holding data or secrets: its own Infisical `prod` values (all generated fresh), Neon project, API, Valkey, ML service, R2 buckets, Firebase project, Razorpay live keys and alerts. **The hosts of the API, the ML service and the frontends are decided at pilot time** (owner; with Yash Salunkhe for the frontends). Render's free hours are used by staging, and Vercel Hobby is non-commercial. So nothing here assumes a plan. Values marked *TODO (owner)* are set once the hosts are chosen.

### Production's settings

The API and the ML service take the same variables as `gharbasket-api` and `gharbasket-ml` in `render.yaml`, except:

| Variable | Production |
|---|---|
| `APP_ENV` | `prod` on both: no `/v1/docs` or `/v1/openapi.json` (the smoke test expects a 404), dev login off |
| `JWT_SIGNING_KEY`, `REFRESH_TOKEN_PEPPER`, `KYC_ENCRYPTION_KEY`, `KYC_HASH_PEPPER` | New values, `openssl rand -base64 48` each, in Infisical `prod`. Never copied from staging |
| `JOBS_TOKEN`, `ML_SERVICE_TOKEN`, `ORIGIN_SECRET` | New values, `openssl rand -hex 32` each |
| `DATABASE_URL` | The production Neon project's pooled URL. The direct one is `PROD_DATABASE_URL_DIRECT` for the workflows |
| `VALKEY_URL` | Production's own instance |
| `FIREBASE_PROJECT_ID`, `FCM_SERVICE_ACCOUNT` | The production Firebase project |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Live keys and the live webhook's secret, with `RAZORPAY_MODE=live` (M5 §3.10; the API refuses a key of the other mode at start) |
| `S3_*`, `S3_BUCKET_PRIVATE` | Production's private bucket (*TODO (owner)*: name, e.g. `gb-prod-private`) and its own R2 token |
| `ML_SERVICE_URL` | Production's ML service. On that service: `S3_BUCKET_MLFLOW` = production's model bucket (*TODO (owner)*: name, e.g. `gb-prod-mlflow`) with a read-only token on it alone. Only models whose eval report allows it are copied there (ADR-0036) |
| `WEB_ORIGINS` | `https://gharbasket.co.in,https://app.gharbasket.co.in` |
| `PUBLIC_WEB_URL`, `CONSOLE_URL`, `APP_WEB_URL` | `https://gharbasket.co.in` for the first two, `https://app.gharbasket.co.in` for the last |
| `CLIENT_IP_SOURCE`, `PROXY_CLIENT_IP_HEADER` | Staging's values on Render. *TODO (owner)* on another host: work out which header that host's proxy sets, then run handbook 13 §13.3's checks |
| `OTEL_SERVICE_NAME`, `OTEL_TRACES_SAMPLER_ARG` | `gharbasket-api-prod` and `gharbasket-ml-prod`; the sample rate from the measured volume |
| `PANTRY_TWIN_ENABLED`, `GREEN_SLOTS_ENABLED` | The pantry twin stays off until the app says what "Wasted" means (`render.yaml`). Green slots: *TODO (owner)* |
| `PAYOUTS_PROVIDER` | Unset (`simulated`) until M5 builds Razorpay Route |
| Deploys | Auto-deploy **off** on both services: production only changes through `deploy-prod.yml`. The image must pass the commit in `GIT_COMMIT` (Render does this through `RENDER_GIT_COMMIT`), or the deploy waits for nothing |

### GitHub environments and secrets

Production's secrets are never repository secrets, and they carry `PROD_` names. If a production secret were missing, a staging secret of the same name would be used in its place.

| Environment | Protection | Secrets (and variables) | Used by |
|---|---|---|---|
| `production` | Required reviewer: Prathamesh Relekar. Deployment branches: `main` only. Leave "prevent self-review" off while he is the only reviewer | `PROD_DATABASE_URL_DIRECT`, `PROD_DEPLOY_HOOK_URL`, `PROD_JOBS_TOKEN`, optional `PROD_ML_DEPLOY_HOOK_URL`; variable `PROD_API_URL` | `deploy-prod.yml` |
| `production-ops` | No reviewers (the schedules run unattended). Deployment branches: `main` only | `PROD_DATABASE_URL_DIRECT`, `PROD_BACKUP_S3_ENDPOINT_URL`, `PROD_BACKUP_S3_ACCESS_KEY`, `PROD_BACKUP_S3_SECRET_KEY`, `PROD_NEON_API_KEY`, optional `PROD_NEON_PROJECT_ID`, `PROD_HC_OPS_URL`; `PROD_JOBS_TOKEN` and variable `PROD_API_URL` (set after the first deploy, checklist step 12); `PROD_ML_URL`, `PROD_ML_SERVICE_TOKEN`; optional variable `PROD_NEON_CU_HOURS_LIMIT` (default 100) | `backup-prod.yml`, `jobs-prod.yml`, `neon-usage.yml` and `smoke-ml.yml` (`prod` jobs) |

Copy each value without printing it, for example `infisical run --env=prod -- sh -c 'printf %s "$DATABASE_URL_DIRECT" | gh secret set PROD_DATABASE_URL_DIRECT --env production'`. Variables are not secret: `gh variable set PROD_API_URL --env production --body https://api.gharbasket.co.in`.

### Deploying to production (`deploy-prod.yml`)

1. Pick a commit staging already runs (`curl <staging>/v1/health` shows it).
2. Actions → **Deploy production** → Run workflow, from `main`, with the full commit id. Tick `ml` when `backend/ml` changed since the last production deploy.
3. The `verify` job checks the commit before anyone approves. It refuses a commit that is not on `main` or has no successful `Deploy staging` run.
4. The owner approves the `production` deployment. Then the job:
   - refuses production secrets equal to staging's database host or deploy hook;
   - refuses a commit older than the one production runs (roll back on the host instead, runbook `deploy-rollback.md`);
   - runs `alembic upgrade head` with `GB_ALLOW_REMOTE_MIGRATIONS=1`;
   - calls the deploy hook with `&ref=<commit>` (Render's form; *TODO (owner)*: change that one step for another host);
   - waits up to 20 minutes for `/v1/health` to report the commit;
   - runs `scripts/smoke-staging.sh` against production.

### Production's scheduled jobs

Production runs every job of `infra/jobs/schedule.yaml`, with the same entries and crons as staging, from the same two places (ADR-0032, ADR-0036):
- **`vm` entries:** a second instance of the VM scheduler on the same Oracle VM, the systemd service `gharbasket-jobs-prod` (`scripts/jobs_scheduler.py --target prod`). It has its own env file `~/.config/gharbasket/jobs-prod.env` (`API_URL`, `JOBS_TOKEN`, `HC_PING_URL`, `HC_CUTOFF_URL`, `HC_OPS_URL`, all production's), its own state file and its own pull minute. It shares only the checkout and the schedule with staging's `gharbasket-jobs`.
- **`actions` entries:** `jobs-prod.yml`, the twin of `jobs-staging.yml`, in the `production-ops` environment. Before it calls anything it checks that `PROD_API_URL` answers `/v1/health` as `prod`. `test_job_schedule.py` keeps the `on.schedule` lines of both workflows equal to the file.

Staging's commands are unchanged; production's take `prod` after the command:

| What | Staging (default) | Production |
|---|---|---|
| Install the service | `just jobs-vm setup <ip> <key>` | `just jobs-vm setup prod <ip> <key>`: installs and enables it, but systemd skips it until its env file exists |
| Write the secrets and start | `infisical run --env=staging -- just jobs-vm env <ip> <key>` | `infisical run --env=prod -- just jobs-vm env prod <ip> <key>`: needs `PROD_API_URL` and `JOBS_TOKEN` in Infisical `prod`; it refuses when `APP_ENV` is not `prod`, the URL looks like staging's or is not https |
| Its last calls | `just jobs-vm status <ip> <key>` | `just jobs-vm status prod <ip> <key>` |
| Stop it | `sudo systemctl disable --now gharbasket-jobs` on the VM | `sudo systemctl disable --now gharbasket-jobs-prod` |

In Infisical `prod` the healthchecks variables keep their staging names and hold production's checks: `HC_PING_URL` is `prod-scheduler`, `HC_CUTOFF_URL` is `prod-cutoff` and `HC_OPS_URL` is `prod-ops` (the same URL as `PROD_HC_OPS_URL` in GitHub). A new production `JOBS_TOKEN` goes to three places: Infisical `prod`, `PROD_JOBS_TOKEN` in both GitHub environments, and the VM (`env prod` again).

The schedule is staging's, written around Neon's free compute hours (the windows in `infra/jobs/schedule.yaml`, and `reconcile_payments` every 2 to 3 hours instead of M5's hourly). Production follows it until the pilot's plan is chosen; a production-only schedule would be a change to the schedule's format and its tests.

### Bringing production up (checklist)

Steps marked **[owner]** need an account and only Prathamesh Relekar does them. Do them in this order.
1. **[owner]** Choose the hosts and plans for the API, Valkey, the ML service and the frontends (frontends with Yash Salunkhe), and settle Q3 (Neon Singapore or a paid Mumbai Postgres). Read the prices on the providers' own pages.
2. Merge the repository prerequisites (listed under "Not built yet" below).
3. **[owner]** Infisical: create the `prod` environment. Generate every secret fresh, as in the table above.
4. **[owner]** Neon: a **new project**, not a branch of staging's. Put the pooled URL in Infisical `prod` as `DATABASE_URL` and the direct URL as `DATABASE_URL_DIRECT`. Note the project id as `NEON_PROJECT_ID`.
5. **[owner]** R2: create the private buckets (uploads and KYC, models, `gb-prod-backups`) with public access off. Make three tokens, each on its own bucket: the API's (read and write), the ML service's (read only) and the backup's (read and write).
6. **[owner]** Firebase: a new project on the plan that sends real SMS, with phone sign-in on and **no test phone numbers**. Add `app.gharbasket.co.in` and `gharbasket.co.in` as authorised domains. Create the FCM service account.
7. **[owner]** Razorpay: put the live keys in Infisical `prod`. Add a live webhook to `https://api.gharbasket.co.in/v1/payments/webhook/razorpay` and store its secret.
8. **[owner]** Hosts: create the API service `gharbasket-api-prod` (`backend/api/Dockerfile`, health check `/v1/health`), its Valkey, and the ML service `gharbasket-ml-prod`. Turn auto-deploy off on both and enter the settings table. Copy the deploy hooks.
9. **[owner]** GitHub → Settings → Environments: create `production` and `production-ops` with the protection, secrets and variables above. Leave `PROD_JOBS_TOKEN` and `PROD_API_URL` out of `production-ops` until step 12, or `jobs-prod.yml` fails (and alerts) on an API that is not there yet.
10. **[owner]** Alerts: the healthchecks.io checks `prod-cutoff` (cron `0 21 * * *`, Asia/Kolkata, 10 minutes of grace), `prod-scheduler` (period 1 hour, grace 15 minutes) and `prod-ops`, set up as staging's three (§12.5). Put their ping URLs in Infisical `prod` as `HC_CUTOFF_URL`, `HC_PING_URL` and `HC_OPS_URL`, and `prod-ops`'s also in `production-ops` as `PROD_HC_OPS_URL`. Then an UptimeRobot monitor on production's `/v1/health` and the Grafana 5xx rule for `gharbasket-api-prod`.
11. The first deploy, as above, using a temporary `PROD_API_URL` (the host's own address) until the domain move. Put the same address in Infisical `prod` as `PROD_API_URL`.
12. **[owner]** Scheduled jobs (above), once the first deploy is up:
    - `just jobs-vm setup prod <ip> <key>`, then `infisical run --env=prod -- just jobs-vm env prod <ip> <key>`. Check `just jobs-vm status prod <ip> <key>` shows `started prod` and calls at the next window, and that `prod-scheduler` gets its first ping at the next full hour;
    - in `production-ops`, the secret `PROD_JOBS_TOKEN` and the variable `PROD_API_URL`. Run **Scheduled jobs (production)** once by hand with `ops_check` (it clears `prod-ops`).
13. Run **Backup production** once by hand. Then Rhythm Thakur and Manish Raje do a restore drill into a separate database before the first real order.
14. The reviewed load of the real hub, societies, catalog and price list, festival calendar and staff grants. No synthetic people, orders or weeks.
15. **Frontends** (Yash Salunkhe with the owner): the production PWA and console projects. The PWA gets production's `ORIGIN_SECRET` and `VITE_FIREBASE_*`, with `VITE_FIREBASE_TEST_MODE` unset. The console gets `GB_API_MOCK=false` and **no `GB_DEV_LOGIN`**.
16. Before the first customer, check:
    - `/v1/docs` answers 404;
    - `/v1/ready` (operator token) is ok;
    - Firebase `prod` has no test numbers;
    - `GB_DEV_LOGIN` is absent on the production console;
    - `PAYOUTS_PROVIDER` is unset.

### The domain move (one sitting, just before the pilot)

Production takes `api.`, `app.` and the bare `gharbasket.co.in`. Staging moves to `staging-api.`, `staging-app.` and `staging.gharbasket.co.in` (ADR-0036). Staging keeps working throughout, because its platform addresses (`*.onrender.com`, `*.vercel.app`) never change.
1. **[owner]** Add the `staging-*` names as extra custom domains on staging's Render service and Vercel projects. Add their Cloudflare records (DNS only) and wait for the certificates. The old and new names now both work.
2. **[owner]** Move every staging caller to the new names:
   - Infisical `staging` and GitHub: `STAGING_API_URL` and `API_BASE_URL` (the Capacitor staging build);
   - the VM: `just jobs-vm env` and `scripts/mandi-on-vm.sh env` again;
   - UptimeRobot;
   - the Razorpay webhooks on staging, test and (under ADR-0037) live;
   - Firebase authorised domains of staging's project;
   - on Render: `WEB_ORIGINS`, `PUBLIC_WEB_URL`, `APP_WEB_URL`, `CONSOLE_URL`;
   - on Vercel: `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `GB_API_URL`, `VITE_PUBLIC_WEB_URL`. Redeploy without the build cache.
3. The staging PWA's `/v1/*` route is fixed to `https://api.gharbasket.co.in` in `frontend/mobile/middleware.js` (`API_ORIGIN`). Before step 4, a frontend PR must make the staging project send it to `staging-api`, or staging's PWA would talk to production.
4. **[owner]** Remove the main names from staging's services. Add them to production's hosts, and change their Cloudflare records to production's targets. Set `PROD_API_URL` to `https://api.gharbasket.co.in` in both GitHub environments and in Infisical `prod`, then run `infisical run --env=prod -- just jobs-vm env prod <ip> <key>` again so the VM uses it.
5. Smoke test both, then run handbook 13 §13.3's address checks on both:
   - `infisical run --env=staging -- just cloud https://staging-api.gharbasket.co.in`;
   - `infisical run --env=prod -- just cloud https://api.gharbasket.co.in`.
6. Update "Pointing the domain" (§12.2) to the new table.

### Not built yet

Each is its own PR, before the checklist above can finish. (Built since ADR-0036: the code guards, which refuse production by the database's `platform.environment` mark rather than by Neon project id, #567 and #574; and the Razorpay mode, #570 and #571.)
- **Production rows in a Render blueprint**, if Render is chosen. They go in a separate file: rows in `render.yaml` could be created by staging's Blueprint sync on the next push.
- **Production sections in the runbooks** `restore-from-backup.md` (Neon instant restore, then the daily dump), `deploy-rollback.md` and `rotate-secrets.md`.
- **The reviewed load tool** for the real hub, societies and catalog.

## 12.10 Android build

The Android app is the Capacitor project in `frontend/mobile/android/` (ADR-0012, ADR-0034). The release owner is Yash. Every command below runs in `frontend/mobile/` with JDK 21 as `JAVA_HOME`, `android/local.properties` pointing at the Android SDK (`sdk.dir=…`, gitignored), and `VITE_API_BASE_URL` set (staging: `https://api.gharbasket.co.in`, ADR-0035).

| Build | Command | Output (under `android/app/build/outputs/`) |
|---|---|---|
| Debug APK | `pnpm android:apk` | `apk/debug/app-debug.apk` |
| Release APK | `pnpm android:release-apk` | `apk/release/app-release.apk` |
| Release AAB (Play Store) | `pnpm android:bundle` | `bundle/release/app-release.aab` |

Each command runs the native web build and `cap sync` first. A release build refuses to run without signing details; it never falls back to the debug key.

**Keystore and passwords.** The release keystore (`gharbasket-release.jks`) and its passwords live in Infisical (Yash owns these entries) and nowhere else. They are never committed, pasted into chat, or sent to CI. Losing the keystore means no further updates to the published app, so keep a second copy offline (for example a USB stick held by Yash). Make it once:

```
keytool -genkeypair -v -keystore gharbasket-release.jks -alias gharbasket -keyalg RSA -keysize 2048 -validity 10000
```

Gradle then reads the signing details from one of two places:

1. `frontend/mobile/android/keystore.properties` (gitignored) with `storeFile`, `storePassword`, `keyAlias`, `keyPassword`. `storeFile` is a path, relative to `android/` or absolute.
2. Otherwise the environment variables `GB_KEYSTORE_PATH`, `GB_KEYSTORE_PASSWORD`, `GB_KEY_ALIAS` and `GB_KEY_PASSWORD`.

Check a release APK with `apksigner verify --print-certs app-release.apk` (from the Android SDK `build-tools`).

**Firebase and the release key.** Phone sign-in and push use Firebase, which recognises the app by its package name and signing certificate. Take the release keystore's SHA-1 and SHA-256 (`keytool -list -v -keystore gharbasket-release.jks`) and add both to the Android app in the Firebase console (Project settings, Your apps). Then download a fresh `google-services.json` and put it in `android/app/` (and in Infisical). Debug builds use the debug certificate's fingerprints, which must be registered the same way. If Play App Signing is on, also add the SHA-1 and SHA-256 that Play Console shows under App signing.

**Versioning.** `versionName` is the `version` in `frontend/mobile/package.json`. `versionCode` is `major * 10000 + minor * 100 + patch` (0.1.0 is 100, 1.2.3 is 10203), so bump `version` for every release you upload. CI or a hand build can force a different code with the environment variable `GB_VERSION_CODE`. Minification (R8) is off because Capacitor finds its plugins by reflection; turning it on needs tested keep rules.

**Icons and splash.** They are generated from `frontend/mobile/public/icon.svg` by `pnpm android:assets` (script `scripts/android-assets.js`, sources in `frontend/mobile/assets/`). Run it after the logo changes and commit the result.

**CI.** `.github/workflows/android.yml` builds a debug APK on every pull request that touches `frontend/mobile/`, `frontend/packages/` or the lockfile, and uploads it as the artifact `gharbasket-debug-apk` (kept 7 days; download it from the workflow run page). CI never signs a release. The optional repository secret `GOOGLE_SERVICES_JSON_B64` holds the base64 of `google-services.json` (`base64 -i google-services.json`); the workflow writes it into `android/app/` when it is set. Without it the APK builds, but Firebase sign-in and push do not work in it. Prathamesh owns the repository secrets.

### Play Console: rider location

The rider app shares the van's position while a route is in progress, also with the screen off or another app (Google Maps) in front (M7 §3.3). Google Play treats this as location in the background, so the app has to show a prominent disclosure before Android's location prompt, and Play Console needs the declarations below. The release owner pastes the answers into Play Console (App content) before the first upload that contains the rider location, and again if the feature changes.

**What the app does (so the answers stay true).**

- **Permissions** (`android/app/src/main/AndroidManifest.xml`, restated from the background-geolocation plugin): `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, and `POST_NOTIFICATIONS` (from the plugins) for the notification.
- **Foreground service:** `BackgroundGeolocationService`, `android:foregroundServiceType="location"`, not exported. It starts when the rider starts a route (with the app on screen) and stops when the route is finished; while it runs, the notification "Delivering for GharBasket · Sharing your location while the route is in progress" shows (`rider.location.notification*`, in the rider's language).
- **No `ACCESS_BACKGROUND_LOCATION`** ("Allow all the time"). The manifest removes it with `tools:node="remove"`, so no plugin can add it. A location foreground service started while the app is visible keeps the "While using the app" permission working in the background. Without that permission, Play Console does not ask for the location-permissions declaration (form 2 below). Check after every plugin upgrade: `apkanalyzer manifest permissions app-release.apk` must not list it.
- **Prominent disclosure** (`src/features/logistics/LocationDisclosure.jsx`, `disclosure.js`; strings `rider.location.disclosure.*` in en, hi and mr). Riders only. When the permission is not granted at route start, a sheet shows before Android's prompt, and only Continue opens the prompt. Not now leaves the route working without location, with a banner (Share location) to bring the sheet back. After Android refuses, the banner offers Open settings instead. The sheet shows again at every route start while the permission is not granted. The acceptance is recorded on the phone (`gb-location-disclosure`: wording version and time). The English text:
  > **Share your location while you deliver**
  > GharBasket collects location data to show your hub and the households on your route where the delivery van is, and to keep a record of your deliveries, even when the app is closed or not in use.
  > Only while a route is in progress: it starts when you tap Start route and stops when you tap Finish route. A notification shows while it is on.
  > Your hub sees the van for the whole route. A society captain and a household see it only until their own stop is handed over. Your trail is kept for 90 days for delivery disputes and is never shown to customers.
  > How we use and protect your data: [Privacy notice](https://gharbasket.co.in/privacy)
  > [Not now] [Continue]

**1. Foreground service permissions** (App content → Foreground service permissions; required because the app targets Android 14+ and declares `FOREGROUND_SERVICE_LOCATION`).

| Field | Answer |
|---|---|
| Foreground service type | Location (`FOREGROUND_SERVICE_LOCATION`) |
| Use case | Background location updates: user-initiated location sharing (the rider starts it by tapping Start route; it is vehicle activity tracking for a delivery run) |
| Description of the feature | Delivery riders use GharBasket to run a delivery route. When the rider taps Start route, the app starts a location foreground service and sends the van's position to GharBasket every 15 seconds, so the hub can follow the route and each household and society captain can see the van approaching their stop until it is handed over. The service runs only while the route is in progress, shows an ongoing notification ("Delivering for GharBasket"), and stops when the rider taps Finish route (or when the hub closes the route). Customers and other users of the app never start it. |
| User impact if deferred or interrupted | The hub loses sight of the van, so it cannot see delays or reassign stops, and households and captains see a stale position and wrong arrival times. Riders keep the phone locked or have Google Maps open for navigation for most of a route, so the updates must continue while GharBasket is not on screen; a deferred task would leave gaps of many minutes. |
| Video | The same video as below (link). |

**2. Location permissions (background location)**. Not asked while `ACCESS_BACKGROUND_LOCATION` is absent (see above). If Play asks anyway (for example a policy review that counts the location foreground service as background location), or the permission is ever added, use these answers:

| Field | Answer |
|---|---|
| Feature that uses location in the background | Live delivery tracking for riders: while a delivery route is in progress, the van's position is shared with the hub and with the households and society captains on that route, and the route's trail is kept for 90 days for delivery disputes. |
| Why it needs location when the app is not in use | A rider drives with the phone locked or with Google Maps open for turn-by-turn navigation (the app's stop card opens Maps), so GharBasket is in the background for most of the route. If location stopped whenever the app left the screen, the hub and the waiting households would see the van freeze at the moment navigation began. Collection is limited to the route: it starts at Start route and stops at Finish route, with a notification shown throughout. |
| Prominent disclosure | In-app sheet shown before the Android permission prompt, text above. |
| Video link | See below. |

**3. The video** (one recording serves both forms; 30 seconds or less; the Android app on a real phone; upload unlisted to YouTube, or an MP4 on Google Drive shared with "anyone with the link"):

1. A rider account with a published route on the Route tab (staging; `just device-day` sets one up on a local backend). Start from a clean install, or clear the location permission in Android Settings first, so the prompt appears.
2. Tap **Start route**: the disclosure sheet appears. Pause on it for two seconds so the text can be read.
3. Tap **Continue**: Android's location prompt appears. Choose **While using the app**.
4. Show the "Delivering for GharBasket" notification, then tap a stop's **Navigate** button (or press Home) so GharBasket goes to the background.
5. Show the van moving: the hub console's live route map, or a second phone with the customer's tracking screen, while the rider keeps moving with the app in the background.
6. Return to the app and tap **Finish route** (or show the end of a finished route): the notification goes away.

**Data safety** (App content → Data safety) has to match: precise and approximate location are collected from riders, for App functionality; no third party receives them (households, captains and the hub see the van inside GharBasket). Check the answer against the privacy notice (`content/legal/privacy.md`) before submitting, since both must say the same.

## Decisions & open questions

- **D6** — Postgres-centric data layer ([ADR-0006](../adr/0006-postgresql-centric-data-platform.md) in [`docs/adr/`](../adr/)).
- **D20** — Free-tier hosting: Render, Vercel, Neon, Cloudflare R2, Infisical ([ADR-0020](../adr/0020-free-tier-hosting-render-vercel-neon-r2.md); supersedes ADR-0011 and ADR-0015).
- **D21** — Jobs without a broker until the pilot ([ADR-0021](../adr/0021-jobs-without-a-broker.md)).
- **D25** — ML runtime: training in GitHub Actions, models and the lake on R2, MLflow local only, cron-job.org for minute-level jobs ([ADR-0025](../adr/0025-ml-runtime-spaces-actions-r2.md); settles the ML hosting left open in ADR-0020). Its minute-level trigger moved to the Oracle VM by D32.
- **D30** — the ML service on a second free Render web service, without OSRM, replacing the Hugging Face Space of D25 ([ADR-0030](../adr/0030-ml-service-on-render-free.md)).
- **D32** — staging's minute-level jobs are called by a scheduler on the Oracle VM, not cron-job.org, whose calls Render's edge turned away ([ADR-0032](../adr/0032-scheduled-jobs-from-the-oracle-vm.md)).
- **D35** — the custom domain `gharbasket.co.in` on Cloudflare DNS: `api.` for the API, the bare name for the console, `app.` for the PWA ([ADR-0035](../adr/0035-custom-domain-gharbasket-co-in.md)).
- **D36** — production is a second, complete copy that shares no data or secrets with staging, deployed by hand after approval; it takes the main names and staging moves to `staging-*` ([ADR-0036](../adr/0036-production-environment-for-the-pilot.md), §12.9). **D37** puts live Razorpay keys on staging first, behind `RAZORPAY_MODE` ([ADR-0037](../adr/0037-live-razorpay-on-staging-with-a-cut-over.md)).
- **Staging is production (22 Nov 2026, owner, [ADR-0039](../adr/0039-staging-is-production.md)):** no separate production and no domain move; real money through the cut-over below.
- **Go-live (19 Nov 2026, owner):** the team's real-money test runs on the current staging on the free plans; the risks this accepts (cold starts, Vercel Hobby's non-commercial terms, reconciliation every 2 to 3 hours) and the checklist are in [`live-cutover.md`](../runbooks/live-cutover.md).
- **Open:** paid plans for the pilot and Neon Singapore vs a paid Mumbai Postgres (Q3, before the pilot societies join).

Related: [Chapter 04 — System architecture](04-system-architecture.md) · [Chapter 11 — Engineering process](11-engineering-process.md) · [Chapter 13 — Security and compliance](13-security-and-compliance.md)
