# NEXORA — Intelligent Enterprise Platform

NEXORA is a multi-organization enterprise operations platform: multi-warehouse
inventory, procurement, customers and sales orders with atomic stock handling,
Moroccan invoicing (HT/TVA/TTC, PDF), delivery notes, customer returns
with credit notes, lot/expiry tracking (FEFO), expenses and treasury,
margin reporting, customer 360 pages, HR & Moroccan payroll, promo codes
and customer pricing, full offline selling with sync,
smart alerts, an audit
log, full organization backup/restore, role-based access control, CSV
import/export, an installable French/English dark PWA, and an optional
Gemini-powered AI copilot that answers from your own operational data.
It runs as a Docker Compose stack (PostgreSQL + NestJS API + Next.js web +
FastAPI AI service) and is MIT-licensed.

**Version:** 0.7.0

**Live demo:** https://nexora-demo-omega.vercel.app — fictional demo data,
use the demo-account fill button on the login screen. Free-tier hosting,
so the first load can take a few seconds.

## Screenshots

![NEXORA login](docs/screenshots/login.png)

![NEXORA dashboard](docs/screenshots/dashboard.png)

![NEXORA HR](docs/screenshots/hr.png)
_Login, dashboard and HR screenshots of the live demo._

## Features

- **Auth, RBAC, multi-organization tenancy** — registration/login,
  short-lived access tokens, rotating refresh token in an httpOnly cookie,
  scrypt password hashing, role-based permissions enforced server-side, and
  every query scoped to the caller's organization. Password reset and
  email verification via single-use hashed tokens (SMTP env; without a
  mail provider, dev logs the link and production honestly reports
  sending as unconfigured — login is never blocked while unverified).
  Login/register/AI rate limits are DB-backed and shared across instances.
  Account page: export my data (JSON) and delete my account (sole-owner
  protections).
- **Multi-warehouse inventory** — products with categories, reorder levels,
  cost price, TVA rate and archiving; stock levels per warehouse (product
  total always equals the sum of levels), transfers, stock counts with
  variance preview, and atomic, concurrency-safe movements with a full
  movement ledger.
- **Procurement** — suppliers and purchase orders with a draft → approval
  (four-eyes rule) → partial/full receiving lifecycle; receiving increments
  warehouse stock and updates product cost by weighted average.
- **Moroccan invoicing** — invoices generated from confirmed orders with
  sequential per-year numbering (FAC-YYYY-NNNN), per-line HT/TVA/TTC at
  Moroccan TVA rates (0/7/10/14/20%), legal snapshots (ICE/IF/RC),
  downloadable FR/EN PDF, paid/cancelled lifecycle and overdue tracking.
- **Delivery notes (bons de livraison)** — generated from confirmed orders
  with sequential BL-YYYY-NNNN numbering, warehouse/items snapshot,
  prepared → delivered/cancelled lifecycle and a downloadable FR/EN PDF.
  No prices on the delivery note, per standard practice.
- **Lots & expiry (FEFO)** — optional per-product lot tracking: purchase
  receiving and inbound movements create lots, orders and outbound
  movements consume earliest-expiry first, expired stock blocks sales
  with a clear error, and expiring/expired lots raise alerts. The lot
  quantities always reconcile with warehouse stock levels.
- **Expenses & treasury** — expense tracking by category/payment method
  and a treasury summary (invoiced/paid revenue, receivables, COGS,
  gross margin, expenses, net profit = gross margin − expenses, and a
  documented period cash-flow estimate), with charts and CSV export.
- **Margin reporting** — revenue/cost/margin by period, customer and
  category from cost snapshots taken at order time, with CSV export.
- **Smart alerts** — deduplicated in-app notifications: low stock, dormant
  products, sales drops and overdue invoices; auto-resolve when the
  condition clears.
- **Audit log** — append-only record of who did what (auth, members, stock,
  orders, invoices, purchases, imports, backup, AI use), admin-visible with
  filters. AI questions are logged by length only, never content.
- **Full backup** — owner-only export of the whole organization as versioned
  JSON (no password hashes, tokens or member credentials) and import into a
  brand-new organization with remapped IDs; existing data is never
  overwritten.
