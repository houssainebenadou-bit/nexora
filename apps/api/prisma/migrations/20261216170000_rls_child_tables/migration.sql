-- NEXORA: Row-Level Security for the child line tables that carry no
-- organizationId of their own (follow-up noted in docs/RLS.md):
--   SalesOrderItem     -> parent SalesOrder     (orderId)
--   PurchaseOrderItem  -> parent PurchaseOrder  (purchaseOrderId)
--   CustomerReturnItem -> parent CustomerReturn (returnId)
--   Payslip            -> parent PayrollRun     (payrollRunId)
--
-- Each policy resolves tenancy through EXISTS on the parent row,
-- whose organizationId must equal the transaction-local
-- app.current_org_id GUC set by PrismaService.withOrganization.
-- The parent tables already have RLS enabled + forced
-- (20261216151000_rls + 20261216160000_rls_force), so the EXISTS
-- subquery is itself policy-checked: with a GUC set, a parent from
-- another organization is invisible and the child row is rejected /
-- hidden. FORCE is set here too so the owner connection the app
-- uses is policy-checked, matching the parent tables.
--
-- Same honest caveat as the parent policies: the permissive-unset
-- branch (GUC unset/empty) keeps deliberately unscoped paths working
-- (demo seed, backup import internals, identity paths). Those rely
-- on app-level checks, not RLS. See docs/RLS.md.
--
-- Rollback is a new migration:
--   DROP POLICY "tenant_isolation" ON "<child>";
--   ALTER TABLE "<child>" DISABLE ROW LEVEL SECURITY;  (per table)

ALTER TABLE "SalesOrderItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SalesOrderItem" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "SalesOrderItem"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR EXISTS (SELECT 1 FROM "SalesOrder" parent
                    WHERE parent."id" = "SalesOrderItem"."orderId"
                      AND parent."organizationId" = current_setting('app.current_org_id', true)))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR EXISTS (SELECT 1 FROM "SalesOrder" parent
                    WHERE parent."id" = "SalesOrderItem"."orderId"
                      AND parent."organizationId" = current_setting('app.current_org_id', true)));

ALTER TABLE "PurchaseOrderItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PurchaseOrderItem" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "PurchaseOrderItem"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR EXISTS (SELECT 1 FROM "PurchaseOrder" parent
                    WHERE parent."id" = "PurchaseOrderItem"."purchaseOrderId"
                      AND parent."organizationId" = current_setting('app.current_org_id', true)))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR EXISTS (SELECT 1 FROM "PurchaseOrder" parent
                    WHERE parent."id" = "PurchaseOrderItem"."purchaseOrderId"
                      AND parent."organizationId" = current_setting('app.current_org_id', true)));

ALTER TABLE "CustomerReturnItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CustomerReturnItem" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "CustomerReturnItem"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR EXISTS (SELECT 1 FROM "CustomerReturn" parent
                    WHERE parent."id" = "CustomerReturnItem"."returnId"
                      AND parent."organizationId" = current_setting('app.current_org_id', true)))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR EXISTS (SELECT 1 FROM "CustomerReturn" parent
                    WHERE parent."id" = "CustomerReturnItem"."returnId"
                      AND parent."organizationId" = current_setting('app.current_org_id', true)));

ALTER TABLE "Payslip" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Payslip" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "Payslip"
  USING (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR EXISTS (SELECT 1 FROM "PayrollRun" parent
                    WHERE parent."id" = "Payslip"."payrollRunId"
                      AND parent."organizationId" = current_setting('app.current_org_id', true)))
  WITH CHECK (COALESCE(current_setting('app.current_org_id', true), '') = ''
         OR EXISTS (SELECT 1 FROM "PayrollRun" parent
                    WHERE parent."id" = "Payslip"."payrollRunId"
                      AND parent."organizationId" = current_setting('app.current_org_id', true)));
