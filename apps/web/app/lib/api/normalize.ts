/** Defensive normalizers: raw API payloads -> typed domain objects. */
import { num } from "../format";
import type {
  Product,
  StockMovement,
  Customer,
  PromoCode,
  Order,
  DashboardSummary,
  AiFigure,
  AiAnswer,
  Warehouse,
  Supplier,
  PurchaseOrderStatus,
  PurchaseOrder,
  InvoiceStatus,
  Invoice,
  DeliveryNote,
  ExpenseCategory,
  Expense,
  AppNotification,
  MarginRow,
  OrgSettings,
  CustomerReturn,
  Customer360EventType,
  Customer360,
} from "./types";

/* ------------------------------------------------------- payload normalizers */

export type Raw = Record<string, unknown>;

export function normProduct(p: Raw): Product {
  const cat = p.category as { id: string; name: string } | null | undefined;
  return {
    id: String(p.id),
    name: String(p.name ?? ""),
    sku: String(p.sku ?? ""),
    unitPrice: num(p.unitPrice as string | number),
    costPrice: num(p.costPrice as string | number),
    taxRate: num(p.taxRate as string | number),
    stock: num(p.stock as string | number),
    stockLevels: (Array.isArray(p.stockLevels) ? (p.stockLevels as Raw[]) : []).map((l) => ({
      warehouseId: String(l.warehouseId ?? l.id ?? ""),
      warehouseName: String(l.warehouseName ?? l.name ?? ""),
      quantity: num(l.quantity as string | number),
    })),
    reorderLevel: num(p.reorderLevel as string | number),
    categoryId: (p.categoryId as string | null) ?? cat?.id ?? null,
    category: cat ? { id: String(cat.id), name: String(cat.name) } : null,
    trackLots: Boolean(p.trackLots),
    archivedAt: (p.archivedAt as string | null) ?? null,
    createdAt: String(p.createdAt ?? ""),
  };
}

export function normPromo(pr: Raw): PromoCode {
  return {
    id: String(pr.id),
    code: String(pr.code ?? ""),
    type: pr.type === "FIXED" ? "FIXED" : "PERCENT",
    value: num(pr.value as string | number),
    minSubtotalHt:
      pr.minSubtotalHt === null || pr.minSubtotalHt === undefined
        ? null
        : num(pr.minSubtotalHt as string | number),
    maxUses:
      pr.maxUses === null || pr.maxUses === undefined
        ? null
        : num(pr.maxUses as string | number),
    usedCount: num(pr.usedCount as string | number),
    validFrom: (pr.validFrom as string | null) ?? null,
    validUntil: (pr.validUntil as string | null) ?? null,
    active: Boolean(pr.active),
    customerId: (pr.customerId as string | null) ?? null,
    createdAt: String(pr.createdAt ?? ""),
    updatedAt: String(pr.updatedAt ?? ""),
  };
}

export function normCustomer(c: Raw): Customer {
  return {
    id: String(c.id),
    name: String(c.name ?? ""),
    email: (c.email as string | null) ?? null,
    phone: (c.phone as string | null) ?? null,
    address: (c.address as string | null) ?? null,
    orderCount: num(c.orderCount as string | number),
    totalSpent: num(c.totalSpent as string | number),
    discountPercent: num(c.discountPercent as string | number),
    archivedAt: (c.archivedAt as string | null) ?? null,
  };
}

export function normOrder(o: Raw): Order {
  const items = Array.isArray(o.items) ? (o.items as Raw[]) : [];
  return {
    id: String(o.id),
    customerId: String(o.customerId ?? ""),
    customerName: String(o.customerName ?? ""),
    status: o.status === "CANCELLED" ? "CANCELLED" : "CONFIRMED",
    total: num(o.total as string | number),
    subtotal: num((o.subtotal ?? o.total) as string | number),
    discountTotal: num(o.discountTotal as string | number),
    discountLabel: (o.discountLabel as string | null) ?? null,
    promoCodeId: (o.promoCodeId as string | null) ?? null,
    warehouseId: (o.warehouseId as string | null) ?? null,
    warehouseName: (o.warehouseName as string | null) ?? null,
    items: items.map((i) => ({
      id: String(i.id),
      productId: String(i.productId ?? ""),
      productName: String(i.productName ?? ""),
      sku: String(i.sku ?? ""),
      unitPrice: num(i.unitPrice as string | number),
      costPrice: num(i.costPrice as string | number),
      quantity: num(i.quantity as string | number),
      lineTotal: num(i.lineTotal as string | number),
    })),
    createdAt: String(o.createdAt ?? ""),
  };
}