- **Customer returns** — returns against confirmed orders with sequential
  RET-YYYY-NNNN credit notes (avoir, FR/EN PDF), resellable restock with
  proportional lot restoration, damaged write-offs, derived invoice credit
  balance (issued invoices never mutated), and margin/treasury netting.
- **Customers & Customer 360** — customer records plus a per-customer page:
  orders, invoices with payment status, returns, outstanding/overdue debt
  net of credits, total spent, editable internal notes and a timeline.
- **Offline mode** — the PWA caches the last-synced catalogue/customers in
  IndexedDB (never tokens), queues order creation (idempotency-keyed) and
  stock movements while offline, and syncs automatically on reconnect with
  conflicts surfaced as actionable errors.
- **HR & payroll** — employees, attendance, leave requests, monthly
  Moroccan payroll (CNSS 4.48% capped, AMO 2.26%, IR LF2025-style
  brackets, dependents allowance, absence proration) with FR/EN payslip
  PDFs, and employee documents (2 MB DB-blob storage behind an
  abstraction). Salary data is MEMBER+ to read, ADMIN+ to manage;
  VIEWER never sees it.
- **Discounts** — promo codes (%/fixed HT, validity window, usage caps,
  optional customer restriction, atomic claim) and standing customer
  discount %, applied HT with TVA on the discounted lines; invoices,
  credit notes, margin and treasury all net of discount.
- **Observability & backups** — structured JSON request logs with
  request IDs (no bodies/secrets), token-guarded `/api/metrics`,
  detailed `/api/health`, k6 load-test script, Dependabot + CI
  `npm audit`, and pg_dump backup/restore scripts with a scheduled
  GitHub Actions template (see docs/DEPLOY.md). PostgreSQL RLS
  policies ship as a second isolation layer — see docs/RLS.md for the
  honest enforcement state and remaining ops steps.
- **Sales orders** — creating an order deducts stock atomically and
  idempotently (one transaction, price snapshots, server-computed totals):
  a retried request never double-decrements stock, insufficient stock
  rejects the whole order, and cancelling restores stock with ledger rows.
- **CSV** — export products (incl. cost/TVA), stock movements, orders and
  margin reports; import products into a chosen warehouse with preview and a
  per-row error report (duplicates are reported, never silently merged).
- **Dashboard charts** over live operational data (stock value, low stock,
  recent orders/movements).
- **FR/EN dark PWA** — French by default, English switchable, dark
  "command centre" identity, installable (manifest + icons + install
  prompt) with an offline fallback page. The service worker caches only the
  app shell/static assets; API and auth requests are network-only and are
  never cached. Install/offline need HTTPS or localhost.
- **Gemini AI copilot (optional)** — deterministic tenant-scoped data tools
  (sales, margin, treasury, customer debts, reorder suggestions, forecast,
  returns, expiring lots, dormant products) compute the figures in code;
  Gemini only synthesises a grounded answer citing them, in the language of
  the question (French, English or Darija), with figure chips and suggested
  follow-up questions. No API key configured → it honestly says so; provider
  down → "temporarily unavailable". It never fabricates an answer and never
  runs SQL. Two modes: `AI_MODE=relay` (Docker, via the FastAPI service)
  or `AI_MODE=direct` (API calls Gemini itself — used by the live demo,
  see [docs/DEPLOY.md](docs/DEPLOY.md)).

## Architecture

```
┌────────────────────┐        ┌─────────────────────┐        ┌──────────────────┐
│  Web (Next.js)     │  HTTP  │  API (NestJS)       │ Prisma │  PostgreSQL 16   │
│  FR/EN dark UI     │ ─────► │  auth · RBAC ·      │ ─────► │  tenant-scoped   │
│  :3000             │  JSON  │  tenancy · orders   │        │  data            │
└────────────────────┘        │  :4000/api          │        └──────────────────┘
                              └─────────┬───────────┘
                                        │ summary JSON + question
                                        │ (X-Internal-Token)
                              ┌─────────▼───────────┐        ┌──────────────────┐
                              │  AI service         │ HTTPS  │  Gemini API      │
                              │  (FastAPI) :8000    │ ─────► │  (optional)      │
                              └─────────────────────┘        └──────────────────┘
```

The browser only ever talks to the API. The Gemini key lives exclusively in
the AI service; the API relays copilot questions with a tenant-scoped
summary it builds itself, so the model can never see another organization's
data or query the database.

