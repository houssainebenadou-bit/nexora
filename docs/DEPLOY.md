# NEXORA — live demo deployment (Vercel + Neon, no GitHub)

Target shape:

```
Browser ──► Vercel project "web"  (Next.js, root: apps/web)
   │            NEXT_PUBLIC_API_URL = https://<api-project>.vercel.app/api
   └──────► Vercel project "api"  (NestJS serverless function, root: apps/api)
                │  DATABASE_URL (Neon pooled)   ──► Neon PostgreSQL
                │  DIRECT_URL   (Neon direct)   ──► migrations only
                └─ AI_MODE=direct ──► Gemini API (optional, key on the API)
```

The FastAPI AI service is **not** deployed in this shape; with
`AI_MODE=direct` the API calls Gemini itself. No GitHub repository is
involved: both projects are deployed from local files (Vercel CLI
`vercel deploy` from each app folder, or an inline/file upload of the
same file sets listed at the end of this document).

## Prerequisites (code state — verify before deploying)

1. `apps/api/prisma/schema.prisma` must contain, in the datasource,
   `directUrl = env("DIRECT_URL")`, and in the generator
   `binaryTargets = ["native", "rhel-openssl-3.0.x"]` (Vercel's Node
   runtime is Amazon Linux; without the rhel target the Prisma engine
   binary is missing at runtime). Both are present as of this writing;
   re-verify before deploying, and if either is absent, stop and add
   it first — migrations against the pooled URL and/or the function
   itself will fail without them.
2. `apps/api/api/index.ts` (serverless entry) and both `vercel.json`
   files are present. They are, if you are reading this from the repo.
3. Cross-site cookie: web and API are different sites
   (`*.vercel.app` is a public suffix), so the refresh cookie must be
   `SameSite=None; Secure`. `cookieAttributes()` in
   `apps/api/src/modules/auth/auth.controller.ts` emits exactly that when
   `COOKIE_SECURE=true` (`SameSite=Strict` locally; same-site HTTPS
   deployments can tighten with `COOKIE_SAMESITE=strict`). CSRF defence for the
   cookie-authenticated POSTs (refresh/logout) is the mandatory Origin
   allow-list check (missing Origin is rejected) in `auth.controller.ts` (`assertOriginAllowed`,
   against `CORS_ORIGIN`); every other endpoint needs a Bearer token,
   which a cross-site request cannot attach, so no extra
   custom-header requirement is needed.
4. `AI_MODE=direct` support in the API (direct Gemini call). If the
   deployed API build does not read `AI_MODE` yet, the copilot simply
   reports `not_configured` (no `AI_SERVICE_URL` is set) and the rest
   of the app works; set the variables anyway so it lights up when
   the code lands.

## v0.7.0 note (local, not yet deployed)

v0.7.0 is prepared and verified locally only — nothing has been
pushed or deployed, and the live demo still runs the previously
deployed build. It adds two Prisma migrations
(`20261216170000_rls_child_tables` and
`20261216170100_idempotency_and_ai_usage`) that have **not** been
applied to any production/demo database. Deploying v0.7.0 therefore
requires running `prisma migrate deploy` against the target
database (the API build command in Step 2 already does this) before
or as part of the deploy — do not ship the v0.7.0 code against an
unmigrated database.

## Step 1 — Create the Neon database

1. Create a Neon project (free tier is fine), PostgreSQL 16 if asked,
   region close to the Vercel region you will use (e.g. `eu-central-1`
   / Frankfurt for Morocco).
2. From the Neon dashboard connection panel, copy **both** strings
   for the same database/role:
   - **Pooled** connection string — host contains `-pooler`.
     This becomes `DATABASE_URL`. Append `&pgbouncer=true` to the
     query string (Neon gives `?sslmode=require`; make it
     `?sslmode=require&pgbouncer=true`) so Prisma disables prepared
     statements, which the pooler cannot handle.
   - **Direct** connection string — same host **without** `-pooler`.
     This becomes `DIRECT_URL`. Migrations need a direct connection
     (advisory locks / DDL do not work reliably through the pooler).
3. Keep both strings out of git, chat logs and screenshots. They are
   only ever pasted into Vercel project settings (and, optionally,
   your local shell for the manual migration alternative below).

## Step 2 — Create the API Vercel project

