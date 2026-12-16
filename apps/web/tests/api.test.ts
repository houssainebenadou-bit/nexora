import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * API client tests: global fetch is mocked, the module is re-imported
 * per test so the in-memory access token / refresh state never leaks
 * between cases.
 */

type ApiModule = typeof import("../app/lib/api");

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
    blob: async () => new Blob(["x"]),
  } as Response;
}

function session(token = "tok-1") {
  return {
    accessToken: token,
    user: { id: "u1", email: "a@b.c", fullName: "A" },
    organization: { id: "org1", name: "Org" },
    role: "OWNER",
    memberships: [],
  };
}

async function freshApi(): Promise<ApiModule> {
  vi.resetModules();
  return import("../app/lib/api");
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("role permissions", () => {
  it("canWrite/canManage/isOwner follow the role ladder", async () => {
    const { canManage, canWrite, isOwner } = await freshApi();
    expect([canWrite("OWNER"), canWrite("ADMIN"), canWrite("MEMBER"), canWrite("VIEWER")])
      .toEqual([true, true, true, false]);
    expect([canManage("OWNER"), canManage("ADMIN"), canManage("MEMBER"), canManage("VIEWER")])
      .toEqual([true, true, false, false]);
    expect([isOwner("OWNER"), isOwner("ADMIN")]).toEqual([true, false]);
  });
});

describe("errorMessage", () => {
  it("maps network / server / unknown errors onto the dictionary", async () => {
    const { ApiError, errorMessage } = await freshApi();
    const dict = { common: { genericError: "generic", apiUnavailable: "offline" } };
    expect(errorMessage(new ApiError("network", 0, true), dict)).toBe("offline");
    expect(errorMessage(new ApiError("Stock insuffisant", 400), dict)).toBe(
      "Stock insuffisant",
    );
    expect(errorMessage(new Error("boom"), dict)).toBe("generic");
    expect(errorMessage("nope", dict)).toBe("generic");
  });
});

describe("requests and normalizers", () => {
  it("sends the bearer token and normalizes product money strings", async () => {
    const { api, setAccessToken } = await freshApi();
    setAccessToken("secret-token");
    fetchMock.mockResolvedValueOnce(
      jsonResponse([
        {
          id: 7,
          name: "Thé",
          sku: "THE-1",
          unitPrice: "12.50",
          costPrice: "8",
          taxRate: "20",
          stock: "34",
          stockLevels: [{ warehouseId: "w1", warehouseName: "Main", quantity: "34" }],
          reorderLevel: "5",
          categoryId: null,
          category: { id: "c1", name: "Boissons" },
          trackLots: true,
          archivedAt: null,
          createdAt: "2026-01-01",
        },
      ]),
    );
    const products = await api.products({ q: "thé" });
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      id: "7",
      unitPrice: 12.5,
      costPrice: 8,
      stock: 34,
      categoryId: "c1",
      category: { id: "c1", name: "Boissons" },
      trackLots: true,
    });
    expect(products[0].stockLevels[0].quantity).toBe(34);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/products?includeArchived=true&q=th%C3%A9");
    expect(init.headers.Authorization).toBe("Bearer secret-token");
    expect(init.credentials).toBe("include");
  });

  it("POSTs JSON bodies with a content-type header", async () => {
    const { api } = await freshApi();
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "c9", name: "Sara" }, 201));
    const customer = await api.createCustomer({ name: "Sara" });
    expect(customer).toMatchObject({ id: "c9", name: "Sara", orderCount: 0 });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe("POST");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body)).toEqual({ name: "Sara" });
  });

  it("treats 204 as undefined", async () => {
    const { api } = await freshApi();
    fetchMock.mockResolvedValueOnce(jsonResponse(undefined, 204));
    await expect(api.archiveProduct("p1")).resolves.toBeUndefined();
  });

  it("normalizes dashboard totals and extras", async () => {
    const { api } = await freshApi();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        totals: { products: "3", lowStock: 1, inventoryValue: "99.5", customers: 2, orders: 4, revenue: "1200" },
        movements14d: [{ date: "2026-12-01", in: "5", out: 2 }],
        byCategory: [{ categoryId: null, name: "Uncategorized", products: 1, stock: 2, value: "10" }],
        lowStockProducts: [],
        recentOrders: [],
        recentMovements: [],
        unreadNotifications: "6",
        overdueInvoices: { count: "2", amount: "300" },
      }),
    );
    const summary = await api.dashboardSummary();
    expect(summary.totals).toMatchObject({ products: 3, inventoryValue: 99.5, revenue: 1200 });
    expect(summary.movements14d[0]).toEqual({ date: "2026-12-01", in: 5, out: 2 });
    // Uncategorized bucket name is nulled so the UI localises it.
    expect(summary.byCategory[0].name).toBeNull();
    expect(summary.unreadNotifications).toBe(6);
    expect(summary.overdueInvoices).toEqual({ count: 2, amount: 300 });
  });
});