export function normMovement(m: Raw): StockMovement {
  return {
    id: String(m.id),
    quantity: num(m.quantity as string | number),
    reason: String(m.reason ?? ""),
    warehouseId: (m.warehouseId as string | null) ?? null,
    warehouseName: (m.warehouseName as string | null) ?? null,
    createdAt: String(m.createdAt ?? ""),
  };
}


export function normWarehouse(w: Raw): Warehouse {
  return {
    id: String(w.id),
    name: String(w.name ?? ""),
    code: String(w.code ?? ""),
    isDefault: Boolean(w.isDefault),
    archivedAt: (w.archivedAt as string | null) ?? null,
    stockUnits: num(w.stockUnits as string | number),
  };
}

export function normSupplier(su: Raw): Supplier {
  return {
    id: String(su.id),
    name: String(su.name ?? ""),
    email: (su.email as string | null) ?? null,
    phone: (su.phone as string | null) ?? null,
    address: (su.address as string | null) ?? null,
    ice: (su.ice as string | null) ?? null,
    archivedAt: (su.archivedAt as string | null) ?? null,
  };
}

const PO_STATUSES: PurchaseOrderStatus[] = [
  "DRAFT",
  "PENDING_APPROVAL",
  "APPROVED",
  "PARTIALLY_RECEIVED",
  "RECEIVED",
  "CANCELLED",
];

export function normPurchaseOrder(po: Raw): PurchaseOrder {
  const items = Array.isArray(po.items) ? (po.items as Raw[]) : [];
  return {
    id: String(po.id),
    supplierId: String(po.supplierId ?? ""),
    supplierName: String(po.supplierName ?? (po.supplier as Raw | undefined)?.name ?? ""),
    status: PO_STATUSES.includes(po.status as PurchaseOrderStatus)
      ? (po.status as PurchaseOrderStatus)
      : "DRAFT",
    total: num(po.total as string | number),
    createdById: (po.createdById as string | null) ?? null,
    items: items.map((i) => ({
      id: String(i.id),
      productId: String(i.productId ?? ""),
      productName: String(i.productName ?? ""),
      sku: String(i.sku ?? ""),
      quantity: num(i.quantity as string | number),
      receivedQty: num(i.receivedQty as string | number),
      unitCost: num(i.unitCost as string | number),
      lineTotal: num(i.lineTotal as string | number),
    })),
    createdAt: String(po.createdAt ?? ""),
  };
}

function snapshotName(snap: unknown): string {
  if (snap && typeof snap === "object") {
    const o = snap as Raw;
    return String(o.name ?? o.legalName ?? o.customerName ?? "");
  }
  return "";
}

export function normInvoice(inv: Raw): Invoice {
  const lines = Array.isArray(inv.lines) ? (inv.lines as Raw[]) : [];
  const customerSnapshot =
    inv.customerSnapshot && typeof inv.customerSnapshot === "object"
      ? (inv.customerSnapshot as Record<string, unknown>)
      : null;
  const orgSnapshot =
    inv.orgSnapshot && typeof inv.orgSnapshot === "object"
      ? (inv.orgSnapshot as Record<string, unknown>)
      : null;
  return {
    id: String(inv.id),
    orderId: String(inv.orderId ?? ""),
    number: String(inv.number ?? inv.id ?? ""),
    status:
      inv.status === "PAID" ? "PAID" : inv.status === "CANCELLED" ? "CANCELLED" : "ISSUED",
    issuedAt: String(inv.issuedAt ?? inv.createdAt ?? ""),
    dueDate: (inv.dueDate as string | null) ?? null,
    paidAt: (inv.paidAt as string | null) ?? null,
    subtotalHt: num(inv.subtotalHt as string | number),
    discountHt: num(inv.discountHt as string | number),
    discountLabel: (inv.discountLabel as string | null) ?? null,
    totalTva: num(inv.totalTva as string | number),
    totalTtc: num(inv.totalTtc as string | number),
    customerName: String(inv.customerName ?? snapshotName(customerSnapshot)),
    customerSnapshot,
    orgSnapshot,
    lines: lines.map((l) => ({
      productName: String(l.productName ?? ""),
      sku: String(l.sku ?? ""),
      quantity: num(l.quantity as string | number),
      unitPrice: num(l.unitPrice as string | number),
      taxRate: num(l.taxRate as string | number),
      lineHt: num(l.lineHt as string | number),
      lineTva: num(l.lineTva as string | number),
      lineTtc: num(l.lineTtc as string | number),
      grossLineHt: num((l.grossLineHt ?? l.lineHt) as string | number),
      discountHt: num(l.discountHt as string | number),
    })),
  };
}