## Stack

| Layer | Technology |
| --- | --- |
| Web | Next.js 14, React 18, TypeScript |
| API | NestJS 10, Prisma 6, TypeScript |
| Database | PostgreSQL 16 |
| AI service | FastAPI, Python 3.12, httpx |
| AI provider | Google Gemini (optional, bring your own key) |
| Orchestration | Docker Compose |
| CI | GitHub Actions (API tests/build, web build, AI tests) |

## Quick start (Docker)

Requirements: Docker Desktop / Docker Engine + Compose.

```bash
cp .env.example .env
docker compose up --build
```

First run builds the three images, applies the Prisma migrations and (when
`SEED_DEMO=true`, the local default) seeds a demo organization — allow a few
minutes. Then:

- **Web:** http://localhost:3000
- **API:** http://localhost:4000/api (health: `/api/health`)
- **AI service health:** http://localhost:8000/health (published on
  `127.0.0.1` only — the API reaches it over the internal Compose network)

**Demo login (local demo only):** `demo@nexora.local` / `Demo1234!` —
seeded only when `SEED_DEMO=true`. Never enable the demo seed, and never
keep this password, on any deployment reachable by anyone else.

Host ports are configurable in `.env` (`WEB_PORT`, `API_PORT`, `AI_PORT`,
`DB_PORT`). If you change `API_PORT`, also update `NEXT_PUBLIC_API_URL` and
rebuild the web image (the URL is baked in at build time); if you change
`WEB_PORT`, update `CORS_ORIGIN`.

## Local development (without Docker)

Requires Node.js 20+, Python 3.12 and a PostgreSQL 16 database.

```bash
# API — create schema + demo data, then run
cd apps/api
cp ../../.env.example .env   # set DATABASE_URL to your database
npm ci
npx prisma generate
npx prisma migrate deploy
npx prisma db seed           # demo data (SEED_DEMO=true)
npm run start:dev            # http://localhost:4000/api

# Web (new terminal)
cd apps/web
npm ci
npm run dev                  # http://localhost:3000

# AI service (new terminal)
cd apps/ai-service
python -m venv .venv
source .venv/bin/activate    # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

## Environment variables

All variables are documented in `.env.example`; copy it to `.env` and edit.

| Variable | Used by | Purpose |
| --- | --- | --- |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | db | PostgreSQL credentials (Compose). Change the password outside local dev. |
| `DB_PORT` / `WEB_PORT` / `API_PORT` / `AI_PORT` | Compose | Host ports (defaults 5432 / 3000 / 4000 / 8000; `AI_PORT` binds `127.0.0.1` only). |
| `DATABASE_URL` | API | PostgreSQL connection string (set automatically under Compose; Neon pooled URL for the live demo). |
| `DIRECT_URL` | API | Direct (non-pooled) PostgreSQL URL for Prisma migrations (live demo/Neon; same as `DATABASE_URL` locally). |
| `NEXT_PUBLIC_API_URL` | Web (build time) | Browser-facing API base URL, e.g. `http://localhost:4000/api`. |
| `CORS_ORIGIN` | API, AI | Comma-separated browser origins allowed to call the services. |
| `JWT_SECRET` | API | Secret signing access tokens. **Must** be a long random value in production. |
| `SEED_DEMO` | API | `true` seeds the demo organization/user. Local demo only — `false` in production. |
| `COOKIE_SECURE` | API | `true` behind HTTPS: refresh cookie becomes `SameSite=None; Secure` (required cross-site, e.g. Vercel demo); locally `SameSite=Lax`. |
| `AI_MODE` | API | `relay` (default, via FastAPI service) or `direct` (API calls Gemini itself; live demo). |
| `AI_SERVICE_URL` | API | Base URL of the AI service in relay mode (Compose service name by default). |
| `AI_INTERNAL_TOKEN` | API, AI | Shared secret the API sends as `X-Internal-Token`. **Required (≥ 16 chars) when the AI service has a `GEMINI_API_KEY`** — without a usable token it fails closed (health `misconfigured`, copilot `503`) instead of spending quota unauthenticated. |
| `TRUST_PROXY` | API | `true` only behind your own reverse proxy: auth rate limiting then uses `X-Forwarded-For`'s first hop (automatic on Vercel). Never enable when clients reach the API directly. |
| `GEMINI_API_KEY` | AI service (relay) or API (direct) | Enables the copilot. Never expose it to the browser or commit it. |
| `GEMINI_MODEL` | AI service / API | Primary model (default `gemini-3.5-flash-lite`). |
| `GEMINI_FALLBACK_MODELS` | AI service | Comma-separated fallbacks tried on 404/503 (default `gemini-2.5-flash-lite,gemini-2.5-flash`). 429 is not retried, to avoid burning shared quota. |

