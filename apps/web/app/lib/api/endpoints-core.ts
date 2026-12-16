/** Auth, dashboard, products/categories and customers endpoints. Spread into `api` by ./index. */
import { rawRequest, refreshSession, request, setAccessToken } from "./client";
import { normProduct, normCustomer, normOrder, normMovement, normCustomer360, dashboardExtras, Raw } from "./normalize";
import { num } from "../format";
import type {
  Session,
  Category,
  Product,
  StockMovement,
  Customer,
  DashboardSummary,
  ImportRowInput,
  ProductLot,
  ImportResult,
  Customer360,
} from "./types";

export const coreEndpoints = {
  /* auth */
  /**
   * Registration issues NO session: the account must verify its
   * email first. The response is a generic message (same whether
   * or not the email was already registered).
   */
  async register(input: {
    fullName: string;
    email: string;
    password: string;
    organizationName: string;
  }): Promise<{ message: string; emailVerificationRequired: true }> {
    return rawRequest("/auth/register", {
      method: "POST",
      body: input,
    });
  },
  async login(input: { email: string; password: string }): Promise<Session> {
    const session = await rawRequest<Session>("/auth/login", { method: "POST", body: input });
    setAccessToken(session.accessToken);
    return session;
  },
  refresh: refreshSession,
  async logout(): Promise<void> {
    try {
      await rawRequest<void>("/auth/logout", { method: "POST" });
    } finally {
      setAccessToken(null);
    }
  },
  async switchOrganization(organizationId: string): Promise<Session> {
    const session = await request<Session>("/auth/switch-organization", {
      method: "POST",
      body: { organizationId },
    });
    setAccessToken(session.accessToken);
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
};