1. New Vercel project, framework preset **Other**, **Root Directory
   `apps/api`**, Node.js version **22.x** (project settings).
   `apps/api/vercel.json` already sets the install command
   (`npm ci --include=dev` — devDependencies are required: Nest CLI,
   TypeScript, Prisma CLI, ts-node for the seed), the build command
   (`bash scripts/vercel-build.sh` — the migrate/seed logic lives in
   that script because Vercel caps buildCommand at 256 characters)
   and the function config; do not override them in the dashboard.
2. Set **all** of these environment variables (Production; add to
   Preview too if you deploy previews):

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | Neon **pooled** string + `&pgbouncer=true` |
   | `DIRECT_URL` | Neon **direct** string |
   | `JWT_SECRET` | Fresh strong random secret, ≥ 32 chars. Generate locally with `openssl rand -hex 32` and paste only into Vercel. Never reuse the local/docker default. |
   | `SEED_DEMO` | `true` for the demo (seeds demo org + `demo@nexora.local` / `Demo1234!`) |
   | `CORS_ORIGIN` | Placeholder for now: `https://placeholder.invalid` — replaced with the real web origin in Step 5 |
   | `COOKIE_SECURE` | `true` (required: HTTPS + cross-site refresh cookie) |
   | `AI_MODE` | `direct` |
   | `GEMINI_API_KEY` | Optional. Empty/absent = copilot reports `not_configured`. If set, it lives only on the API project, never in `NEXT_PUBLIC_*`. |
   | `GEMINI_MODEL` | Optional override; leave empty/absent for the default |
   | `NODE_ENV` | `production` |

   Do **not** set `AI_SERVICE_URL` / `AI_INTERNAL_TOKEN` (no AI
   service in this shape) and do not set `PORT` (serverless).
   `TRUST_PROXY` is not needed either: on Vercel the API automatically
   trusts the platform-set `X-Forwarded-For` first hop for auth rate
   limiting. (Self-hosting the FastAPI relay instead? Then
   `AI_INTERNAL_TOKEN` is **required** — random, ≥ 16 chars, same value
   on API and AI service — whenever the AI service has a
   `GEMINI_API_KEY`; without it the service fails closed with `503`,
   and its port must not be published beyond localhost.)
3. Deploy. The build command in `apps/api/vercel.json` runs, in
   order: `prisma generate`, then — **only if `DIRECT_URL` is set** —
   `prisma migrate deploy && prisma db seed`, then `nest build` as a
   compile check. Notes:
   - Migrations + seed therefore run on **every** API deploy. Both
     are idempotent (`migrate deploy` applies only pending
     migrations; the seed upserts by unique keys and honours
     `SEED_DEMO`), so redeploys are safe.
   - If `DIRECT_URL` is missing the build prints a loud `WARNING`
     and skips migrate/seed instead of failing — the deployment
     succeeds but the API will report `database: unreachable` /
     missing tables until you set `DIRECT_URL` and redeploy, or run
     the manual alternative below. Do not ship in that state.
   - The function itself is `api/index.ts`, compiled by Vercel's Node
     builder from `src/`; `dist/` from `nest build` is not served.
     All routes are rewritten to the function and Nest's global
     prefix keeps paths under `/api/...`. Function config: 1024 MB,
     `maxDuration` 60 s, plus `includeFiles` for the Prisma client /
     engine and pdfkit font data (invoice PDFs) that file tracing
     can miss.
4. Smoke-check before touching the web app:
   `curl https://<api-project>.vercel.app/api/health`
   → `{"status":"ok","service":"nexora-api","database":"ok",...}`.
   A `503` with `database: unreachable` means `DATABASE_URL` is wrong
   or migrations never ran (check the build log for the `WARNING`
   above). CORS is still the placeholder at this point, so browser
   calls will fail — that is expected until Step 5.

### Alternative: run migrations + seed once from your machine

If you prefer not to migrate during the Vercel build (or the build
log shows migration trouble), run them once locally against Neon,
then remove/leave `DIRECT_URL` unset in Vercel so builds skip them:

```bash
cd apps/api
npm ci
DATABASE_URL='<neon-pooled-url>&pgbouncer=true' \
DIRECT_URL='<neon-direct-url>' \
SEED_DEMO=true \
  sh -c 'npx prisma generate && npx prisma migrate deploy && npx prisma db seed'
```