export function normDeliveryNote(dn: Raw): DeliveryNote {
  const items = Array.isArray(dn.items) ? (dn.items as Raw[]) : [];
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    id: String(dn.id),
    number: String(dn.number ?? dn.id ?? ""),
    orderId: String(dn.orderId ?? ""),
    status:
      dn.status === "DELIVERED"
        ? "DELIVERED"
        : dn.status === "CANCELLED"
          ? "CANCELLED"
          : "PREPARED",
    deliveryDate: str(dn.deliveryDate),
    address: str(dn.address),
    recipientName: str(dn.recipientName),
    receivedBy: str(dn.receivedBy),
    deliveredAt: str(dn.deliveredAt),
    items: items.map((i) => ({
      productName: String(i.productName ?? ""),
      sku: String(i.sku ?? ""),
      quantity: num(i.quantity as string | number),
    })),
    warehouseName: str(dn.warehouseName),
  };
}

const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  "RENT",
  "SALARIES",
  "UTILITIES",
  "TRANSPORT",
  "MARKETING",
  "TAXES",
  "OTHER",
];

export function normExpenseCategory(v: unknown): ExpenseCategory {
  return EXPENSE_CATEGORIES.includes(v as ExpenseCategory)
    ? (v as ExpenseCategory)
    : "OTHER";
}

export function normExpense(e: Raw): Expense {
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    id: String(e.id),
    category: normExpenseCategory(e.category),
    label: String(e.label ?? ""),
    amount: num(e.amount as string | number),
    date: String(e.date ?? e.createdAt ?? ""),
    paymentMethod:
      e.paymentMethod === "BANK" ? "BANK" : e.paymentMethod === "CARD" ? "CARD" : "CASH",
    supplierId: str(e.supplierId),
    supplierName:
      str(e.supplierName) ?? str((e.supplier as Raw | undefined)?.name),
    note: str(e.note),
    createdAt: String(e.createdAt ?? ""),
  };
}

export function normNotification(n: Raw): AppNotification {
  return {
    id: String(n.id),
    type: String(n.type ?? ""),
    severity: String(n.severity ?? "info"),
    entityType: (n.entityType as string | null) ?? null,
    entityId: (n.entityId as string | null) ?? null,
    params:
      n.params && typeof n.params === "object" ? (n.params as Record<string, unknown>) : {},
    readAt: (n.readAt as string | null) ?? null,
    resolvedAt: (n.resolvedAt as string | null) ?? null,
    createdAt: String(n.createdAt ?? ""),
  };
}

export function normMarginRow(r: Raw): MarginRow {
  return {
    name:
      // Uncategorized category bucket: API sends an English label with a
      // null categoryId; null lets the UI localize it.
      "categoryId" in r && !r.categoryId
        ? null
        : ((r.name as string | null) ??
          (r.customerName as string | null) ??
          (r.categoryName as string | null) ??
          null),
    revenue: num(r.revenue as string | number),
    cost: num(r.cost as string | number),
    margin: num(r.margin as string | number),
    marginPct: num(r.marginPct as string | number),
    orders: num(r.orders as string | number),
  };
}

export function normOrgSettings(o: Raw): OrgSettings {
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    name: String(o.name ?? ""),
    legalName: str(o.legalName),
    ice: str(o.ice),
    taxId: str(o.taxId),
    rc: str(o.rc),
    address: str(o.address),
    phone: str(o.phone),
  };
}