describe("error handling", () => {
  it("joins array validation messages from the API", async () => {
    const { api, ApiError } = await freshApi();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ message: ["name is required", "sku is required"] }, 400),
    );
    const err = await api.createCustomer({ name: "" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as InstanceType<typeof ApiError>).message).toBe(
      "name is required · sku is required",
    );
    expect((err as InstanceType<typeof ApiError>).status).toBe(400);
  });

  it("falls back to HTTP status for non-JSON error bodies", async () => {
    const { api } = await freshApi();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("not json");
      },
      text: async () => "bad gateway",
    } as unknown as Response);
    await expect(api.products()).rejects.toMatchObject({ message: "HTTP 502", status: 502 });
  });

  it("maps fetch rejection to a network ApiError", async () => {
    const { api } = await freshApi();
    fetchMock.mockRejectedValueOnce(new TypeError("failed to fetch"));
    await expect(api.products()).rejects.toMatchObject({
      message: "network",
      status: 0,
      isNetwork: true,
    });
  });
});

describe("401 refresh flow", () => {
  it("refreshes once, notifies the app and retries with the new token", async () => {
    const { api, setAccessToken, setSessionHandlers } = await freshApi();
    setAccessToken("old-token");
    const onSessionRefreshed = vi.fn();
    const onUnauthorized = vi.fn();
    setSessionHandlers({ onSessionRefreshed, onUnauthorized });
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ message: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse(session("new-token")))
      .mockResolvedValueOnce(jsonResponse([]));
    await expect(api.products()).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toContain("/auth/refresh");
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe("Bearer new-token");
    expect(onSessionRefreshed).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "new-token" }),
    );
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("does not try to refresh on auth endpoints", async () => {
    const { api } = await freshApi();
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "bad credentials" }, 401));
    await expect(api.login({ email: "a@b.c", password: "x" })).rejects.toMatchObject({
      status: 401,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("clears the token and notifies onUnauthorized when refresh fails", async () => {
    const { api, setAccessToken, setSessionHandlers } = await freshApi();
    setAccessToken("old-token");
    const onUnauthorized = vi.fn();
    setSessionHandlers({ onSessionRefreshed: vi.fn(), onUnauthorized });
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ message: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ message: "no cookie" }, 401))
      .mockResolvedValueOnce(jsonResponse([]));
    await expect(api.products()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    // Next request goes out without an Authorization header.
    await api.products();
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBeUndefined();
  });

  it("keeps the session when refresh fails due to network (offline)", async () => {
    const { api, setAccessToken, setSessionHandlers } = await freshApi();
    setAccessToken("old-token");
    const onUnauthorized = vi.fn();
    setSessionHandlers({ onSessionRefreshed: vi.fn(), onUnauthorized });
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ message: "expired" }, 401))
      .mockRejectedValueOnce(new TypeError("offline"));
    await expect(api.products()).rejects.toMatchObject({ isNetwork: true });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("dedupes concurrent refreshSession calls", async () => {
    const { refreshSession } = await freshApi();
    fetchMock.mockResolvedValue(jsonResponse(session()));
    const [a, b] = await Promise.all([refreshSession(), refreshSession()]);
    expect(a.accessToken).toBe("tok-1");
    expect(b.accessToken).toBe("tok-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("login stores the access token for later requests", async () => {
    const { api } = await freshApi();
    fetchMock
      .mockResolvedValueOnce(jsonResponse(session("login-token")))
      .mockResolvedValueOnce(jsonResponse([]));
    await api.login({ email: "a@b.c", password: "x" });
    await api.products();
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe("Bearer login-token");
  });
});
