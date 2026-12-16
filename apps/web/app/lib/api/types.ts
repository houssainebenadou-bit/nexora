/** API payload/domain types shared by the client and the UI. */
/* ------------------------------------------------------------------ types */

export type Role = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

export interface Membership {
  organizationId: string;
  organizationName: string;
  role: Role;
}

export interface SessionUser {
  id: string;
  fullName: string;
  email: string;
  emailVerified?: boolean;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
}

export interface Session {
  accessToken: string;
  user: SessionUser;
  organization: Organization;
  role: Role;
  memberships: Membership[];
}

export interface Category {
  id: string;
  name: string;
  productCount: number;
}

export interface StockLevel {
  warehouseId: string;
  warehouseName: string;
  quantity: number;
}

export interface Product {
  id: string;
  name: string;
  sku: string;
  unitPrice: number;
  costPrice: number;
  taxRate: number;
  stock: number;
  stockLevels: StockLevel[];
  reorderLevel: number;
  categoryId: string | null;
  category: { id: string; name: string } | null;
  trackLots: boolean;
  archivedAt: string | null;
  createdAt: string;
}

export interface StockMovement {
  id: string;
  quantity: number;
  reason: string;
  warehouseId: string | null;
  warehouseName: string | null;
  createdAt: string;
}

export interface Customer {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  orderCount: number;
  totalSpent: number;
  discountPercent: number;
  archivedAt: string | null;
}