Use the real strings only in that shell session; do not write them
into `.env` files you might commit, and clear them from shell history
if your shell records it. Re-run `migrate deploy` the same way after
any future schema change if you keep `DIRECT_URL` out of Vercel.

## Step 3 — Create the web Vercel project

1. New Vercel project, framework preset **Next.js**, **Root Directory
   `apps/web`**, Node.js **22.x**. `apps/web/vercel.json` pins the
   framework and install/build commands (`npm ci --include=dev`,
   `npm run build`); `output: 'standalone'` in `next.config.js` is
   for Docker and is harmless on Vercel.
2. Environment variable (Production):

   | Variable | Value |
   | --- | --- |
   | `NEXT_PUBLIC_API_URL` | `https://<api-project>.vercel.app/api` — note the trailing `/api`, no trailing slash needed |

   This is baked into the browser bundle at build time; changing it
   later requires a web redeploy. It is public by design — never put
   a secret in any `NEXT_PUBLIC_*` variable.
3. Deploy and note the production URL, e.g.
   `https://<web-project>.vercel.app`.

## Step 4 — Point the API CORS at the web origin and redeploy the API

1. In the **API** project settings, set
   `CORS_ORIGIN=https://<web-project>.vercel.app`
   (exact origin: scheme + host, no path, no trailing slash; add
   further origins comma-separated only if you really serve the web
   app from them — never `*`, credentials are enabled).
2. Redeploy the API project (env changes only apply to new
   deployments). Migrate+seed re-run idempotently; that is fine.
3. If you later attach a custom domain to the web project, add that
   origin to `CORS_ORIGIN` and redeploy the API again, or login
   refresh will break on the new domain.

## Step 5 — Verification checklist

Run through all of these on the deployed URLs, in a private/incognito
window so no localhost cookies interfere:

- [ ] `GET https://<api-project>.vercel.app/api/health` → `200`,
      `database: "ok"`.
- [ ] Open `https://<web-project>.vercel.app`, log in with the demo
      account `demo@nexora.local` / `Demo1234!` (seeded because
      `SEED_DEMO=true`). Dashboard loads with demo data, no CORS
      errors in the browser console.
- [ ] Reload the page: you stay logged in (refresh cookie round-trip
      cross-site works). In devtools → Application → Cookies, the
      `refresh_token` cookie on the API domain shows
      `SameSite=None; Secure; HttpOnly`. If reload logs you out, the
      cookie attributes or `CORS_ORIGIN` are wrong — see
      Prerequisites §3.
- [ ] Create a product (Inventory → new product), see it in the list
      and on the dashboard after reload (proves writes + Neon
      persistence, not just reads).
- [ ] Create/confirm a sales order, generate an invoice from it and
      download the invoice PDF (FR and EN). A 500 here with a
      font/engine error in the function log means `includeFiles`
      tracing missed pdfkit data — check the function log first.
- [ ] AI copilot: with `GEMINI_API_KEY` set it answers from demo
      data; without a key it honestly reports not configured (not an
      error page).
- [ ] PWA: browser offers install (manifest + icons + service
      worker over HTTPS); installed app opens, and with network
      throttled/offline it shows the offline fallback page instead of
      a browser error. API data is network-only by design.
- [ ] Log out, reload: you are back at the login screen (cookie
      cleared cross-site too).

## Free-tier honesty (what the demo will feel like)

- **Cold starts.** The API function sleeps when idle; the first
  request after a pause pays Nest bootstrap + Prisma connect
  (typically a few seconds). The cached-app handler makes warm
  requests fast, but the first hit — often the health check or
  login — will feel slow. Neon free compute also suspends when idle
  and adds its own wake-up delay on the first query.
- **Limits.** Hobby functions: ~4.5 MB request/response payload cap
  (large backup imports / big CSVs can hit this even though the API
  itself allows 10 MB JSON), 60 s max duration as configured, monthly
  bandwidth/function-invocation quotas. Neon free tier has storage
  and compute-hour caps; the demo dataset is far below them, but a
  public demo login means strangers can create data — see below.
- **Rate-limit state.** The AI copilot limit (10/min/user) is counted
  in PostgreSQL, so it holds across function instances. Auth
  login/register limits are in-memory per instance, so with several
  warm instances their effective limit is looser. Fine for a demo, not
  a production control.
- **The demo account is public knowledge.** Anyone who knows the URL
  and reads the README can log in as `demo@nexora.local`. Treat all
  demo data as public and disposable; never put real business data
  in this deployment.

