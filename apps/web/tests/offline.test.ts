import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Offline queue/sync tests: IndexedDB is faked in memory (the wrapper
 * in app/lib/offline.ts is exercised for real) and the API module is
 * mocked so sync outcomes (success / rejection / 401 / network) are
 * scripted per test.
 */

const mocks = vi.hoisted(() => {
  class ApiError extends Error {
    status: number;
    isNetwork: boolean;
    constructor(message: string, status: number, isNetwork = false) {
      super(message);
      this.status = status;
      this.isNetwork = isNetwork;
    }
  }
  return {
    ApiError,
    api: {
      createOrder: vi.fn(),
      createStockMovement: vi.fn(),
      products: vi.fn(),
      customers: vi.fn(),
      warehouses: vi.fn(),
    },
  };
});

vi.mock("../app/lib/api", () => ({ ApiError: mocks.ApiError, api: mocks.api }));

/* ------------------------------------------------------- fake IndexedDB */

type StoreData = Map<unknown, unknown>;

function fakeIndexedDb() {
  const stores = new Map<string, { data: StoreData; keyPath?: string }>();
  const request = <T>(produce: () => T) => {
    const req: Record<string, unknown> = {};
    queueMicrotask(() => {
      try {
        req.result = produce();
        (req.onsuccess as (() => void) | undefined)?.();
      } catch (err) {
        req.error = err;
        (req.onerror as (() => void) | undefined)?.();
      }
    });
    return req;
  };
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string, options?: { keyPath?: string }) => {
      stores.set(name, { data: new Map(), keyPath: options?.keyPath });
    },
    transaction: (storeName: string) => ({
      onerror: undefined,
      objectStore: () => {
        const store = stores.get(storeName);
        if (!store) throw new Error(`no store ${storeName}`);
        return {
          put: (value: Record<string, unknown>, key?: unknown) =>
            request(() => {
              store.data.set(key ?? value[store.keyPath ?? "id"], value);
              return key;
            }),
          get: (key: unknown) => request(() => store.data.get(key)),
          getAll: () => request(() => [...store.data.values()]),
          delete: (key: unknown) => request(() => void store.data.delete(key)),
          clear: () => request(() => void store.data.clear()),
        };
      },
    }),
  };
  return {
    open: () => {
      const req: Record<string, unknown> = { result: db };
      queueMicrotask(() => {
        (req.onupgradeneeded as (() => void) | undefined)?.();
        (req.onsuccess as (() => void) | undefined)?.();
      });
      return req;
    },
  };
}

type OfflineModule = typeof import("../app/lib/offline");
type QueuedOrder = import("../app/lib/offline").QueuedOrder;
type QueuedStockMovement = import("../app/lib/offline").QueuedStockMovement;

async function freshOffline(): Promise<OfflineModule> {
  vi.resetModules();
  vi.stubGlobal("window", { indexedDB: fakeIndexedDb() });
  vi.stubGlobal("navigator", { onLine: true });
  return import("../app/lib/offline");
}

function queuedOrder(overrides: Partial<QueuedOrder> = {}): QueuedOrder {
  return {
    kind: "order",
    id: "order-1",
    organizationId: "org1",
    createdAt: "2026-12-16T10:00:00.000Z",
    status: "pending",
    attempts: 0,
    lastAttemptAt: null,
    lastError: null,
    customerId: "cust1",
    customerName: "Sara",
    warehouseId: null,
    warehouseName: null,
    items: [
      { productId: "p1", productName: "Thé", sku: "THE-1", quantity: 2, unitPrice: 12.5 },
    ],
    estimatedTotal: 25,
    ...overrides,
  };
}

function queuedMovement(
  overrides: Partial<QueuedStockMovement> = {},
): QueuedStockMovement {
  return {
    kind: "stockMovement",
    id: "move-1",
    organizationId: "org1",
    createdAt: "2026-12-16T10:00:00.000Z",
    status: "pending",
    attempts: 0,
    lastAttemptAt: null,
    lastError: null,
    productId: "p1",
    productName: "Thé",
    sku: "THE-1",
    quantity: 5,
    reason: "restock",
    warehouseId: "w1",
    warehouseName: "Main",
    ...overrides,
  };
}