export function normReturn(r: Raw): CustomerReturn {
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const items = Array.isArray(r.items) ? (r.items as Raw[]) : [];
  const creditRaw =
    r.credit && typeof r.credit === "object" ? (r.credit as Raw) : null;
  return {
    id: String(r.id),
    number: String(r.number ?? r.id ?? ""),
    status: r.status === "CANCELLED" ? "CANCELLED" : "CONFIRMED",
    orderId: String(r.orderId ?? ""),
    invoiceId: str(r.invoiceId),
    invoiceNumber: str(r.invoiceNumber),
    customerId: String(r.customerId ?? ""),
    customerName: String(r.customerName ?? ""),
    warehouseId: str(r.warehouseId),
    warehouseName: str(r.warehouseName),
    reason: str(r.reason),
    subtotalHt: num(r.subtotalHt as string | number),
    totalTva: num(r.totalTva as string | number),
    totalTtc: num(r.totalTtc as string | number),
    items: items.map((i) => ({
      id: String(i.id),
      orderItemId: String(i.orderItemId ?? ""),
      productId: String(i.productId ?? ""),
      productName: String(i.productName ?? ""),
      sku: String(i.sku ?? ""),
      condition: i.condition === "DAMAGED" ? "DAMAGED" : "RESELLABLE",
      quantity: num(i.quantity as string | number),
      unitPrice: num(i.unitPrice as string | number),
      costPrice: num(i.costPrice as string | number),
      taxRate: num(i.taxRate as string | number),
      lineHt: num(i.lineHt as string | number),
      lineTva: num(i.lineTva as string | number),
      lineTtc: num(i.lineTtc as string | number),
    })),
    credit: creditRaw
      ? {
          invoiceNumber: String(creditRaw.invoiceNumber ?? ""),
          invoiceStatus:
            creditRaw.invoiceStatus === "PAID"
              ? "PAID"
              : creditRaw.invoiceStatus === "CANCELLED"
                ? "CANCELLED"
                : "ISSUED",
          invoiceTotalTtc: num(creditRaw.invoiceTotalTtc as string | number),
          creditAmountTtc: num(creditRaw.creditAmountTtc as string | number),
          totalCreditsTtc: num(creditRaw.totalCreditsTtc as string | number),
          remainingBalanceTtc: num(creditRaw.remainingBalanceTtc as string | number),
          excessCreditTtc: num(creditRaw.excessCreditTtc as string | number),
        }
      : null,
    confirmedAt: str(r.confirmedAt),
    cancelledAt: str(r.cancelledAt),
    createdAt: String(r.createdAt ?? ""),
  };
}

export function normCustomer360(raw: Raw): Customer360 {
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const customer = (raw.customer ?? {}) as Raw;
  const stats = (raw.stats ?? {}) as Raw;
  const orders = Array.isArray(raw.orders) ? (raw.orders as Raw[]) : [];
  const invoices = Array.isArray(raw.invoices) ? (raw.invoices as Raw[]) : [];
  const returns = Array.isArray(raw.returns) ? (raw.returns as Raw[]) : [];
  const timeline = Array.isArray(raw.timeline) ? (raw.timeline as Raw[]) : [];
  const invoiceStatus = (v: unknown): InvoiceStatus | null =>
    v === "PAID" ? "PAID" : v === "CANCELLED" ? "CANCELLED" : v === "ISSUED" ? "ISSUED" : null;
  return {
    customer: {
      id: String(customer.id ?? ""),
      name: String(customer.name ?? ""),
      email: str(customer.email),
      phone: str(customer.phone),
      address: str(customer.address),
      notes: typeof customer.notes === "string" ? customer.notes : null,
      createdAt: String(customer.createdAt ?? ""),
    },
    stats: {
      ordersCount: num(stats.ordersCount as string | number),
      totalSpentHt: num(stats.totalSpentHt as string | number),
      totalSpentTtc: num(stats.totalSpentTtc as string | number),
      invoicedTtc: num(stats.invoicedTtc as string | number),
      paidTtc: num(stats.paidTtc as string | number),
      outstandingTtc: num(stats.outstandingTtc as string | number),
      overdueTtc: num(stats.overdueTtc as string | number),
      overdueCount: num(stats.overdueCount as string | number),
      returnsCount: num(stats.returnsCount as string | number),
      returnsCreditTtc: num(stats.returnsCreditTtc as string | number),
      firstOrderAt: str(stats.firstOrderAt),
      lastOrderAt: str(stats.lastOrderAt),
      averageOrderTtc: num(stats.averageOrderTtc as string | number),
    },
    orders: orders.map((o) => ({
      id: String(o.id),
      reference: String(o.reference ?? o.id ?? ""),
      status: o.status === "CANCELLED" ? "CANCELLED" : "CONFIRMED",
      totalHt: num(o.totalHt as string | number),
      totalTtc: num(o.totalTtc as string | number),
      itemsCount: num(o.itemsCount as string | number),
      invoiceNumber: str(o.invoiceNumber),
      invoiceStatus: invoiceStatus(o.invoiceStatus),
      returnsCreditTtc: num(o.returnsCreditTtc as string | number),
      createdAt: String(o.createdAt ?? ""),
    })),
    invoices: invoices.map((inv) => ({
      id: String(inv.id),
      number: String(inv.number ?? inv.id ?? ""),
      status: invoiceStatus(inv.status) ?? "ISSUED",
      totalTtc: num(inv.totalTtc as string | number),
      creditTtc: num(inv.creditTtc as string | number),
      remainingTtc: num(inv.remainingTtc as string | number),
      issuedAt: String(inv.issuedAt ?? ""),
      dueDate: str(inv.dueDate),
      paidAt: str(inv.paidAt),
      orderId: str(inv.orderId),
    })),
    returns: returns.map((r) => ({
      id: String(r.id),
      number: String(r.number ?? r.id ?? ""),
      status: r.status === "CANCELLED" ? "CANCELLED" : "CONFIRMED",
      totalTtc: num(r.totalTtc as string | number),
      reason: str(r.reason),
      confirmedAt: str(r.confirmedAt),
      orderId: String(r.orderId ?? ""),
      invoiceNumber: str(r.invoiceNumber),
    })),
    timeline: timeline.map((e) => ({
      type: (["order", "invoice_issued", "invoice_paid", "return"].includes(
        String(e.type),
      )
        ? e.type
        : "order") as Customer360EventType,
      at: String(e.at ?? ""),
      id: String(e.id ?? ""),
      number: str(e.number),
      amountTtc:
        e.amountTtc === null || e.amountTtc === undefined
          ? null
          : num(e.amountTtc as string | number),
      status: str(e.status),
      orderId: str(e.orderId),
      invoiceId: str(e.invoiceId),
      returnId: str(e.returnId),
    })),
  };
}

