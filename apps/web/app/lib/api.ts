import { num } from "./format";
import type { Locale } from "./i18n";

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

/* ------------------------------------------------------------ permissions */

/** MEMBER and above may create records / record movements / ask the AI. */
export function canWrite(role: Role): boolean {
  return role !== "VIEWER";
}

/** ADMIN and above: edit, archive/delete, categories, members, import, cancel orders. */
export function canManage(role: Role): boolean {
  return role === "ADMIN" || role === "OWNER";
}

export function isOwner(role: Role): boolean {
  return role === "OWNER";
}

/* -------------------------------------------------------------- API client */

const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api").replace(
  /\/+$/,
  "",
);

export class ApiError extends Error {
  status: number;
  isNetwork: boolean;
  constructor(message: string, status: number, isNetwork = false) {
    super(message);
    this.status = status;
    this.isNetwork = isNetwork;
  }
}

/** Access token lives in memory only — never in localStorage/sessionStorage. */
let accessToken: string | null = null;
let onSessionRefreshed: ((session: Session) => void) | null = null;
let onUnauthorized: (() => void) | null = null;
let refreshInFlight: Promise<Session> | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function setSessionHandlers(handlers: {
  onSessionRefreshed: (session: Session) => void;
  onUnauthorized: () => void;
}): void {
  onSessionRefreshed = handlers.onSessionRefreshed;
  onUnauthorized = handlers.onUnauthorized;
}