## Turning the demo seed off / removing the demo user

1. Set `SEED_DEMO=false` in the API project and redeploy. This stops
   future seeding; it does **not** delete the existing demo user or
   data.
2. Delete the demo login in the Neon SQL editor (memberships and
   refresh tokens cascade from the user row):

   ```sql
   DELETE FROM "User" WHERE email = 'demo@nexora.local';
   ```

   The demo organization and its data remain in the database but are
   unreachable without a membership. For a truly clean database,
   create a fresh Neon branch/database, point `DATABASE_URL` /
   `DIRECT_URL` at it, redeploy the API with `SEED_DEMO=false`, and
   register your own account. (Deleting the demo `Organization` row
   directly can be blocked by non-cascading relations from products
   and stock movements; the fresh-database route avoids that.)
3. Rotate `JWT_SECRET` at the same time if the demo was ever public
   with real users — changing it invalidates all access tokens and
   forces re-login.

## Rollback notes

- **Web/API code:** Vercel keeps previous deployments; use
  "Promote to Production" / rollback on the last known-good
  deployment of the affected project. Env var changes are **not**
  rolled back with a deployment — if you changed `CORS_ORIGIN` or
  `NEXT_PUBLIC_API_URL`, revert the variable and redeploy.
- **Database:** migrations are forward-only (`migrate deploy` never
  undoes). Before deploying a schema change, take a Neon branch as a
  restore point; to roll back, point `DATABASE_URL`/`DIRECT_URL` at
  the branch (or restore it) and redeploy the previous API build.
  The seed is idempotent and does not need rollback.
- **Order matters:** roll back the API before/with the web app if a
  release changed both, so the older web bundle never talks to a
  newer incompatible API.

## Deployment bundle: exact files per project

Deploy each project from its own root folder only. Everything under
the root is uploaded; the lists below are what must be present.
Always **exclude**: `.env` / `.env.*` (except `.env.example`),
`node_modules/`, build output (`dist/`, `.next/`, `*.tsbuildinfo`),
coverage and logs. Test files (`*.spec.ts`, `jest.config.js`) are
optional — harmless to include, they are not built into the function,
but excluding them makes uploads smaller; if you exclude them, keep
`tsconfig.json` as is (the build does not depend on the specs).

### API project (root `apps/api`)

Required:

```
api/index.ts                  serverless entry (imports from src/)
vercel.json                   install/build/function config + rewrites
package.json
package-lock.json             npm ci needs the lockfile
tsconfig.json
nest-cli.json
src/main.ts                   local/Docker entry; bootstrap reference
src/modules/**                all controllers/services/dtos (specs optional)
src/prisma/prisma.service.ts
prisma/schema.prisma
prisma/seed.ts                run by `prisma db seed` in the build
prisma/migrations/**          migration.sql files + migration_lock.toml
.env.example                  documentation only, not read at runtime
```

Not needed on Vercel (exclude or leave; ignored): `Dockerfile`,
`.dockerignore`, `jest.config.js`, `src/**/*.spec.ts`.

### Web project (root `apps/web`)

Required:

```
vercel.json
package.json
package-lock.json
tsconfig.json
next.config.js
app/**                        pages, components, lib, globals.css
public/manifest.webmanifest   PWA
public/sw.js                  service worker
public/offline.html
public/icons/*.png            icon-192, icon-512, maskable-512, apple-touch-icon
```

Not needed on Vercel (exclude or leave; ignored): `Dockerfile`,
`.dockerignore`.

## Troubleshooting quick hits

- **Login works, reload logs out** → refresh cookie not sent
  cross-site: `COOKIE_SECURE` not `true`, or `CORS_ORIGIN` does not
  exactly match the web origin.
- **CORS error in console** → `CORS_ORIGIN` placeholder not replaced,
  or API not redeployed after changing it.
- **Health 503 `database: unreachable`** → `DATABASE_URL` wrong
  (check `-pooler` host + `pgbouncer=true`), or migrations skipped
  (build log `WARNING: DIRECT_URL is not set`), or Neon compute
  still waking — retry once before digging.
- **Function 500, Prisma engine not found** → schema missing
  `binaryTargets` rhel entry (Prerequisites §1), or `prisma generate`
  did not run before bundling (build command overridden in dashboard).
