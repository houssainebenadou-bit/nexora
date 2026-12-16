# Row-Level Security (RLS) — state and activation runbook

NEXORA's tenant isolation is enforced **in the application**: every
query is scoped by the caller's `organizationId` (loaded from the
Membership row, never trusted from the token alone). PostgreSQL RLS
(migration `20261216151000_rls`) is a **second layer** underneath it,
so that a future missing `where: { organizationId }` cannot silently
leak another organization's rows.

## Honest current state — RLS is NOT yet enforcing

Do not claim otherwise in docs, CVs or sales material. Two reasons:

1. **The app connects as the table owner.** PostgreSQL table owners
   bypass RLS unless `FORCE ROW LEVEL SECURITY` is set. On Neon/Vercel
   the API's `DATABASE_URL` role owns the tables, so policies are
   currently inert for the app's own queries.
2. **The policy is permissive when the org GUC is unset.** Each
   `tenant_isolation` policy reads, in effect:
   `organizationId = current_setting('app.current_org_id', true)
    OR that setting is unset/empty`.
   This was deliberate: existing pooled/serverless code paths that do
   not open a scoped transaction must not break. It also means any
   query that forgets to set the GUC sees everything (subject to the
   app-level filters).

Enforcement therefore only bites when **both** are true: the app
connects as a **non-owner role**, and the request runs inside
`PrismaService.withOrganization(orgId, tx => …)`, which sets the
transaction-local GUC:

```sql
SELECT set_config('app.current_org_id', '<orgId>', true);
```

## What the migration covers

RLS enabled + `tenant_isolation` policy on every table that carries
`organizationId` (Category, Product, StockMovement, Customer,
SalesOrder, Warehouse, StockLevel, Supplier, PurchaseOrder, Invoice,
InvoiceCounter, Notification, AuditEvent, DeliveryNote(+Counter),
Lot, Expense, PurchaseReceipt, CustomerReturn(+Counter), PromoCode,
Employee, Attendance, LeaveRequest, PayrollRun, EmployeeDocument,
Membership) plus `Organization` itself (policy on `id`).

Not covered, deliberately or by structure:

- **Child line tables without `organizationId`** — `SalesOrderItem`,
  `PurchaseOrderItem`, `CustomerReturnItem`, `Payslip`. They are only
  reachable through their RLS-protected parent in app code, but a raw
  query against them is not policy-checked. Adding `organizationId`
  to them (or policies via `EXISTS` on the parent) is the follow-up
  before calling RLS complete.
- **Identity/infra tables** — `User`, `RefreshToken`, `AuthToken`,
  `AiRateLimit`, `AuthRateLimit`. Auth flows legitimately run before
  an organization context exists.

## App-side helper (already in code)

```ts
// apps/api/src/prisma/prisma.service.ts
await prisma.withOrganization(auth.organizationId, async (tx) => {
  // ALL queries must use tx, never the outer prisma client.
  return tx.product.findMany({ where: { organizationId: auth.organizationId } });
});
```

- Opens `$transaction`, issues the `set_config(..., true)` above with
  the org id as a **bound parameter**, then runs the callback.
- Transaction-local (`true`) ⇒ the GUC dies with the transaction and
  cannot leak across pooled connections (PgBouncer transaction mode
  included).
- Keep the explicit `organizationId` filters anyway: RLS is the
  safety net, not the primary mechanism, and it keeps queries correct
  on paths that do not use the helper yet.
- **Adoption status:** the helper exists and is unit-tested
  (`prisma.service.spec.ts` asserts the exact SQL + binding). Existing
  services have **not** been migrated onto it yet — that is a
  per-service change each owner must make and test, because wrapping
  a service in a transaction changes its atomicity/locking behaviour.

## Activation runbook (ops, in order)

Do this on a staging database first. Steps 1–3 are the enforcement
switch; step 4 is optional hardening.

### 1. Create a non-owner application role

Run as the current owner (Neon SQL editor / `psql "$DIRECT_URL"`).
Pick a strong password; it goes only into the deployment env.

```sql
CREATE ROLE nexora_app LOGIN PASSWORD '<strong-random-password>';
GRANT USAGE ON SCHEMA public TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON ALL TABLES IN SCHEMA public TO nexora_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO nexora_app;
-- Future tables created by migrations (run as owner) get the same:
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nexora_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO nexora_app;
```

No `BYPASSRLS`, no ownership, no DDL rights for `nexora_app`.
Migrations and seeds keep running as the **owner** via `DIRECT_URL`;
only the runtime `DATABASE_URL` switches role. (On Neon, create the
role in the dashboard or SQL editor; the pooled host works the same
with the new role's credentials.)

### 2. Point the runtime at the new role

- Set the API's `DATABASE_URL` to the pooled URL with `nexora_app`
  credentials (keep `pgbouncer=true`).
- Leave `DIRECT_URL` as the owner (migrations/seed only).
- Redeploy and smoke-test: login, dashboard, create a product/order.
  Anything failing with `permission denied` is a missing grant —
  fix the grant, do not re-add ownership.

### 3. Verify enforcement actually bites

As `nexora_app` (psql with the runtime URL, or `SET ROLE nexora_app`
as owner for a quick check):

```sql
-- With an org set: only that org's rows.
BEGIN;
SELECT set_config('app.current_org_id', '<org-A-id>', true);
SELECT count(*) FROM "Product";            -- org A only
SELECT count(*) FROM "Product"
 WHERE "organizationId" <> '<org-A-id>';   -- must be 0
COMMIT;

-- Cross-tenant write must be rejected by WITH CHECK:
BEGIN;
SELECT set_config('app.current_org_id', '<org-A-id>', true);
UPDATE "Product" SET name = name
 WHERE "organizationId" = '<org-B-id>';    -- affects 0 rows
ROLLBACK;
```

Also confirm the app role is not exempt:

```sql
SELECT rolname, rolsuper, rolbypassrls FROM pg_roles
 WHERE rolname = 'nexora_app';             -- both false
SELECT relname, relrowsecurity, relforcerowsecurity
  FROM pg_class WHERE relname = 'Product'; -- t / f (until step 4)
```

### 4. Optional hardening (after services adopt `withOrganization`)

- **Close the permissive-unset hole:** replace each policy's
  `OR setting is empty` branch so an unset GUC sees **nothing**.
  Only safe once every tenant-data code path runs inside
  `withOrganization` (auth/identity tables stay exempt by design).
  Until then this would break unscoped paths — that breakage is the
  point, but schedule it, don't discover it in production.
- **`FORCE ROW LEVEL SECURITY`** on tenant tables so even the owner
  role is policy-checked. Consider it once migrations/seed/backup
  tooling are proven to work under it (seed inserts across orgs and
  would need the GUC set per org, or a deliberate bypass role).
  With a non-owner runtime role (step 1) FORCE is defence-in-depth,
  not a requirement.

## Rollback

Point `DATABASE_URL` back at the owner role and redeploy: policies
become inert again, app-level filters keep isolation. Dropping the
policies is unnecessary; if ever needed, it is a new migration
(`DROP POLICY tenant_isolation ON …; ALTER TABLE … DISABLE ROW LEVEL
SECURITY;`), never an edit to the applied migration.