## API summary

Base URL `http://localhost:4000/api`. All endpoints except auth and health
require a valid access token and are scoped to the caller's organization.

| Method | Endpoint | Notes |
| --- | --- | --- |
| `GET` | `/health` | Includes database check (`503` when degraded) |
| `POST` | `/auth/register` · `/auth/login` | Returns access token; sets httpOnly refresh cookie |
| `POST` | `/auth/refresh` · `/auth/logout` | Refresh token rotates on every use |
| `GET` | `/auth/me` | Current user, organization and role |
| `POST` | `/auth/switch-organization` | Switch the active organization |
| `GET` `POST` | `/products` | List/search (`?q=`, `?categoryId=`, `?includeArchived=true`) and create (`409` on duplicate SKU) |
| `PATCH` `DELETE` | `/products/:id` | Update; soft-archive (history preserved) |
| `POST` | `/products/:id/restore` | Restore an archived product |
| `GET` `POST` | `/products/:id/stock-movements` | Movement ledger; atomic adjustment with reason |
| `POST` | `/products/import` | Bulk CSV import rows; per-row error report |
| `GET` `POST` `PATCH` `DELETE` | `/categories` · `/categories/:id` | Product categories |
| `GET` `POST` `PATCH` `DELETE` | `/customers` · `/customers/:id` | Customers (soft-archive on delete) |
| `GET` `POST` | `/orders` | List (`?status=`) and create (atomic + idempotent stock deduction) |
| `POST` | `/orders/:id/cancel` | Cancel; restores stock (second cancel is a no-op) |
| `GET` | `/dashboard/summary` | Metrics + chart series + alert/overdue/margin cards |
| `GET` `POST` `PATCH` `DELETE` | `/warehouses` · `/warehouses/:id` | Warehouses; `POST /warehouses/:id/default` sets the main one |
| `POST` | `/stock/transfers` | Atomic inter-warehouse transfer with paired ledger rows |
| `POST` | `/stock/counts/preview` · `/stock/counts/apply` | Stock count variance preview, then apply adjustments |
| `GET` `POST` `PATCH` `DELETE` | `/suppliers` · `/suppliers/:id` | Suppliers (soft-archive on delete) |
| `GET` `POST` `PATCH` | `/purchase-orders` · `/purchase-orders/:id` | Purchase orders (draft editing) |
| `POST` | `/purchase-orders/:id/submit` · `/approve` · `/receive` · `/cancel` | Approval (four-eyes) and partial/full receiving |
| `GET` `POST` | `/invoices` | List (`?status=`) and generate from a confirmed order |
| `POST` | `/invoices/:id/pay` · `/invoices/:id/cancel` | Paid/cancelled lifecycle (paid invoices cannot be cancelled) |
| `GET` | `/invoices/:id/pdf?locale=fr\|en` | Downloadable invoice PDF |
| `POST` | `/orders/:id/delivery-note` | Generate/return the order's delivery note (BL-YYYY-NNNN) |
| `GET` | `/delivery-notes` · `/delivery-notes/:id` | List (`?status=`) and detail |
| `POST` | `/delivery-notes/:id/deliver` · `/delivery-notes/:id/cancel` | Mark delivered (`receivedBy`) / cancel (admin+) |
| `GET` | `/delivery-notes/:id/pdf?locale=fr\|en` | Delivery-note PDF (no prices) |
| `GET` `POST` | `/returns` | List (`?status=`, `?orderId=`) and create a customer return / credit note (RET-YYYY-NNNN, confirmed immediately: resellable lines restock, damaged lines are written off) |
| `GET` | `/returns/:id` | Detail incl. derived invoice credit + remaining balance (issued invoice never mutated) |
| `POST` | `/returns/:id/cancel` | Cancel; reverses the restock exactly once (admin+, idempotent) |
| `GET` | `/returns/:id/pdf?lang=fr\|en` | Credit note (avoir) PDF |
| `GET` | `/products/:id/lots?warehouseId=` | Lots with expiry for a lot-tracked product |
| `GET` `POST` `PATCH` `DELETE` | `/expenses` · `/expenses/:id` | Expenses (create member+, edit/delete admin+) |
| `GET` | `/treasury/summary?days=30\|90\|365` | Treasury summary (definitions in code/README) |
| `GET` `POST` | `/notifications` · `/notifications/:id/read` · `/notifications/read-all` | Smart alerts inbox |
| `GET` | `/reports/margin?days=7\|30\|90` | Revenue/cost/margin by customer, category and day |
| `GET` | `/audit?action&entity&actorId&page` | Append-only audit log (admin+) |
| `GET` `POST` | `/backup/export` · `/backup/import` | Whole-organization backup / restore into a new organization (owner) |
| `GET` `PATCH` | `/organizations/current/settings` | Legal profile (ICE/IF/RC/address) used on invoices |
| `GET` `POST` `PATCH` `DELETE` | `/members` · `/members/:userId` | Membership management |
| `GET` `PATCH` | `/organization` | Current organization |
| `GET` | `/ai/status` | Copilot mode (`gemini` / `not_configured`) |
| `POST` | `/ai/ask` | Rate-limited; tenant-scoped summary, relay or direct Gemini by `AI_MODE` |

