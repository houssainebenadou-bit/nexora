-- NEXORA v0.6.3: FORCE ROW LEVEL SECURITY on the 28 tenant tables
-- that already have RLS enabled + the tenant_isolation policy
-- (migration 20261216151000_rls).
--
-- Why: the app connects as the table OWNER on Neon/Vercel and
-- DATABASE_URL is integration-managed, so switching the runtime to
-- a non-owner role would mean env surgery on a managed variable.
-- FORCE makes the owner role policy-checked too, so every scoped
-- PrismaService.withOrganization path (adopted across tenant-data
-- services in v0.6.3) is genuinely policy-enforced with no role or
-- env change.
--
-- Safety: the tenant_isolation policy is still permissive when
-- app.current_org_id is unset/empty, so deliberately unscoped paths
-- keep working unchanged: demo seed (owner via DIRECT_URL),
-- auth register/login/refresh/forgot/reset/verify, account
-- export/delete, and global slug lookups. Backup import runs scoped
-- to the pre-generated new organization id, so its inserts
-- (including the Organization row itself, id = GUC) pass WITH CHECK.
-- Migrations are DDL and unaffected by RLS.
--
-- Honest remaining gap: unscoped paths are NOT policy-enforced
-- (permissive-unset branch). Removing that branch needs a bypass
-- role or per-org redesign of the identity paths first; a non-owner
-- runtime role remains optional defence-in-depth. See docs/RLS.md.
--
-- Rollback is a new migration:
--   ALTER TABLE "<t>" NO FORCE ROW LEVEL SECURITY;  (per table)

ALTER TABLE "Category" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Product" FORCE ROW LEVEL SECURITY;
ALTER TABLE "StockMovement" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Customer" FORCE ROW LEVEL SECURITY;
ALTER TABLE "SalesOrder" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Warehouse" FORCE ROW LEVEL SECURITY;
ALTER TABLE "StockLevel" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Supplier" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PurchaseOrder" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Invoice" FORCE ROW LEVEL SECURITY;
ALTER TABLE "InvoiceCounter" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Notification" FORCE ROW LEVEL SECURITY;
ALTER TABLE "AuditEvent" FORCE ROW LEVEL SECURITY;
ALTER TABLE "DeliveryNote" FORCE ROW LEVEL SECURITY;
ALTER TABLE "DeliveryNoteCounter" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Lot" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Expense" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PurchaseReceipt" FORCE ROW LEVEL SECURITY;
ALTER TABLE "CustomerReturn" FORCE ROW LEVEL SECURITY;
ALTER TABLE "CustomerReturnCounter" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PromoCode" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Employee" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Attendance" FORCE ROW LEVEL SECURITY;
ALTER TABLE "LeaveRequest" FORCE ROW LEVEL SECURITY;
ALTER TABLE "PayrollRun" FORCE ROW LEVEL SECURITY;
ALTER TABLE "EmployeeDocument" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Membership" FORCE ROW LEVEL SECURITY;
ALTER TABLE "Organization" FORCE ROW LEVEL SECURITY;
