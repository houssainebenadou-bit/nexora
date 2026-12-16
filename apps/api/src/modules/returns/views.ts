/** Customer-return serialisation views (split from returns.service.ts). */
import { Role, canSeeFinance, customerSnapshotForRole, moneyNumber, moneyString } from '../common/common';

export const centsOf = (value: unknown) => Math.round(moneyNumber(value) * 100);
export const moneyOfCents = (cents: number) => (cents / 100).toFixed(2);

export interface ReturnLineView {
  id: unknown;
  orderItemId: unknown;
  productId: unknown;
  productName: unknown;
  sku: unknown;
  condition: unknown;
  quantity: unknown;
  unitPrice: string;
  costPrice: string | null;
  taxRate: unknown;
  lineHt: string;
  lineTva: string;
  lineTtc: string;
  lotAllocations: unknown;
}

export interface InvoiceCreditView {
  invoiceId: string;
  invoiceNumber: string;
  invoiceStatus: string;
  invoiceTotalTtc: string;
  /** This return's credit (0.00 once cancelled). */
  creditAmountTtc: string;
  /** Sum of all CONFIRMED returns against the order. */
  totalCreditsTtc: string;
  /** max(0, invoiceTotalTtc - totalCreditsTtc). */
  remainingBalanceTtc: string;
  /** max(0, totalCreditsTtc - invoiceTotalTtc): refund still owed. */
  excessCreditTtc: string;
}

/** Serialise a customer return; money fields are 2-decimal strings. */
export function customerReturnView(
  row: Record<string, unknown>,
  credit: InvoiceCreditView | null = null,
  role?: Role,
) {
  const items = (row.items as Record<string, unknown>[] | undefined) ?? [];
  return {
    id: row.id,
    organizationId: row.organizationId,
    orderId: row.orderId,
    // Derived: the order's active invoice when one exists, else the
    // invoice linked at creation (possibly since cancelled).
    invoiceId: credit?.invoiceId ?? row.invoiceId ?? null,
    invoiceNumber: credit?.invoiceNumber ?? null,
    customerId: row.customerId,
    customerName: row.customerName,
    warehouseId: row.warehouseId ?? null,
    warehouseName: row.warehouseName ?? null,
    number: row.number,
    status: row.status,
    reason: row.reason ?? null,
    subtotalHt: moneyString(row.subtotalHt),
    totalTva: moneyString(row.totalTva),
    totalTtc: moneyString(row.totalTtc),
    items: items.map(
      (item): ReturnLineView => ({
        id: item.id,
        orderItemId: item.orderItemId ?? null,
        productId: item.productId,
        productName: item.productName,
        sku: item.sku,
        condition: item.condition ?? 'RESELLABLE',
        quantity: item.quantity,
        unitPrice: moneyString(item.unitPrice),
        // VIEWER: line cost redacted (margin must not be derivable).
        costPrice: canSeeFinance(role)
          ? moneyString(item.costPrice ?? 0)
          : null,
        taxRate: item.taxRate ?? 20,
        lineHt: moneyString(item.lineHt),
        lineTva: moneyString(item.lineTva),
        lineTtc: moneyString(item.lineTtc),
        lotAllocations: item.lotAllocations ?? null,
      }),
    ),
    credit,
    // VIEWER: the snapshot carries customer contact data — keep only
    // the display name.
    customerSnapshot: customerSnapshotForRole(
      row.customerSnapshot,
      role,
      row.customerName,
    ),
    orgSnapshot: row.orgSnapshot,
    createdById: row.createdById,
    confirmedAt: row.confirmedAt ?? row.createdAt,
    cancelledAt: row.cancelledAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? row.createdAt,
  };
}