CSV export (products, movements, orders) is generated in the browser from
API data; only import goes through the API.

The AI service itself exposes `GET /health` (reports `gemini`,
`not_configured`, or `misconfigured` when a Gemini key is set without a
usable `AI_INTERNAL_TOKEN`) and `POST /copilot/answer`, the latter intended
for the API only and fail-closed without the token.

## Roles & permissions

| Capability | Owner | Admin | Member | Viewer |
| --- | :---: | :---: | :---: | :---: |
| View dashboard, inventory, sales, reports, alerts | ✓ | ✓ | ✓ | ✓ |
| Create products / customers / suppliers, adjust/transfer/count stock | ✓ | ✓ | ✓ | — |
| Edit/archive products, customers, suppliers; categories & warehouses | ✓ | ✓ | — | — |
| Create sales orders, generate invoices/delivery notes/customer returns, mark paid/delivered | ✓ | ✓ | ✓ | — |
| Create expenses | ✓ | ✓ | ✓ | — |
| Edit/delete expenses, cancel delivery notes/customer returns | ✓ | ✓ | — | — |
| Cancel sales orders / invoices | ✓ | ✓ | — | — |
| Create/submit/receive purchase orders | ✓ | ✓ | ✓ | — |
| Approve/cancel purchase orders (four-eyes: approver ≠ creator, owner exempt) | ✓ | ✓ | — | — |
| CSV import | ✓ | ✓ | — | — |
| CSV export | ✓ | ✓ | ✓ | ✓ |
| Use AI copilot | ✓ | ✓ | ✓ | — |
| Organization legal settings, audit log | ✓ | ✓ | — | — |
| Add/remove members | ✓ | ✓ | — | — |
| Change member roles, backup export/import | ✓ | — | — | — |

## Security notes

- Passwords are hashed with **scrypt**; access tokens are short-lived and
  the **refresh token rotates** on every use, delivered as an httpOnly
  cookie (`SameSite=None; Secure` when `COOKIE_SECURE=true` for cross-site
  HTTPS deployments, `SameSite=Lax` locally; refresh/logout also check
  the Origin header against the CORS allow-list).
- **Tenant isolation** is enforced in every query: data from another
  organization is never returned, and cross-tenant ids look like missing
  records.
- **Auth endpoints are rate-limited**: login 10 attempts/15 min per
  IP+email (30/IP, 20/email), register 5/hour per IP (3/email), `429`
  with `Retry-After`. Counters are in-memory per API instance (see
  Honest limits).
- The copilot endpoint is **rate-limited** (10 questions/min/user, counted
  in PostgreSQL so the limit holds across API instances); the AI service
  requires the `AI_INTERNAL_TOKEN` shared secret whenever a Gemini key is
  configured (fail-closed `503` otherwise), is published on localhost only
  under Compose, caps summary size, and treats the summary/question as
  data, not instructions.