beforeEach(() => {
  for (const fn of Object.values(mocks.api)) fn.mockReset();
  mocks.api.products.mockResolvedValue([]);
  mocks.api.customers.mockResolvedValue([]);
  mocks.api.warehouses.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("queue storage", () => {
  it("lists queued items oldest first, scoped by organization", async () => {
    const offline = await freshOffline();
    await offline.enqueue(queuedOrder({ id: "b", createdAt: "2026-12-16T11:00:00Z" }));
    await offline.enqueue(queuedOrder({ id: "a", createdAt: "2026-12-16T09:00:00Z" }));
    await offline.enqueue(queuedOrder({ id: "other", organizationId: "org2" }));
    expect((await offline.listQueue("org1")).map((i) => i.id)).toEqual(["a", "b"]);
    expect(await offline.listQueue()).toHaveLength(3);
  });

  it("discardQueued removes one entry", async () => {
    const offline = await freshOffline();
    await offline.enqueue(queuedOrder());
    await offline.discardQueued("order-1");
    expect(await offline.listQueue("org1")).toEqual([]);
  });

  it("notifies subscribers and survives broken listeners", async () => {
    const offline = await freshOffline();
    const listener = vi.fn();
    const unsubscribe = offline.subscribeOffline(listener);
    offline.subscribeOffline(() => {
      throw new Error("broken listener");
    });
    await offline.enqueue(queuedOrder());
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    listener.mockClear();
    await offline.discardQueued("order-1");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("catalogue snapshot", () => {
  it("save/load round-trips with a syncedAt stamp", async () => {
    const offline = await freshOffline();
    expect(await offline.loadCatalogue()).toBeNull();
    await offline.saveCatalogue({
      organizationId: "org1",
      products: [],
      customers: [],
      warehouses: [],
    });
    const loaded = await offline.loadCatalogue();
    expect(loaded?.organizationId).toBe("org1");
    expect(loaded?.syncedAt).toBeTruthy();
  });

  it("refreshCatalogueCache caches only non-archived rows", async () => {
    const offline = await freshOffline();
    mocks.api.products.mockResolvedValue([
      { id: "p1", archivedAt: null },
      { id: "p2", archivedAt: "2026-01-01" },
    ]);
    mocks.api.customers.mockResolvedValue([{ id: "c1", archivedAt: null }]);
    mocks.api.warehouses.mockRejectedValue(new Error("old backend"));
    await offline.refreshCatalogueCache("org1");
    const loaded = await offline.loadCatalogue();
    expect(loaded?.products.map((p) => p.id)).toEqual(["p1"]);
    expect(loaded?.customers.map((c) => c.id)).toEqual(["c1"]);
    expect(loaded?.warehouses).toEqual([]);
  });

  it("clearOfflineData wipes catalogue and queue (logout)", async () => {
    const offline = await freshOffline();
    await offline.saveCatalogue({
      organizationId: "org1",
      products: [],
      customers: [],
      warehouses: [],
    });
    await offline.enqueue(queuedOrder());
    await offline.clearOfflineData();
    expect(await offline.loadCatalogue()).toBeNull();
    expect(await offline.listQueue()).toEqual([]);
  });
});

describe("syncQueue", () => {
  it("replays an order with its idempotency key and dequeues it", async () => {
    const offline = await freshOffline();
    mocks.api.createOrder.mockResolvedValue({ id: "srv1" });
    await offline.enqueue(queuedOrder());
    const result = await offline.syncQueue("org1");
    expect(result).toEqual({ synced: 1, failed: 0, stopped: false });
    expect(mocks.api.createOrder).toHaveBeenCalledWith({
      customerId: "cust1",
      items: [{ productId: "p1", quantity: 2 }],
      idempotencyKey: "order-1",
      warehouseId: undefined,
    });
    expect(await offline.listQueue("org1")).toEqual([]);
  });

  it("sends lot/expiry only for positive stock movements", async () => {
    const offline = await freshOffline();
    mocks.api.createStockMovement.mockResolvedValue({});
    await offline.enqueue(
      queuedMovement({ lotNumber: "LOT-9", expiryDate: "2027-01-01" }),
    );
    await offline.enqueue(
      queuedMovement({ id: "move-2", quantity: -3, lotNumber: "LOT-9" }),
    );
    const result = await offline.syncQueue("org1");
    expect(result.synced).toBe(2);
    expect(mocks.api.createStockMovement).toHaveBeenNthCalledWith(1, "p1", {
      quantity: 5,
      reason: "restock",
      warehouseId: "w1",
      lotNumber: "LOT-9",
      expiryDate: "2027-01-01",
    });
    expect(mocks.api.createStockMovement).toHaveBeenNthCalledWith(2, "p1", {
      quantity: -3,
      reason: "restock",
      warehouseId: "w1",
    });
  });

  it("keeps server rejections as failed items with the server message", async () => {
    const offline = await freshOffline();
    mocks.api.createOrder.mockRejectedValue(
      new mocks.ApiError("Insufficient stock", 400),
    );
    await offline.enqueue(queuedOrder());
    const result = await offline.syncQueue("org1");
    expect(result).toEqual({ synced: 0, failed: 1, stopped: false });
    const [entry] = await offline.listQueue("org1");
    expect(entry).toMatchObject({
      status: "failed",
      attempts: 1,
      lastError: "Insufficient stock",
      uncertain: false,
    });
    expect(entry.lastAttemptAt).toBeTruthy();
  });

  it("stops on 401 and leaves entries pending for after sign-in", async () => {
    const offline = await freshOffline();
    mocks.api.createOrder.mockRejectedValue(new mocks.ApiError("expired", 401));
    await offline.enqueue(queuedOrder());
    await offline.enqueue(queuedOrder({ id: "order-2" }));
    const result = await offline.syncQueue("org1");
    expect(result).toEqual({ synced: 0, failed: 0, stopped: true });
    expect(mocks.api.createOrder).toHaveBeenCalledTimes(1);
    const queue = await offline.listQueue("org1");
    expect(queue.every((i) => i.status === "pending" && i.lastError === null)).toBe(true);
  });

  it("network failure keeps orders pending but marks movements uncertain", async () => {
    const offline = await freshOffline();
    mocks.api.createOrder.mockRejectedValue(new mocks.ApiError("network", 0, true));
    await offline.enqueue(queuedOrder());
    expect(await offline.syncQueue("org1")).toEqual({
      synced: 0,
      failed: 0,
      stopped: true,
    });
    expect((await offline.listQueue("org1"))[0].status).toBe("pending");

    const offline2 = await freshOffline();
    mocks.api.createStockMovement.mockRejectedValue(
      new mocks.ApiError("network", 0, true),
    );
    await offline2.enqueue(queuedMovement());
    expect(await offline2.syncQueue("org1")).toEqual({
      synced: 0,
      failed: 1,
      stopped: true,
    });
    expect((await offline2.listQueue("org1"))[0]).toMatchObject({
      status: "failed",
      uncertain: true,
    });
  });

  it("does not auto-retry failed items unless asked", async () => {
    const offline = await freshOffline();
    mocks.api.createOrder.mockResolvedValue({ id: "srv1" });
    await offline.enqueue(queuedOrder({ status: "failed", lastError: "boom" }));
    expect((await offline.syncQueue("org1")).synced).toBe(0);
    expect(mocks.api.createOrder).not.toHaveBeenCalled();
    expect((await offline.syncQueue("org1", { onlyId: "order-1" })).synced).toBe(1);
  });

  it("dedupes concurrent sync runs", async () => {
    const offline = await freshOffline();
    mocks.api.createOrder.mockResolvedValue({ id: "srv1" });
    await offline.enqueue(queuedOrder());
    const [a, b] = await Promise.all([
      offline.syncQueue("org1"),
      offline.syncQueue("org1"),
    ]);
    expect(a).toBe(b);
    expect(mocks.api.createOrder).toHaveBeenCalledTimes(1);
  });
});

describe("isOnline", () => {
  it("reflects navigator.onLine", async () => {
    const offline = await freshOffline();
    expect(offline.isOnline()).toBe(true);
    vi.stubGlobal("navigator", { onLine: false });
    expect(offline.isOnline()).toBe(false);
  });
});
