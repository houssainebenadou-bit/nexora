# Row-Level Security (RLS) — state and activation runbook

NEXORA's tenant isolation is enforced **in the application**: every
query is scoped by the caller's `organizationId` (loaded from the
Membership row, never trusted from the token alone). PostgreSQL RLS
(migrations `20261216151000_rls` + `20261216160000_rls_force` +
`20261216170000_rls_child_tables`) is a
**second layer** underneath it,
so that a future missing `where: { organizationId }` cannot silently
leak another organization's rows.

## Honest current state — enforcing on scoped paths (v0.6.3)

Migration `20261216160000_rls_force` runs
`FORCE ROW LEVEL SECURITY` on all 28 tenant tables, so the table
**owner** role is policy-checked too. That matters because the app
connects as owner on Neon/Vercel and `DATABASE_URL` is
integration-managed: FORCE makes enforcement bite with no role or
env surgery. Combined with the v0.6.3 `withOrganization` adoption
across tenant-data services, **every scoped tenant-data path is now
genuinely policy-enforced**: inside
`PrismaService.withOrganization(orgId, tx => …)` the transaction sets

```sql
SELECT set_config('app.current_org_id', '<orgId>', true);
```

and PostgreSQL itself rejects/ hides other organizations' rows, even
for the owner connection, even if an app-level filter is ever
forgotten.

What is still **not** enforced — do not over-claim:

- **Unscoped paths stay permissive.** The `tenant_isolation` policy
  still has its permissive-unset branch
  (`organizationId = current_setting('app.current_org_id', true)
   OR that setting is unset/empty`), deliberately: the demo seed,
  auth register/login/refresh/forgot/reset/verify, account
  export/delete and global slug lookups run without an org GUC and
  would break without it. Those paths rely on app-level checks, not
  on RLS. Removing the branch needs a bypass role or a per-org
  redesign of the identity paths first (see hardening below).
- **Child line tables** without `organizationId` are covered since
  migration `20261216170000_rls_child_tables` via `EXISTS` policies
  on their parent (see coverage section).
- A **non-owner runtime role** is no longer required for
  enforcement; it remains optional defence-in-depth (least
  privilege: no DDL, no ownership) — runbook below.

Seed/backup/migration safety under FORCE, checked in v0.6.3: the
demo seed inserts unscoped (GUC unset ⇒ permissive branch, works as
owner via `DIRECT_URL`); backup **import** runs scoped to the
pre-generated new organization id, so all its inserts — including
the `Organization` row, whose `id` equals the GUC — pass
`WITH CHECK`; migrations are DDL and unaffected by RLS.

## What the migration covers

RLS enabled + **forced** + `tenant_isolation` policy on every table
that carries
`organizationId` (Category, Product, StockMovement, Customer,
SalesOrder, Warehouse, StockLevel, Supplier, PurchaseOrder, Invoice,
InvoiceCounter, Notification, AuditEvent, DeliveryNote(+Counter),
Lot, Expense, PurchaseReceipt, CustomerReturn(+Counter), PromoCode,
Employee, Attendance, LeaveRequest, PayrollRun, EmployeeDocument,
Membership) plus `Organization` itself (policy on `id`).

Not covered, deliberately or by structure:

- **Child line tables without `organizationId`** — `SalesOrderItem`
  (parent `SalesOrder`), `PurchaseOrderItem` (parent
  `PurchaseOrder`), `CustomerReturnItem` (parent `CustomerReturn`)
  and `Payslip` (parent `PayrollRun`) are covered by migration
  `20261216170000_rls_child_tables`: RLS enabled + forced with a
  `tenant_isolation` policy that resolves tenancy through
  `EXISTS (SELECT 1 FROM <parent> WHERE parent.id = child.<fk>
  AND parent."organizationId" = current_setting('app.current_org_id', true))`,
  with the same permissive-unset branch as the parent policies. The
  parent subquery is itself policy-checked, so a cross-tenant parent
  is invisible and the child row is hidden/rejected.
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
  safety net, not the primary mechanism.
- Options (`isolationLevel`, `maxWait`, `timeout`) are forwarded to
  the interactive transaction: Serializable paths (invoice /
  delivery-note / return creation) keep their isolation — the GUC is
  set inside that same transaction, there is no double wrap — and
  long paths (backup, CSV import, payroll, AI gathering) pass a
  larger timeout than Prisma's 5s default. Never nest
  `withOrganization`/`$transaction` inside the callback: with
  `connection_limit=1` pooling the inner transaction would wait on
  the connection the outer one holds. Cross-service calls pass the
  existing `tx` down instead (dashboard→alerts, AI→dashboard/tools).
