/** Invoices, delivery notes, returns, expenses/treasury, notifications. Spread into `api` by ./index. */
import { request, requestBlob } from "./client";
import { normInvoice, normDeliveryNote, normExpenseCategory, normExpense, normNotification, normReturn, Raw } from "./normalize";
import { num } from "../format";
import type { Locale } from "../i18n";
import type {
  InvoiceStatus,
  Invoice,
  DeliveryNoteStatus,
  DeliveryNote,
  ExpenseCategory,
  PaymentMethod,
  Expense,
  TreasurySummary,
  AppNotification,
  ReturnStatus,
  ReturnCondition,
  CustomerReturn,
} from "./types";

export const financeEndpoints = {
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
};
