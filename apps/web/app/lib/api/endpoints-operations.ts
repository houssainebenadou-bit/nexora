/** Orders, members/organization, warehouses and procurement endpoints. Spread into `api` by ./index. */
import { request } from "./client";
import { normOrder, normWarehouse, normSupplier, normPurchaseOrder, Raw } from "./normalize";
import { num } from "../format";
import type {
  Role,
  Organization,
  Order,
  Member,
  Warehouse,
  StockCountLine,
  Supplier,
  PurchaseOrder,
} from "./types";

export const operationsEndpoints = {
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
};
