-- NEXORA v0.6.0 item 4: PostgreSQL Row-Level Security, second
-- isolation layer under the application-level tenant filters.
--
-- HONEST ENFORCEMENT STATE: policies are created and RLS is enabled,
-- BUT (a) the table OWNER bypasses RLS unless FORCE is set, and the
-- app currently connects as owner on Neon/Vercel, and (b) the policy
-- is permissive when app.current_org_id is unset/empty so existing
-- pooled/serverless paths do not break. Enforcement therefore only
-- bites when BOTH: the app connects as a NON-OWNER role AND the
-- request runs inside a transaction that sets
--   SELECT set_config('app.current_org_id', '<orgId>', true);
-- (PrismaService.withOrganization does exactly this.) See
-- docs/RLS.md for the exact remaining ops steps. Do not claim RLS
-- is enforced in the current demo deployment.

ALTER TABLE "Category" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Category"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Product" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Product"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "StockMovement" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "StockMovement"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Customer" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Customer"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "SalesOrder" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "SalesOrder"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Warehouse" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Warehouse"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "StockLevel" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "StockLevel"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Supplier" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Supplier"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "PurchaseOrder" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "PurchaseOrder"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Invoice" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Invoice"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "InvoiceCounter" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "InvoiceCounter"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Notification" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Notification"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "AuditEvent" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "AuditEvent"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "DeliveryNote" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "DeliveryNote"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "DeliveryNoteCounter" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "DeliveryNoteCounter"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Lot" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Lot"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Expense" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Expense"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "PurchaseReceipt" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "PurchaseReceipt"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "CustomerReturn" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "CustomerReturn"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "CustomerReturnCounter" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "CustomerReturnCounter"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "PromoCode" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "PromoCode"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Employee" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Employee"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Attendance" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Attendance"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "LeaveRequest" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "LeaveRequest"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "PayrollRun" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "PayrollRun"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "EmployeeDocument" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "EmployeeDocument"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Membership" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Membership"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "organizationId" = current_setting('app.current_org_id', true));
ALTER TABLE "Organization" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Organization"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "id" = current_setting('app.current_org_id', true))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR "id" = current_setting('app.current_org_id', true));