export interface PromoCode {
  id: string;
  code: string;
  type: "PERCENT" | "FIXED";
  value: number;
  minSubtotalHt: number | null;
  maxUses: number | null;
  usedCount: number;
  validFrom: string | null;
  validUntil: string | null;
  active: boolean;
  customerId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PromoCodeInput {
  code: string;
  type: "PERCENT" | "FIXED";
  value: number;
  minSubtotalHt: number | null;
  maxUses: number | null;
  validFrom: string | null;
  validUntil: string | null;
  customerId: string | null;
  active: boolean;
}

export interface OrderItem {
  id: string;
  productId: string;
  productName: string;
  sku: string;
  unitPrice: number;
  costPrice: number;
  quantity: number;
  lineTotal: number;
}

export interface Order {
  id: string;
  customerId: string;
  customerName: string;
  status: "CONFIRMED" | "CANCELLED";
  total: number;
  subtotal: number;
  discountTotal: number;
  discountLabel: string | null;
  promoCodeId: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  items: OrderItem[];
  createdAt: string;
}

export interface DashboardSummary {
  totals: {
    products: number;
    lowStock: number;
    inventoryValue: number;
    customers: number;
    orders: number;
    revenue: number;
  };
  movements14d: { date: string; in: number; out: number }[];
  byCategory: {
    categoryId: string | null;
    name: string | null;
    products: number;
    stock: number;
    value: number;
  }[];
  lowStockProducts: Product[];
  recentOrders: Order[];
  unreadNotifications?: number;
  overdueInvoices?: { count: number; amount: number };
  margin30d?: { margin: number; marginPct?: number; revenue?: number };
  warehousesCount?: number;
  recentMovements: (StockMovement & { productId: string; productName: string })[];
}

export interface Member {
  userId: string;
  fullName: string;
  email: string;
  role: Role;
  joinedAt: string;
}

export interface ImportRowInput {
  name: string;
  sku: string;
  unitPrice: number;
  costPrice?: number;
  taxRate?: number;
  initialStock?: number;
  reorderLevel?: number;
  categoryName?: string;
  trackLots?: boolean;
  lotNumber?: string;
  expiryDate?: string;
}

export interface ProductLot {
  id: string;
  lotNumber: string;
  expiryDate: string | null;
  quantity: number;
  warehouseId: string | null;
  warehouseName: string | null;
}

export interface ImportResult {
  created: number;
  errors: { row: number; sku?: string; message: string }[];
}

export type AiMode = "gemini" | "not_configured" | "unavailable";

export type AiLanguage = "fr" | "en" | "darija";

export interface AiFigure {
  key: string;
  label: string;
  value: number;
  unit: "MAD" | "count" | "units" | "%";
}

export interface AiAnswer {
  mode: AiMode;
  answer?: string;
  message?: string;
  model?: string;
  language?: AiLanguage;
  toolsUsed: string[];
  figures: AiFigure[];
  suggestedQuestions: string[];
}

export interface AiStatus {
  mode: "gemini" | "not_configured";
  model?: string;
  tools: string[];
  languages: AiLanguage[];
}


export interface Warehouse {
  id: string;
  name: string;
  code: string;
  isDefault: boolean;
  archivedAt: string | null;
  stockUnits: number;
}

export interface StockCountLine {
  productId: string;
  productName: string;
  sku: string;
  currentQty: number;
  countedQty: number;
  variance: number;
}

export interface Supplier {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  ice: string | null;
  archivedAt: string | null;
}

export type PurchaseOrderStatus =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "PARTIALLY_RECEIVED"
  | "RECEIVED"
  | "CANCELLED";

export interface PurchaseOrderItem {
  id: string;
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  receivedQty: number;
  unitCost: number;
  lineTotal: number;
}

export interface PurchaseOrder {
  id: string;
  supplierId: string;
  supplierName: string;
  status: PurchaseOrderStatus;
  total: number;
  createdById: string | null;
  items: PurchaseOrderItem[];
  createdAt: string;
}

export type InvoiceStatus = "ISSUED" | "PAID" | "CANCELLED";

export interface InvoiceLine {
  productName: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  lineHt: number;
  lineTva: number;
  lineTtc: number;
  grossLineHt: number;
  discountHt: number;
}

export interface Invoice {
  id: string;
  orderId: string;
  number: string;
  status: InvoiceStatus;
  issuedAt: string;
  dueDate: string | null;
  paidAt: string | null;
  subtotalHt: number;
  discountHt: number;
  discountLabel: string | null;
  totalTva: number;
  totalTtc: number;
  customerName: string;
  customerSnapshot: Record<string, unknown> | null;
  orgSnapshot: Record<string, unknown> | null;
  lines: InvoiceLine[];
}

export type DeliveryNoteStatus = "PREPARED" | "DELIVERED" | "CANCELLED";

export interface DeliveryNoteItem {
  productName: string;
  sku: string;
  quantity: number;
}

export interface DeliveryNote {
  id: string;
  number: string;
  orderId: string;
  status: DeliveryNoteStatus;
  deliveryDate: string | null;
  address: string | null;
  recipientName: string | null;
  receivedBy: string | null;
  deliveredAt: string | null;
  items: DeliveryNoteItem[];
  warehouseName: string | null;
}

export type ExpenseCategory =
  | "RENT"
  | "SALARIES"
  | "UTILITIES"
  | "TRANSPORT"
  | "MARKETING"
  | "TAXES"
  | "OTHER";

export type PaymentMethod = "CASH" | "BANK" | "CARD";

export interface Expense {
  id: string;
  category: ExpenseCategory;
  label: string;
  amount: number;
  date: string;
  paymentMethod: PaymentMethod;
  supplierId: string | null;
  supplierName: string | null;
  note: string | null;
  createdAt: string;
}

export interface TreasurySummary {
  invoicedRevenue: number;
  paidRevenue: number;
  unpaidReceivables: number;
  cogs: number;
  grossMargin: number;
  expensesTotal: number;
  expensesByCategory: { category: ExpenseCategory; total: number }[];
  netProfit: number;
  cashPositionEstimate: number;
  byDay: { date: string; revenue: number; expenses: number }[];
}

export type NotificationType =
  | "LOW_STOCK"
  | "DORMANT_PRODUCT"
  | "SALES_DROP"
  | "OVERDUE_INVOICE"
  | "LOT_EXPIRING_SOON"
  | "LOT_EXPIRED"
  | string;

export interface AppNotification {
  id: string;
  type: NotificationType;
  severity: string;
  entityType: string | null;
  entityId: string | null;
  params: Record<string, unknown>;
  readAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface MarginRow {
  name: string | null;
  revenue: number;
  cost: number;
  margin: number;
  marginPct: number;
  orders: number;
}

export interface MarginReport {
  period: string;
  totals: { revenue: number; cost: number; margin: number; marginPct: number; orders: number };
  byCustomer: MarginRow[];
  byCategory: MarginRow[];
  byDay: { date: string; revenue: number; cost: number; margin: number }[];
}

export interface AuditEntry {
  id: string;
  actorId: string | null;
  actorName: string;
  action: string;
  entity: string;
  entityId: string | null;
  metadata: unknown;
  createdAt: string;
}

export interface OrgSettings {
  name: string;
  legalName: string | null;
  ice: string | null;
  taxId: string | null;
  rc: string | null;
  address: string | null;
  phone: string | null;
}

export interface BackupImportResult {
  organizationId: string;
  counts: Record<string, number>;
}

/* ------------------------------------------------- returns (round 4) */

export type ReturnStatus = "CONFIRMED" | "CANCELLED";
export type ReturnCondition = "RESELLABLE" | "DAMAGED";

export interface ReturnItem {
  id: string;
  orderItemId: string;
  productId: string;
  productName: string;
  sku: string;
  condition: ReturnCondition;
  quantity: number;
  unitPrice: number;
  costPrice: number;
  taxRate: number;
  lineHt: number;
  lineTva: number;
  lineTtc: number;
}

export interface ReturnCredit {
  invoiceNumber: string;
  invoiceStatus: InvoiceStatus;
  invoiceTotalTtc: number;
  creditAmountTtc: number;
  totalCreditsTtc: number;
  remainingBalanceTtc: number;
  excessCreditTtc: number;
}

export interface CustomerReturn {
  id: string;
  number: string;
  status: ReturnStatus;
  orderId: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  customerId: string;
  customerName: string;
  warehouseId: string | null;
  warehouseName: string | null;
  reason: string | null;
  subtotalHt: number;
  totalTva: number;
  totalTtc: number;
  items: ReturnItem[];
  credit: ReturnCredit | null;
  confirmedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
}

/* ---------------------------------------------- customer 360 (round 4) */

export interface Customer360Stats {
  ordersCount: number;
  totalSpentHt: number;
  totalSpentTtc: number;
  invoicedTtc: number;
  paidTtc: number;
  outstandingTtc: number;
  overdueTtc: number;
  overdueCount: number;
  returnsCount: number;
  returnsCreditTtc: number;
  firstOrderAt: string | null;
  lastOrderAt: string | null;
  averageOrderTtc: number;
}

export interface Customer360Order {
  id: string;
  reference: string;
  status: "CONFIRMED" | "CANCELLED";
  totalHt: number;
  totalTtc: number;
  itemsCount: number;
  invoiceNumber: string | null;
  invoiceStatus: InvoiceStatus | null;
  returnsCreditTtc: number;
  createdAt: string;
}

export interface Customer360Invoice {
  id: string;
  number: string;
  status: InvoiceStatus;
  totalTtc: number;
  creditTtc: number;
  remainingTtc: number;
  issuedAt: string;
  dueDate: string | null;
  paidAt: string | null;
  orderId: string | null;
}

export interface Customer360Return {
  id: string;
  number: string;
  status: ReturnStatus;
  totalTtc: number;
  reason: string | null;
  confirmedAt: string | null;
  orderId: string;
  invoiceNumber: string | null;
}

export type Customer360EventType = "order" | "invoice_issued" | "invoice_paid" | "return";

export interface Customer360Event {
  type: Customer360EventType;
  at: string;
  id: string;
  number: string | null;
  amountTtc: number | null;
  status: string | null;
  orderId: string | null;
  invoiceId: string | null;
  returnId: string | null;
}

export interface Customer360 {
  customer: {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    notes: string | null;
    createdAt: string;
  };
  stats: Customer360Stats;
  orders: Customer360Order[];
  invoices: Customer360Invoice[];
  returns: Customer360Return[];
  timeline: Customer360Event[];
}