- **Adoption status (v0.6.3): adopted across tenant-data services.**
  Every tenant-data query path in `apps/api` now runs inside
  `withOrganization` with the caller's organizationId: products,
  categories, customers (incl. 360), suppliers, warehouses, stock
  transfer/counts, orders (idempotency replay + promo claim inside),
  invoices, delivery notes, returns, purchases, promos, dashboard,
  alerts, reports, expenses/treasury, HR/payroll/documents, members
  + organization settings, audit list, AI copilot data gathering
  (provider HTTP call stays outside the transaction), backup export,
  and the auth guard's membership lookup (scoped by the token's org
  claim). Audit rows are written with the caller's `tx` (atomic with
  the mutation); `recordFor`/`recordScoped` self-scope when no tx is
  passed. Backup **import** runs scoped to the pre-generated *new*
  organization id so its inserts pass `WITH CHECK`.
- **Deliberately unscoped (identity/global paths):** auth
  register/login/refresh/forgot/reset/verify and `membershipsOf`
  (cross-organization by nature, run before an org context exists),
  account export/delete (the user's own data across *all* their
  organizations; delete purges sole-member orgs), global slug
  uniqueness lookups (register + backup import), rate-limit tables,
  health `SELECT 1`, and the demo seed (runs as owner via
  `DIRECT_URL`). These rely on the permissive-unset policy branch:
  **step 4 hardening (removing that branch) would break them** and
  needs either a bypass role for identity paths or a redesign
  (e.g. pre-generated org id on register, per-org loops on account
  export/delete) first. Do not remove the branch until that is done.
- Behaviour changes from wrapping, accepted: a failed audit INSERT
  now rolls back its mutation (previously post-commit best-effort);
  DB errors inside best-effort paths (alerts evaluation, dashboard
  extras) poison the surrounding transaction instead of degrading;
  unique-race recovery re-reads inside a transaction cannot recover
  on Postgres (aborted tx) in rare concurrent-first-use races.

## Activation runbook (ops, in order)

Enforcement on scoped paths needs **no ops step** anymore: it
arrives with migration `20261216160000_rls_force` (FORCE) plus the
v0.6.3 `withOrganization` adoption, on the existing owner
connection. The runbook below is now **optional defence-in-depth**
(non-owner least-privilege role) plus verification queries. Do it on
a staging database first if you do it.

### 1. (Optional) Create a non-owner application role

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

### 2. (Optional) Point the runtime at the new role

- Set the API's `DATABASE_URL` to the pooled URL with `nexora_app`
  credentials (keep `pgbouncer=true`).
- Leave `DIRECT_URL` as the owner (migrations/seed only).
- Redeploy and smoke-test: login, dashboard, create a product/order.
  Anything failing with `permission denied` is a missing grant —
  fix the grant, do not re-add ownership.

### 3. Verify enforcement actually bites

Works as the current owner connection too (FORCE), or as
`nexora_app` if step 1–2 were done:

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

Also confirm FORCE is on (and, if the optional role exists, that it
is not exempt):

```sql
SELECT relname, relrowsecurity, relforcerowsecurity
  FROM pg_class WHERE relname = 'Product'; -- t / t (since v0.6.3)
SELECT rolname, rolsuper, rolbypassrls FROM pg_roles
 WHERE rolname = 'nexora_app';             -- both false, if created
```

### 4. Optional hardening (services adopted in v0.6.3; identity paths remain)

- **Close the permissive-unset hole:** replace each policy's
  `OR setting is empty` branch so an unset GUC sees **nothing**.
  Tenant-data paths adopted `withOrganization` in v0.6.3, but the
  deliberately unscoped identity/global paths listed above (auth,
  account export/delete, slug lookups) still depend on the
  permissive branch. Only safe after those get a bypass role or a
  per-org redesign — schedule it, don't discover it in production.
- ~~**`FORCE ROW LEVEL SECURITY`**~~ — **done in v0.6.3**
  (migration `20261216160000_rls_force`, all 28 tenant tables).
  Seed/backup safety under FORCE was checked before shipping: seed
  is unscoped (permissive-unset), backup import is scoped to the new
  org id. A non-owner runtime role (steps 1–2) is now purely
  least-privilege defence-in-depth.

## Rollback

FORCE rollback is a new migration (never edit applied ones):

```sql
ALTER TABLE "<each of the 28 tenant tables>"
  NO FORCE ROW LEVEL SECURITY;
```

That returns to owner-bypass (policies inert for the app's owner
connection, app-level filters keep isolation); scoped paths are
unaffected functionally. If the optional non-owner role was adopted,
pointing `DATABASE_URL` back at the owner and redeploying also
works. Dropping the policies entirely, if ever needed, is likewise
a new migration (`DROP POLICY tenant_isolation ON …; ALTER TABLE …
DISABLE ROW LEVEL SECURITY;`).