async function parseError(res: Response): Promise<ApiError> {
  let message = `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { message?: string | string[] };
    if (Array.isArray(body.message)) message = body.message.join(" · ");
    else if (typeof body.message === "string" && body.message) message = body.message;
  } catch {
    // non-JSON error body: keep the HTTP status message
  }
  return new ApiError(message, res.status);
}

async function rawRequest<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      credentials: "include", // refresh-token httpOnly cookie
      headers: {
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError("network", 0, true);
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** POST /auth/refresh using the httpOnly cookie; deduped while in flight. */
export function refreshSession(): Promise<Session> {
  if (!refreshInFlight) {
    refreshInFlight = rawRequest<Session>("/auth/refresh", { method: "POST" })
      .then((session) => {
        accessToken = session.accessToken;
        return session;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

const AUTH_PATHS = ["/auth/login", "/auth/register", "/auth/refresh", "/auth/logout"];

/**
 * Authenticated request. On 401 (outside auth endpoints) it tries one
 * cookie refresh, retries the original request once, and if the refresh
 * fails it clears the token and notifies the app to return to login.
 */
async function request<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  try {
    return await rawRequest<T>(path, init);
  } catch (err) {
    const is401 = err instanceof ApiError && err.status === 401;
    const isAuthPath = AUTH_PATHS.some((p) => path.startsWith(p));
    if (!is401 || isAuthPath) throw err;
    let session: Session;
    try {
      session = await refreshSession();
    } catch (refreshErr) {
      if (refreshErr instanceof ApiError && refreshErr.isNetwork) {
        // Offline, not unauthorized: keep the in-memory session and let
        // the caller surface the network error / queue the work.
        throw refreshErr;
      }
      accessToken = null;
      onUnauthorized?.();
      throw err;
    }
    onSessionRefreshed?.(session);
    return rawRequest<T>(path, init);
  }
}

async function rawBlob(path: string): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: "GET",
      credentials: "include",
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    });
  } catch {
    throw new ApiError("network", 0, true);
  }
  if (!res.ok) throw await parseError(res);
  return res.blob();
}

/** Authenticated binary download with the same one-refresh retry as request(). */
async function requestBlob(path: string): Promise<Blob> {
  try {
    return await rawBlob(path);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 401) throw err;
    let session: Session;
    try {
      session = await refreshSession();
    } catch (refreshErr) {
      if (refreshErr instanceof ApiError && refreshErr.isNetwork) throw refreshErr;
      accessToken = null;
      onUnauthorized?.();
      throw err;
    }
    onSessionRefreshed?.(session);
    return rawBlob(path);
  }
}

/* ------------------------------------------------------- payload normalizers */

type Raw = Record<string, unknown>;

function normProduct(p: Raw): Product {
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

function normPromo(pr: Raw): PromoCode {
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

function normCustomer(c: Raw): Customer {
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

function normOrder(o: Raw): Order {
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

function normMovement(m: Raw): StockMovement {
  return {
    id: String(m.id),
    quantity: num(m.quantity as string | number),
    reason: String(m.reason ?? ""),
    warehouseId: (m.warehouseId as string | null) ?? null,
    warehouseName: (m.warehouseName as string | null) ?? null,
    createdAt: String(m.createdAt ?? ""),
  };
}


function normWarehouse(w: Raw): Warehouse {
  return {
    id: String(w.id),
    name: String(w.name ?? ""),
    code: String(w.code ?? ""),
    isDefault: Boolean(w.isDefault),
    archivedAt: (w.archivedAt as string | null) ?? null,
    stockUnits: num(w.stockUnits as string | number),
  };
}

function normSupplier(su: Raw): Supplier {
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

function normPurchaseOrder(po: Raw): PurchaseOrder {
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

function normInvoice(inv: Raw): Invoice {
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

function normDeliveryNote(dn: Raw): DeliveryNote {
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

function normExpenseCategory(v: unknown): ExpenseCategory {
  return EXPENSE_CATEGORIES.includes(v as ExpenseCategory)
    ? (v as ExpenseCategory)
    : "OTHER";
}

function normExpense(e: Raw): Expense {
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

function normNotification(n: Raw): AppNotification {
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

function normMarginRow(r: Raw): MarginRow {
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

function normOrgSettings(o: Raw): OrgSettings {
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

function normReturn(r: Raw): CustomerReturn {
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

function normCustomer360(raw: Raw): Customer360 {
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

function normAiAnswer(raw: Raw): AiAnswer {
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
function dashboardExtras(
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

export const api = {
  /* auth */
  async register(input: {
    fullName: string;
    email: string;
    password: string;
    organizationName: string;
  }): Promise<Session> {
    const session = await rawRequest<Session>("/auth/register", {
      method: "POST",
      body: input,
    });
    accessToken = session.accessToken;
    return session;
  },
  async login(input: { email: string; password: string }): Promise<Session> {
    const session = await rawRequest<Session>("/auth/login", { method: "POST", body: input });
    accessToken = session.accessToken;
    return session;
  },
  refresh: refreshSession,
  async logout(): Promise<void> {
    try {
      await rawRequest<void>("/auth/logout", { method: "POST" });
    } finally {
      accessToken = null;
    }
  },
  async switchOrganization(organizationId: string): Promise<Session> {
    const session = await request<Session>("/auth/switch-organization", {
      method: "POST",
      body: { organizationId },
    });
    accessToken = session.accessToken;
    return session;
  },

  /* dashboard */
  async dashboardSummary(): Promise<DashboardSummary> {
    const s = await request<Raw>("/dashboard/summary");
    const totals = (s.totals ?? {}) as Raw;
    const movements14d = Array.isArray(s.movements14d) ? (s.movements14d as Raw[]) : [];
    const byCategory = Array.isArray(s.byCategory) ? (s.byCategory as Raw[]) : [];
    return {
      totals: {
        products: num(totals.products as string | number),
        lowStock: num(totals.lowStock as string | number),
        inventoryValue: num(totals.inventoryValue as string | number),
        customers: num(totals.customers as string | number),
        orders: num(totals.orders as string | number),
        revenue: num(totals.revenue as string | number),
      },
      movements14d: movements14d.map((m) => ({
        date: String(m.date ?? ""),
        in: num(m.in as string | number),
        out: num(m.out as string | number),
      })),
      byCategory: byCategory.map((c) => ({
        categoryId: (c.categoryId as string | null) ?? null,
        // The API labels the uncategorized bucket in English; null lets
        // the UI show its localized label instead.
        name: c.categoryId ? ((c.name as string | null) ?? null) : null,
        products: num(c.products as string | number),
        stock: num(c.stock as string | number),
        value: num(c.value as string | number),
      })),
      lowStockProducts: (Array.isArray(s.lowStockProducts)
        ? (s.lowStockProducts as Raw[])
        : []
      ).map(normProduct),
      recentOrders: (Array.isArray(s.recentOrders) ? (s.recentOrders as Raw[]) : []).map(
        normOrder,
      ),
      ...dashboardExtras(s, totals),
      recentMovements: (Array.isArray(s.recentMovements)
        ? (s.recentMovements as Raw[])
        : []
      ).map((m) => ({
        ...normMovement(m),
        productId: String(m.productId ?? ""),
        productName: String(m.productName ?? ""),
      })),
    };
  },

  /* products & categories */
  async products(params: { q?: string; categoryId?: string } = {}): Promise<Product[]> {
    const qs = new URLSearchParams();
    // The inventory screen has an archive view; it filters client-side.
    qs.set("includeArchived", "true");
    if (params.q) qs.set("q", params.q);
    if (params.categoryId) qs.set("categoryId", params.categoryId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const rows = await request<Raw[]>(`/products${suffix}`);
    return (Array.isArray(rows) ? rows : []).map(normProduct);
  },
  async createProduct(input: {
    name: string;
    sku: string;
    unitPrice: number;
    costPrice?: number;
    taxRate?: number;
    initialStock?: number;
    reorderLevel?: number;
    categoryId?: string;
    warehouseId?: string;
    trackLots?: boolean;
  }): Promise<Product> {
    return normProduct(await request<Raw>("/products", { method: "POST", body: input }));
  },
  async updateProduct(
    id: string,
    input: {
      name?: string;
      sku?: string;
      unitPrice?: number;
      costPrice?: number;
      taxRate?: number;
      reorderLevel?: number;
      categoryId?: string | null;
      trackLots?: boolean;
    },
  ): Promise<Product> {
    return normProduct(
      await request<Raw>(`/products/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: input,
      }),
    );
  },
  archiveProduct(id: string): Promise<void> {
    return request<void>(`/products/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  async restoreProduct(id: string): Promise<Product> {
    return normProduct(
      await request<Raw>(`/products/${encodeURIComponent(id)}/restore`, { method: "POST" }),
    );
  },
  async stockMovements(productId: string): Promise<StockMovement[]> {
    const rows = await request<Raw[]>(
      `/products/${encodeURIComponent(productId)}/stock-movements`,
    );
    return (Array.isArray(rows) ? rows : []).map(normMovement);
  },
  async productLots(productId: string): Promise<ProductLot[]> {
    const rows = await request<Raw[]>(`/products/${encodeURIComponent(productId)}/lots`);
    return (Array.isArray(rows) ? rows : []).map((l) => ({
      id: String(l.id),
      lotNumber: String(l.lotNumber ?? ""),
      expiryDate:
        typeof l.expiryDate === "string" && l.expiryDate ? l.expiryDate : null,
      quantity: num(l.quantity as string | number),
      warehouseId: (l.warehouseId as string | null) ?? null,
      warehouseName: (l.warehouseName as string | null) ?? null,
    }));
  },
  async createStockMovement(
    productId: string,
    input: {
      quantity: number;
      reason: string;
      warehouseId?: string;
      lotNumber?: string;
      expiryDate?: string;
    },
  ): Promise<StockMovement> {
    return normMovement(
      await request<Raw>(`/products/${encodeURIComponent(productId)}/stock-movements`, {
        method: "POST",
        body: input,
      }),
    );
  },
  importProducts(rows: ImportRowInput[], warehouseId?: string): Promise<ImportResult> {
    return request<ImportResult>("/products/import", {
      method: "POST",
      body: { rows, ...(warehouseId ? { warehouseId } : {}) },
    });
  },
  async categories(): Promise<Category[]> {
    const rows = await request<Raw[]>("/categories");
    return (Array.isArray(rows) ? rows : []).map((c) => ({
      id: String(c.id),
      name: String(c.name ?? ""),
      productCount: num(c.productCount as string | number),
    }));
  },
  createCategory(name: string): Promise<Category> {
    return request<Category>("/categories", { method: "POST", body: { name } });
  },
  updateCategory(id: string, name: string): Promise<Category> {
    return request<Category>(`/categories/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: { name },
    });
  },
  deleteCategory(id: string): Promise<void> {
    return request<void>(`/categories/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  /* customers */
  async customers(q?: string): Promise<Customer[]> {
    const qs = new URLSearchParams({ includeArchived: "true" });
    if (q) qs.set("q", q);
    const suffix = `?${qs.toString()}`;
    const rows = await request<Raw[]>(`/customers${suffix}`);
    return (Array.isArray(rows) ? rows : []).map(normCustomer);
  },
  async createCustomer(input: {
    name: string;
    email?: string;
    phone?: string;
    address?: string;
    discountPercent?: number;
  }): Promise<Customer> {
    return normCustomer(await request<Raw>("/customers", { method: "POST", body: input }));
  },
  async updateCustomer(
    id: string,
    input: { name?: string; email?: string; phone?: string; address?: string; discountPercent?: number },
  ): Promise<Customer> {
    return normCustomer(
      await request<Raw>(`/customers/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: input,
      }),
    );
  },
  archiveCustomer(id: string): Promise<void> {
    return request<void>(`/customers/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  async customer360(id: string): Promise<Customer360> {
    return normCustomer360(
      await request<Raw>(`/customers/${encodeURIComponent(id)}/360`),
    );
  },
  async updateCustomerNotes(id: string, notes: string | null): Promise<void> {
    await request<unknown>(`/customers/${encodeURIComponent(id)}/notes`, {
      method: "PATCH",
      body: { notes },
    });
  },

  /* orders */
  async orders(status?: "CONFIRMED" | "CANCELLED"): Promise<Order[]> {
    const suffix = status ? `?status=${status}` : "";
    const rows = await request<Raw[]>(`/orders${suffix}`);
    return (Array.isArray(rows) ? rows : []).map(normOrder);
  },
  async createOrder(input: {
    customerId: string;
    items: { productId: string; quantity: number }[];
    idempotencyKey: string;
    warehouseId?: string;
    promoCode?: string;
  }): Promise<Order> {
    return normOrder(await request<Raw>("/orders", { method: "POST", body: input }));
  },
  async cancelOrder(id: string): Promise<Order> {
    return normOrder(
      await request<Raw>(`/orders/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
    );
  },

  /* members & organization */
  async members(): Promise<Member[]> {
    const rows = await request<Raw[]>("/members");
    return (Array.isArray(rows) ? rows : []).map((m) => ({
      userId: String(m.userId),
      fullName: String(m.fullName ?? ""),
      email: String(m.email ?? ""),
      role: (m.role as Role) ?? "VIEWER",
      joinedAt: String(m.joinedAt ?? ""),
    }));
  },
  addMember(input: { email: string; role: Role }): Promise<unknown> {
    return request("/members", { method: "POST", body: input });
  },
  updateMemberRole(userId: string, role: Role): Promise<unknown> {
    return request(`/members/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      body: { role },
    });
  },
  removeMember(userId: string): Promise<void> {
    return request<void>(`/members/${encodeURIComponent(userId)}`, { method: "DELETE" });
  },
  organization(): Promise<Organization> {
    return request<Organization>("/organization");
  },
  updateOrganization(name: string): Promise<Organization> {
    return request<Organization>("/organization", { method: "PATCH", body: { name } });
  },


  /* warehouses, transfers, counts */
  async warehouses(): Promise<Warehouse[]> {
    const rows = await request<Raw[]>("/warehouses");
    return (Array.isArray(rows) ? rows : []).map(normWarehouse);
  },
  async createWarehouse(input: { name: string; code?: string }): Promise<Warehouse> {
    return normWarehouse(await request<Raw>("/warehouses", { method: "POST", body: input }));
  },
  async updateWarehouse(
    id: string,
    input: { name?: string; code?: string },
  ): Promise<Warehouse> {
    return normWarehouse(
      await request<Raw>(`/warehouses/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: input,
      }),
    );
  },
  archiveWarehouse(id: string): Promise<void> {
    return request<void>(`/warehouses/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  async setDefaultWarehouse(id: string): Promise<Warehouse> {
    return normWarehouse(
      await request<Raw>(`/warehouses/${encodeURIComponent(id)}/default`, { method: "POST" }),
    );
  },
  transferStock(input: {
    productId: string;
    fromWarehouseId: string;
    toWarehouseId: string;
    quantity: number;
    reason?: string;
  }): Promise<unknown> {
    return request("/stock/transfers", { method: "POST", body: input });
  },
  async stockCountPreview(input: {
    warehouseId: string;
    lines: { productId: string; countedQty: number }[];
  }): Promise<StockCountLine[]> {
    const res = await request<Raw | Raw[]>("/stock/counts/preview", {
      method: "POST",
      body: input,
    });
    const rows = Array.isArray(res)
      ? res
      : Array.isArray((res as Raw)?.lines)
        ? ((res as Raw).lines as Raw[])
        : [];
    return rows.map((l) => ({
      productId: String(l.productId ?? ""),
      productName: String(l.productName ?? ""),
      sku: String(l.sku ?? ""),
      currentQty: num(l.currentQty as string | number),
      countedQty: num(l.countedQty as string | number),
      variance:
        l.variance !== undefined
          ? num(l.variance as string | number)
          : num(l.countedQty as string | number) - num(l.currentQty as string | number),
    }));
  },
  applyStockCount(input: {
    warehouseId: string;
    lines: { productId: string; countedQty: number }[];
  }): Promise<unknown> {
    return request("/stock/counts/apply", { method: "POST", body: input });
  },

  /* suppliers & purchase orders */
  async suppliers(): Promise<Supplier[]> {
    const rows = await request<Raw[]>("/suppliers");
    return (Array.isArray(rows) ? rows : []).map(normSupplier);
  },
  async createSupplier(input: {
    name: string;
    email?: string;
    phone?: string;
    address?: string;
    ice?: string;
  }): Promise<Supplier> {
    return normSupplier(await request<Raw>("/suppliers", { method: "POST", body: input }));
  },
  async updateSupplier(
    id: string,
    input: { name?: string; email?: string; phone?: string; address?: string; ice?: string },
  ): Promise<Supplier> {
    return normSupplier(
      await request<Raw>(`/suppliers/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: input,
      }),
    );
  },
  archiveSupplier(id: string): Promise<void> {
    return request<void>(`/suppliers/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  async purchaseOrders(): Promise<PurchaseOrder[]> {
    const rows = await request<Raw[]>("/purchase-orders");
    return (Array.isArray(rows) ? rows : []).map(normPurchaseOrder);
  },
  async purchaseOrder(id: string): Promise<PurchaseOrder> {
    return normPurchaseOrder(
      await request<Raw>(`/purchase-orders/${encodeURIComponent(id)}`),
    );
  },
  async createPurchaseOrder(input: {
    supplierId: string;
    items: { productId: string; quantity: number; unitCost: number }[];
  }): Promise<PurchaseOrder> {
    return normPurchaseOrder(
      await request<Raw>("/purchase-orders", { method: "POST", body: input }),
    );
  },
  async updatePurchaseOrder(
    id: string,
    input: {
      supplierId?: string;
      items?: { productId: string; quantity: number; unitCost: number }[];
    },
  ): Promise<PurchaseOrder> {
    return normPurchaseOrder(
      await request<Raw>(`/purchase-orders/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: input,
      }),
    );
  },
  async purchaseOrderAction(
    id: string,
    action: "submit" | "approve" | "cancel",
  ): Promise<PurchaseOrder> {
    return normPurchaseOrder(
      await request<Raw>(`/purchase-orders/${encodeURIComponent(id)}/${action}`, {
        method: "POST",
      }),
    );
  },
  async receivePurchaseOrder(
    id: string,
    input: {
      warehouseId: string;
      lines: {
        itemId: string;
        quantity: number;
        lotNumber?: string;
        expiryDate?: string;
      }[];
    },
  ): Promise<PurchaseOrder> {
    return normPurchaseOrder(
      await request<Raw>(`/purchase-orders/${encodeURIComponent(id)}/receive`, {
        method: "POST",
        body: input,
      }),
    );
  },

  /* invoices */
  async invoices(status?: InvoiceStatus): Promise<Invoice[]> {
    const suffix = status ? `?status=${status}` : "";
    const rows = await request<Raw[]>(`/invoices${suffix}`);
    return (Array.isArray(rows) ? rows : []).map(normInvoice);
  },
  async invoice(id: string): Promise<Invoice> {
    return normInvoice(await request<Raw>(`/invoices/${encodeURIComponent(id)}`));
  },
  async createInvoice(input: { orderId: string; dueDate?: string }): Promise<Invoice> {
    return normInvoice(await request<Raw>("/invoices", { method: "POST", body: input }));
  },
  async payInvoice(id: string): Promise<Invoice> {
    return normInvoice(
      await request<Raw>(`/invoices/${encodeURIComponent(id)}/pay`, { method: "POST" }),
    );
  },
  async cancelInvoice(id: string): Promise<Invoice> {
    return normInvoice(
      await request<Raw>(`/invoices/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
    );
  },
  invoicePdf(id: string, locale: Locale): Promise<Blob> {
    return requestBlob(`/invoices/${encodeURIComponent(id)}/pdf?locale=${locale}`);
  },

  /* delivery notes */
  async createDeliveryNote(orderId: string): Promise<DeliveryNote> {
    return normDeliveryNote(
      await request<Raw>(`/orders/${encodeURIComponent(orderId)}/delivery-note`, {
        method: "POST",
      }),
    );
  },
  async deliveryNotes(status?: DeliveryNoteStatus): Promise<DeliveryNote[]> {
    const suffix = status ? `?status=${status}` : "";
    const rows = await request<Raw[]>(`/delivery-notes${suffix}`);
    return (Array.isArray(rows) ? rows : []).map(normDeliveryNote);
  },
  async deliveryNote(id: string): Promise<DeliveryNote> {
    return normDeliveryNote(
      await request<Raw>(`/delivery-notes/${encodeURIComponent(id)}`),
    );
  },
  deliveryNotePdf(id: string, locale: Locale): Promise<Blob> {
    return requestBlob(`/delivery-notes/${encodeURIComponent(id)}/pdf?locale=${locale}`);
  },
  async deliverDeliveryNote(id: string, receivedBy: string): Promise<DeliveryNote> {
    return normDeliveryNote(
      await request<Raw>(`/delivery-notes/${encodeURIComponent(id)}/deliver`, {
        method: "POST",
        body: { receivedBy },
      }),
    );
  },
  async cancelDeliveryNote(id: string): Promise<DeliveryNote> {
    return normDeliveryNote(
      await request<Raw>(`/delivery-notes/${encodeURIComponent(id)}/cancel`, {
        method: "POST",
      }),
    );
  },

  /* returns & credit notes (round 4) */
  async returns(params: { status?: ReturnStatus; orderId?: string } = {}): Promise<CustomerReturn[]> {
    const qs = new URLSearchParams();
    if (params.status) qs.set("status", params.status);
    if (params.orderId) qs.set("orderId", params.orderId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const rows = await request<Raw[]>(`/returns${suffix}`);
    return (Array.isArray(rows) ? rows : []).map(normReturn);
  },
  async createReturn(input: {
    orderId: string;
    warehouseId?: string;
    reason?: string;
    items: { orderItemId: string; quantity: number; condition: ReturnCondition }[];
  }): Promise<CustomerReturn> {
    return normReturn(await request<Raw>("/returns", { method: "POST", body: input }));
  },
  async cancelReturn(id: string): Promise<CustomerReturn> {
    return normReturn(
      await request<Raw>(`/returns/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
    );
  },
  returnPdf(id: string, locale: Locale): Promise<Blob> {
    // Credit-note PDF takes ?lang= (unlike invoices' ?locale=).
    return requestBlob(`/returns/${encodeURIComponent(id)}/pdf?lang=${locale}`);
  },

  /* expenses & treasury */
  async expenses(
    params: { category?: ExpenseCategory; from?: string; to?: string } = {},
  ): Promise<Expense[]> {
    // The API paginates ({ items, total, page, pageSize }); the treasury
    // screen has no pager, so walk the pages (bounded) instead of
    // silently showing only the first page.
    const items: Raw[] = [];
    for (let page = 1; page <= 20; page++) {
      const qs = new URLSearchParams();
      if (params.category) qs.set("category", params.category);
      if (params.from) qs.set("from", params.from);
      if (params.to) qs.set("to", params.to);
      qs.set("page", String(page));
      qs.set("pageSize", "100");
      const res = await request<Raw | Raw[]>(`/expenses?${qs.toString()}`);
      const rows = Array.isArray(res)
        ? res
        : Array.isArray(res?.items)
          ? (res.items as Raw[])
          : [];
      items.push(...rows);
      const total = Array.isArray(res) ? rows.length : num(res?.total as string | number);
      if (rows.length === 0 || items.length >= total) break;
    }
    return items.map(normExpense);
  },
  async createExpense(input: {
    category: ExpenseCategory;
    label: string;
    amount: number;
    date: string;
    paymentMethod: PaymentMethod;
    supplierId?: string;
    note?: string;
  }): Promise<Expense> {
    return normExpense(await request<Raw>("/expenses", { method: "POST", body: input }));
  },
  async updateExpense(
    id: string,
    input: {
      category?: ExpenseCategory;
      label?: string;
      amount?: number;
      date?: string;
      paymentMethod?: PaymentMethod;
      supplierId?: string | null;
      note?: string | null;
    },
  ): Promise<Expense> {
    return normExpense(
      await request<Raw>(`/expenses/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: input,
      }),
    );
  },
  deleteExpense(id: string): Promise<void> {
    return request<void>(`/expenses/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  async treasurySummary(days: 30 | 90 | 365): Promise<TreasurySummary> {
    const r = await request<Raw>(`/treasury/summary?days=${days}`);
    const byCategory = Array.isArray(r.expensesByCategory)
      ? (r.expensesByCategory as Raw[])
      : [];
    const byDay = Array.isArray(r.byDay) ? (r.byDay as Raw[]) : [];
    return {
      invoicedRevenue: num(r.invoicedRevenue as string | number),
      paidRevenue: num(r.paidRevenue as string | number),
      unpaidReceivables: num(r.unpaidReceivables as string | number),
      cogs: num(r.cogs as string | number),
      grossMargin: num(r.grossMargin as string | number),
      expensesTotal: num(r.expensesTotal as string | number),
      // API contract: category rows carry `amount` (not `total`) and
      // byDay rows carry `paidRevenue` (the chart's "Encaissé" series).
      // Reading the wrong names zeroed every category, so the card
      // showed its empty state while expensesTotal was non-zero.
      expensesByCategory: byCategory.map((c) => ({
        category: normExpenseCategory(c.category),
        total: num((c.amount ?? c.total) as string | number),
      })),
      netProfit: num(r.netProfit as string | number),
      cashPositionEstimate: num(r.cashPositionEstimate as string | number),
      byDay: byDay.map((day) => ({
        date: String(day.date ?? ""),
        revenue: num((day.paidRevenue ?? day.revenue) as string | number),
        expenses: num(day.expenses as string | number),
      })),
    };
  },

  /* notifications */
  async notifications(
    unreadOnly = false,
  ): Promise<{ items: AppNotification[]; unreadCount: number }> {
    const suffix = unreadOnly ? "?unreadOnly=true" : "";
    const res = await request<Raw>(`/notifications${suffix}`);
    // API contract: { notifications, unreadCount } (not `items`).
    const rows = Array.isArray(res?.notifications)
      ? (res.notifications as Raw[])
      : Array.isArray(res?.items)
        ? (res.items as Raw[])
        : [];
    const items = rows.map(normNotification);
    return {
      items,
      unreadCount:
        res?.unreadCount !== undefined
          ? num(res.unreadCount as string | number)
          : items.filter((n) => !n.readAt).length,
    };
  },
  markNotificationRead(id: string): Promise<unknown> {
    return request(`/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
  },
  markAllNotificationsRead(): Promise<unknown> {
    return request("/notifications/read-all", { method: "POST" });
  },

  /* reports, audit, backup, org settings */
  async marginReport(days: 7 | 30 | 90): Promise<MarginReport> {
    const r = await request<Raw>(`/reports/margin?days=${days}`);
    const totals = (r.totals ?? {}) as Raw;
    return {
      period: String(r.period ?? days),
      totals: {
        revenue: num(totals.revenue as string | number),
        cost: num(totals.cost as string | number),
        margin: num(totals.margin as string | number),
        marginPct: num(totals.marginPct as string | number),
        orders: num(totals.orders as string | number),
      },
      byCustomer: (Array.isArray(r.byCustomer) ? (r.byCustomer as Raw[]) : []).map(
        normMarginRow,
      ),
      byCategory: (Array.isArray(r.byCategory) ? (r.byCategory as Raw[]) : []).map(
        normMarginRow,
      ),
      byDay: (Array.isArray(r.byDay) ? (r.byDay as Raw[]) : []).map((day) => ({
        date: String(day.date ?? ""),
        revenue: num(day.revenue as string | number),
        cost: num(day.cost as string | number),
        margin: num(day.margin as string | number),
      })),
    };
  },
  async auditLog(params: {
    action?: string;
    entity?: string;
    actorId?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: AuditEntry[]; total: number; page: number; pageSize: number }> {
    const qs = new URLSearchParams();
    if (params.action) qs.set("action", params.action);
    if (params.entity) qs.set("entity", params.entity);
    if (params.actorId) qs.set("actorId", params.actorId);
    qs.set("page", String(params.page ?? 1));
    qs.set("pageSize", String(params.pageSize ?? 20));
    const res = await request<Raw>(`/audit?${qs.toString()}`);
    const items = (Array.isArray(res?.items) ? (res.items as Raw[]) : []).map((a) => ({
      id: String(a.id),
      actorId: (a.actorId as string | null) ?? null,
      actorName: String(a.actorName ?? ""),
      action: String(a.action ?? ""),
      entity: String(a.entity ?? ""),
      entityId: (a.entityId as string | null) ?? null,
      metadata: a.metadata ?? null,
      createdAt: String(a.createdAt ?? ""),
    }));
    return {
      items,
      total: num(res?.total as string | number) || items.length,
      page: num(res?.page as string | number) || (params.page ?? 1),
      pageSize: num(res?.pageSize as string | number) || (params.pageSize ?? 20),
    };
  },
  backupExport(includeAudit: boolean): Promise<Blob> {
    return requestBlob(`/backup/export?includeAudit=${includeAudit ? "true" : "false"}`);
  },
  async backupImport(backup: unknown): Promise<BackupImportResult> {
    const res = await request<Raw>("/backup/import", { method: "POST", body: { backup } });
    const countsRaw =
      res?.counts && typeof res.counts === "object" ? (res.counts as Raw) : {};
    const counts: Record<string, number> = {};
    for (const [k, v] of Object.entries(countsRaw)) counts[k] = num(v as string | number);
    return { organizationId: String(res?.organizationId ?? ""), counts };
  },
  async orgSettings(): Promise<OrgSettings> {
    return normOrgSettings(await request<Raw>("/organizations/current/settings"));
  },
  async updateOrgSettings(input: Partial<OrgSettings>): Promise<OrgSettings> {
    return normOrgSettings(
      await request<Raw>("/organizations/current/settings", { method: "PATCH", body: input }),
    );
  },

  /* AI copilot */
  async aiStatus(): Promise<AiStatus> {
    const raw = await request<Raw>("/ai/status");
    return {
      mode: raw.mode === "gemini" ? "gemini" : "not_configured",
      model: typeof raw.model === "string" && raw.model ? raw.model : undefined,
      tools: Array.isArray(raw.tools)
        ? raw.tools.filter((t): t is string => typeof t === "string")
        : [],
      languages: Array.isArray(raw.languages)
        ? raw.languages.filter(
            (l): l is AiLanguage => l === "fr" || l === "en" || l === "darija",
          )
        : [],
    };
  },
  async aiAsk(question: string, locale: Locale): Promise<AiAnswer> {
    return normAiAnswer(
      await request<Raw>("/ai/ask", { method: "POST", body: { question, locale } }),
    );
  },

  /* promo codes */
  async promos(): Promise<PromoCode[]> {
    const rows = await request<Raw[]>("/promo-codes");
    return (Array.isArray(rows) ? rows : []).map(normPromo);
  },
  async createPromo(input: PromoCodeInput): Promise<PromoCode> {
    return normPromo(await request<Raw>("/promo-codes", { method: "POST", body: input }));
  },
  async updatePromo(id: string, input: Partial<PromoCodeInput>): Promise<PromoCode> {
    return normPromo(
      await request<Raw>(`/promo-codes/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: input,
      }),
    );
  },
  deletePromo(id: string): Promise<void> {
    return request<void>(`/promo-codes/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  /* HR & payroll (money fields stay 2-decimal strings, API convention) */
  employees(includeArchived?: boolean): Promise<Raw[]> {
    return request<Raw[]>(`/hr/employees${includeArchived ? "?includeArchived=true" : ""}`);
  },
  createEmployee(input: Raw): Promise<Raw> {
    return request<Raw>("/hr/employees", { method: "POST", body: input });
  },
  updateEmployee(id: string, input: Raw): Promise<Raw> {
    return request<Raw>(`/hr/employees/${encodeURIComponent(id)}`, { method: "PATCH", body: input });
  },
  archiveEmployee(id: string): Promise<Raw> {
    return request<Raw>(`/hr/employees/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  restoreEmployee(id: string): Promise<Raw> {
    return request<Raw>(`/hr/employees/${encodeURIComponent(id)}/restore`, { method: "POST" });
  },
  attendance(year: number, month: number): Promise<Raw[]> {
    return request<Raw[]>(`/hr/attendance?year=${year}&month=${month}`);
  },
  upsertAttendance(input: Raw): Promise<Raw> {
    return request<Raw>("/hr/attendance", { method: "PUT", body: input });
  },
  leaveRequests(): Promise<Raw[]> {
    return request<Raw[]>("/hr/leave-requests");
  },
  createLeaveRequest(input: Raw): Promise<Raw> {
    return request<Raw>("/hr/leave-requests", { method: "POST", body: input });
  },
  approveLeaveRequest(id: string): Promise<Raw> {
    return request<Raw>(`/hr/leave-requests/${encodeURIComponent(id)}/approve`, { method: "POST" });
  },
  rejectLeaveRequest(id: string): Promise<Raw> {
    return request<Raw>(`/hr/leave-requests/${encodeURIComponent(id)}/reject`, { method: "POST" });
  },
  payrollRuns(): Promise<Raw[]> {
    return request<Raw[]>("/hr/payroll-runs");
  },
  createPayrollRun(input: { periodYear: number; periodMonth: number }): Promise<Raw> {
    return request<Raw>("/hr/payroll-runs", { method: "POST", body: input });
  },
  payrollRun(id: string): Promise<Raw> {
    return request<Raw>(`/hr/payroll-runs/${encodeURIComponent(id)}`);
  },
  finalizePayrollRun(id: string): Promise<Raw> {
    return request<Raw>(`/hr/payroll-runs/${encodeURIComponent(id)}/finalize`, { method: "POST" });
  },
  payslipPdf(id: string, locale: Locale): Promise<Blob> {
    return requestBlob(`/hr/payslips/${encodeURIComponent(id)}/pdf?locale=${locale}`);
  },
  employeeDocuments(employeeId: string): Promise<Raw[]> {
    return request<Raw[]>(`/hr/employees/${encodeURIComponent(employeeId)}/documents`);
  },
  uploadEmployeeDocument(
    employeeId: string,
    input: { name: string; mimeType: string; dataBase64: string },
  ): Promise<Raw> {
    return request<Raw>(`/hr/employees/${encodeURIComponent(employeeId)}/documents`, {
      method: "POST",
      body: input,
    });
  },
  downloadEmployeeDocument(id: string): Promise<Blob> {
    return requestBlob(`/hr/documents/${encodeURIComponent(id)}/download`);
  },
  deleteEmployeeDocument(id: string): Promise<unknown> {
    return request<unknown>(`/hr/documents/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
};

/** Human-readable message for an unknown thrown error, honouring i18n. */
export function errorMessage(
  err: unknown,
  dict: { common: { genericError: string; apiUnavailable: string } },
): string {
  if (err instanceof ApiError) {
    if (err.isNetwork) return dict.common.apiUnavailable;
    if (err.message && err.message !== "network") return err.message;
  }
  return dict.common.genericError;
}
