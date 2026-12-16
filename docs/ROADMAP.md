# NEXORA Roadmap

## Milestone 0 — Runnable foundation ✅ delivered

- Web dashboard, product list/search/create, atomic stock movements with a
  movement ledger, database-aware health check, restricted CORS.
- PostgreSQL schema with committed Prisma migrations, idempotent demo seed.
- Docker Compose stack, lockfiles, unit tests and CI for all three apps.

## Milestone 1 — Identity and tenant security ✅ delivered (v0.2.0)

- Authentication: registration/login, short-lived access token, rotating
  refresh token delivered as an httpOnly cookie, scrypt password hashing.
- Organizations and memberships; every user works inside an organization.
- Roles and permissions (RBAC) enforced server-side on every route.
- Tenant isolation: every query is scoped to the caller's organization;
  cross-tenant ids are indistinguishable from missing records.
- Demo organization/user seeded only when `SEED_DEMO=true`.

Password reset and email verification delivered in v0.6.0 (SMTP env).

## Milestone 2 — Inventory & commercial operations ✅ delivered (v0.2.0)

- Inventory: categories, reorder levels, product archiving, low-stock
  visibility, atomic stock movements.
- Customers (CRM basics) and sales orders with an order lifecycle;
  confirming an order deducts stock atomically and idempotently, so a
  retried request never double-decrements.
- CSV import/export for products and customers.
- Dashboard charts over live data; FR/EN dark UI (French by default).

## Milestone 3 — AI copilot ✅ delivered (v0.2.0)

- Optional Gemini-backed copilot: the API builds a tenant-scoped summary,
  the FastAPI service answers only from that summary, in the UI language.
- Honest degradation: no `GEMINI_API_KEY` → `not_configured`; provider
  failure → `unavailable`. No fabricated answers, no arbitrary SQL, the key
  never reaches the browser.
- Internal shared-secret auth between API and AI service, rate-limited at
  the API.

## Milestone 4 — Operations depth ✅ delivered (v0.3.0)

- **Moroccan invoicing**: sequential FAC-YYYY-NNNN numbering, per-line
  HT/TVA/TTC at Moroccan TVA rates, legal snapshots (ICE/IF/RC), PDF
  download, paid/cancelled lifecycle, overdue tracking.
- **Procurement**: suppliers, purchase orders with four-eyes approval,
  partial/full receiving into warehouses, weighted-average cost updates.
- **Multi-warehouse**: per-warehouse stock levels (product total = sum of
  levels), transfers, stock counts with variance preview/apply.
- **Smart alerts**: deduplicated low-stock / dormant-product / sales-drop /
  overdue-invoice notifications with auto-resolution.
- **Cost & margin**: product cost price, order cost snapshots, margin
  reporting by period/customer/category with CSV export.
- **Audit log**: append-only, admin-visible, filterable.
- **Full backup**: versioned whole-organization JSON export and import into
  a new organization with remapped IDs (no credentials exported).
- **Installable PWA**: manifest, icons, service worker (API network-only),
  offline fallback, install prompt.

## Milestone 5 — Commercial completeness ✅ delivered (v0.4.0)

- **Delivery notes**: sequential BL-YYYY-NNNN, prepared/delivered/cancelled
  lifecycle, FR/EN PDF without prices.
- **Lots & expiry**: per-product lot tracking with FEFO consumption,
  expired-stock sale blocking, expiring/expired alerts, lot quantities
  reconciled with warehouse levels in every stock path.
- **Expenses & treasury**: expense categories/payment methods, treasury
  summary with documented definitions (net profit, cash-flow estimate).
- **Live-demo preparation**: Vercel serverless API entry, Neon pooled/direct
  URLs, cross-site refresh cookie, AI direct mode, docs/DEPLOY.md runbook.

## Milestone 6 — Returns, customer 360, offline, AI copilot ✅ delivered (v0.5.0)

- **Customer returns**: RET-YYYY-NNNN credit notes (avoir) with FR/EN PDF,
  resellable/damaged handling, proportional lot restoration, derived
  invoice credit balance, margin/treasury/dashboard netting.
- **Customer 360**: per-customer history, outstanding/overdue debt net of
  return credits, editable internal notes, merged timeline.
- **Full offline mode**: IndexedDB catalogue/customer cache, queued order
  creation with idempotency keys and stock movements, pending-sync UI,
  conflict surfacing, auto-sync on reconnect. Tokens never cached.
- **Expanded AI copilot**: deterministic tenant-scoped data tools
  (sales, margin, treasury, debts, reorder, forecast, returns, expiring
  lots, dormant products) with grounded Gemini synthesis in FR/EN/Darija,
  figure chips and suggested questions; relay parity.

## Milestone 7 — Security, HR, discounts, hardening ✅ delivered (v0.6.0)

- **Account completeness**: password reset + email verification
  (single-use hashed tokens, SMTP mailer, honest unconfigured state),
  DB-backed auth rate limiting shared across instances, account data
  export/delete with sole-owner protections.
- **HR & payroll**: employees, attendance, leave, Moroccan payroll
  (CNSS/AMO/IR LF2025-style) with payslip PDFs, employee documents.
- **Discounts**: promo codes + customer pricing, TVA-correct,
  netted through invoices/returns/margin/treasury.
- **Hardening**: structured logs + request IDs, token-guarded metrics,
  k6 load tests, Dependabot + CI npm audit, pg_dump backup scripts +
  scheduled workflow template, RLS policies as second isolation layer
  (enforcement steps in docs/RLS.md — not yet enforcing on the demo).

## Milestone 8 — Hardening & organization (v0.7.0, local — not yet deployed)

Prepared and verified locally only; not pushed, not deployed, and
its new migrations (`20261216170000_rls_child_tables`,
`20261216170100_idempotency_and_ai_usage`) have not been applied to
any production/demo database — deploying v0.7.0 requires
`prisma migrate deploy` against the target database.

- RLS policies (enabled + forced) extended to the child line tables
  (`SalesOrderItem`, `PurchaseOrderItem`, `CustomerReturnItem`,
  `Payslip`) via parent-row tenancy; unscoped identity/seed paths
  still rely on the permissive-unset branch (`docs/RLS.md`).
- Finer-grained server-side permissions (HR/finance visibility,
  VIEWER redaction).
- Mandatory email verification before any session is issued.
- AI privacy (pseudonymised customers, no contact fields, content
  never audit-logged) and DB-backed AI usage limits (per user /
  per organization per minute, global daily cap).
- Offline browser data wiped on logout; bounded pagination on list
  endpoints.
- Frontend Vitest suite (37 tests) next to the API's 407 Jest tests.
- Oversized API files split; `apps/api/src/modules/` reorganized
  into per-feature folders (file names unchanged).

## Next — remaining work

### Operations modules

- **Finance depth**: payment tracking beyond invoice paid flag, bank
  reconciliation.

### Intelligence

- **Forecasting depth**: confidence reporting for demand/reorder forecasts,
  evaluated against real movement history before being trusted.
- Tenant-scoped document ingestion/retrieval for the copilot, with
  source-grounded answers and human approval for any write action.

### Account & platform completeness

- Configure a real SMTP provider on the live demo (flows exist).
- Enforce RLS: non-owner DB role + per-transaction
  `app.current_org_id` adoption across services (docs/RLS.md).

### Production hardening

- PostgreSQL backup/restore drills against a real database (scripts and
  workflow exist; drills do not).
- Tracing/alerts on top of structured logs + metrics.
- Concurrency tests against a real database (k6 script exists;
  cross-tenant denial and concurrent stock changes still to run).
- Staging/production environments, deployment runbooks, threat model and
  security review.