- Before any real deployment: set a strong random `JWT_SECRET`, change
  `POSTGRES_PASSWORD`, set `SEED_DEMO=false` (and delete the demo user if it
  was ever seeded), set `AI_INTERNAL_TOKEN`, enable `COOKIE_SECURE` behind
  HTTPS, and restrict `CORS_ORIGIN` to your real web origin.
- Never commit `.env` or any API key. `GEMINI_API_KEY` belongs only in the
  AI service's environment (relay) or the API's (direct) — never in
  `NEXT_PUBLIC_*` variables.

## Tests

```bash
cd apps/api && npm ci && npx prisma generate && npm test   # Jest, Prisma mocked
cd apps/web && npm ci && npm run build                     # type-check + build
cd apps/ai-service && pip install -r requirements-dev.txt \
  && python -m pytest tests -q                            # Gemini mocked, no key needed
```

CI (`.github/workflows/ci.yml`) runs all three on pushes to `main`/`master`
and on pull requests.

## Honest limits

NEXORA is a solid foundation, not a finished ERP:

- **Email needs a provider**: password reset/verification exist, but
  sending requires SMTP env vars; the live demo has none configured, so
  no mail is sent there (and no token is ever logged in production).
- **RLS is not yet enforcing** in the demo deployment: policies exist,
  but the app connects as table owner (bypasses RLS) and the policy is
  permissive when `app.current_org_id` is unset. docs/RLS.md lists the
  exact steps (non-owner role + per-transaction setting) to enforce it.
- **Payroll is an LF2025-style approximation** (employee shares only;
  no employer charges, seniority bonus, overtime or CIMR) and mid-month
  hire/end is not prorated. Verify with an accountant before real use.
- **AI answers are only as good as the summary** the API builds: the
  copilot cannot see data outside that summary and will say so rather than
  guess.
- Demand forecasting depth and document retrieval for the copilot are
  on the roadmap, not in this version — see `docs/ROADMAP.md`.
- Backup is an application-level JSON export/import plus pg_dump
  scripts/workflow template; neither replaces tested PostgreSQL
  backup/restore drills for a real deployment. Employee document
  blobs are exported as metadata only and must be re-uploaded after
  a JSON restore.
- PWA install/offline behaviour needs HTTPS (or localhost) and a real
  browser. Offline mode **does** queue writes — order creation
  (idempotency-keyed) and stock movements — and syncs on reconnect
  (see Features); what it cannot do is verify stock/prices against
  the server while offline, so a queued order can still be rejected
  at sync time (surfaced as an actionable failed item, never dropped
  silently). The web app has no automated test runner yet, so the
  queue is verified manually: sign in online once (catalogue caches),
  go offline (devtools → Network → Offline), create an order and a
  stock movement (both appear as queued), reload (queue survives),
  go back online (both sync, stock reflects them exactly once);
  then repeat with an order exceeding available stock and confirm it
  lands as a failed item with the server message, retryable/discardable.
- Production hardening is in progress: structured logs, a
  token-guarded metrics endpoint, k6 load tests, Dependabot/audit CI
  and DB backup automation landed in v0.6.0; RLS policies exist but
  are **not yet enforcing** (owner-role + permissive-unset policy —
  see `docs/RLS.md`) until the ops steps there are done.

## Documentation

- `docs/ROADMAP.md` — what's delivered and what's next.
- `docs/DEPLOY.md` — live-demo runbook (Vercel web + serverless API + Neon).
- `docs/GITHUB.md` — repository metadata, pre-publish checklist and the
  v0.5.0 release-notes draft.

## Construction and role of AI

NEXORA was developed with substantial AI assistance. The project owner
defines the product direction, chooses and approves features, tests the
deployed demo, and makes the release and deployment decisions. AI tools
generated and refactored much of the code; changes are checked with the
automated test suites and manual verification described above before a
release is published. This repository should therefore be read as an
AI-assisted build directed and validated by its owner, not as code written
entirely by hand.

Payroll figures are an LF2025-style approximation (see Honest limits):
they are not validated by a payroll expert or accountant, and no official
source text is reproduced in this repository. Verify against current
official texts before any real use.

## License

[MIT](LICENSE) © 2026 El Houssaine Benadou.