export function normAiAnswer(raw: Raw): AiAnswer {
  const figures = Array.isArray(raw.figures) ? (raw.figures as Raw[]) : [];
  const language =
    raw.language === "en" || raw.language === "darija" || raw.language === "fr"
      ? raw.language
      : undefined;
  return {
    mode:
      raw.mode === "gemini"
        ? "gemini"
        : raw.mode === "not_configured"
          ? "not_configured"
          : "unavailable",
    answer: typeof raw.answer === "string" ? raw.answer : undefined,
    message: typeof raw.message === "string" ? raw.message : undefined,
    model: typeof raw.model === "string" && raw.model ? raw.model : undefined,
    language,
    toolsUsed: Array.isArray(raw.toolsUsed)
      ? raw.toolsUsed.filter((t): t is string => typeof t === "string")
      : [],
    figures: figures.map((f) => ({
      key: String(f.key ?? ""),
      label: String(f.label ?? f.key ?? ""),
      value: num(f.value as string | number),
      unit: (["MAD", "count", "units", "%"].includes(String(f.unit))
        ? f.unit
        : "count") as AiFigure["unit"],
    })),
    suggestedQuestions: Array.isArray(raw.suggestedQuestions)
      ? raw.suggestedQuestions.filter((q): q is string => typeof q === "string" && q.length > 0)
      : [],
  };
}

/* ------------------------------------------------------------------- API */

/** Round-2 dashboard fields; shape may be nested or flat — parse defensively. */
export function dashboardExtras(
  s: Raw,
  totals: Raw,
): Pick<DashboardSummary, "unreadNotifications" | "overdueInvoices" | "margin30d" | "warehousesCount"> {
  const out: ReturnType<typeof dashboardExtras> = {};
  const unread = s.unreadNotifications ?? totals.unreadNotifications;
  if (unread !== undefined && unread !== null) out.unreadNotifications = num(unread as string | number);
  const overdue = (s.overdueInvoices ?? totals.overdueInvoices) as Raw | number | undefined;
  if (overdue && typeof overdue === "object") {
    out.overdueInvoices = {
      count: num(overdue.count as string | number),
      amount: num(overdue.amount as string | number),
    };
  } else if (s.overdueInvoicesCount !== undefined || totals.overdueInvoicesCount !== undefined) {
    out.overdueInvoices = {
      count: num((s.overdueInvoicesCount ?? totals.overdueInvoicesCount) as string | number),
      amount: num((s.overdueInvoicesAmount ?? totals.overdueInvoicesAmount) as string | number),
    };
  }
  const margin = (s.margin30d ?? totals.margin30d) as Raw | number | undefined;
  if (margin !== undefined && margin !== null) {
    out.margin30d =
      typeof margin === "object"
        ? {
            margin: num(margin.margin as string | number),
            marginPct: num(margin.marginPct as string | number),
            revenue: num(margin.revenue as string | number),
          }
        : { margin: num(margin as string | number) };
  }
  const warehouses = s.warehouses ?? totals.warehouses ?? s.warehousesCount;
  if (Array.isArray(warehouses)) out.warehousesCount = warehouses.length;
  else if (warehouses !== undefined && warehouses !== null)
    out.warehousesCount = num(warehouses as string | number);
  return out;
}