- **Invoice PDF 500** → pdfkit font data not traced; confirm
  `includeFiles` in `apps/api/vercel.json` survived, check logs.
- **`node dist/main` fails locally / in Docker** → pre-existing:
  `nest build` currently emits `dist/src/main.js` (because
  `prisma/seed.ts` and now `api/index.ts` sit outside `src/` in the
  tsconfig program). The Vercel function does not use `dist/`, but
  the `start` script and Dockerfile CMD expect `dist/main`. Fix with
  a `tsconfig.build.json` excluding `api`, `prisma` and specs (and
  point `nest-cli.json`/`nest build` at it) before relying on the
  Docker path again.

## Observability (v0.6.0)

- **Structured JSON request logs** on stdout (Vercel function logs /
  Docker logs): one line per request with `ts, level, msg:"request",
  requestId, method, path, status, durationMs`. Query strings, bodies,
  headers and tokens are never logged. `/api/health` and
  `/api/metrics` are counted but not logged (no health-check spam).
  Exceptions log a similar `msg:"exception"` line with the error
  class name only (messages can embed user data).
- **Request ids:** an inbound `x-request-id` (sane charset, ≤128
  chars) is honoured, otherwise one is minted; it is always returned
  in the `x-request-id` response header. Quote it when reporting a
  bug so the log line can be found.
- **Health:** `GET /api/health` keeps its original fields
  (`status, service, database, timestamp`) and adds `version`
  (`APP_VERSION` env, else package version), `uptimeSeconds` and
  `databaseMs`. Still public, still `503` + `database:"unreachable"`
  when the DB ping fails.
- **Metrics:** `GET /api/metrics` returns in-memory counters
  (requests by status class, 5xx count, latency histogram buckets,
  uptime). Guarded by the `METRICS_TOKEN` env var:
  `Authorization: Bearer <METRICS_TOKEN>`. **Unset token ⇒ the
  endpoint answers 404** (disabled, not advertised); wrong token ⇒
  401. Set a long random token (`openssl rand -hex 32`) in the API
  project env to enable it. Counters are per warm instance and reset
  on cold start — a smoke signal, not a metrics platform; ship the
  JSON logs to a real aggregator before relying on either.
- Wiring note: `installObservability(app)` must be called in **both**
  entry points (`apps/api/src/main.ts` and the Vercel serverless
  entry `apps/api/api/index.ts`).

## Backups (v0.6.0)

Three layers, in increasing order of seriousness:

1. **App-level JSON export** (existing): owner-only organization
   export/import in the UI. Portable, but not a database backup.
2. **pg_dump automation** (new): `scripts/backup-db.sh` dumps via a
   **direct** (non-pooled) `DATABASE_URL` to a timestamped custom-
   format file, optionally uploading to `BACKUP_S3_URI` (AWS CLI).
   `scripts/restore-db.sh` restores it behind a typed confirmation.
   The GitHub workflow `.github/workflows/db-backup.yml` runs it
   weekly (Sun 03:17 UTC) + on manual dispatch, uploading the dump
   as a 30-day artifact — **only if the `DATABASE_URL_BACKUP`
   repository secret is set** (direct connection string); without
   the secret it skips gracefully and backs up nothing. Artifacts
   are downloadable by anyone with repo access and expire: for real
   business data, configure the S3 upload (repo variable
   `BACKUP_S3_URI` + `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`
   secrets + `AWS_DEFAULT_REGION` variable) or rely on layer 3.
   The current demo holds fictional data, so enabling this is
   optional until real data exists.
3. **Neon-native**: branch-as-restore-point before schema changes
   (see Rollback notes) and, on paid plans, point-in-time restore.

Restore drill (do it once before trusting any of this): restore the
latest dump into a **fresh** Neon branch/database with
`scripts/restore-db.sh`, point a preview API at it, check
`/api/health` and log in. A backup never restored is a hope, not a
backup.

## Row-Level Security (v0.6.0)

RLS policies ship in migration `20261216151000_rls` and
`PrismaService.withOrganization()` sets the org GUC, but enforcement
is **not active** in the current deployment (app connects as table
owner; policy is permissive when the GUC is unset). App-level
`organizationId` scoping remains the isolation guarantee. The exact
activation steps (non-owner role, grants, `DATABASE_URL` switch,
verification queries, FORCE consideration) are in
[docs/RLS.md](RLS.md) — do not describe RLS as enforced until they
are done and verified.
