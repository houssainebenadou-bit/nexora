"use client";

/**
 * Offline mode (round 4, item 19).
 *
 * Storage: hand-rolled IndexedDB wrapper (no extra dependency). Two stores:
 *   - "catalogue": the last-synced catalogue snapshot (products with stock
 *     and prices, customers, warehouses) for offline selling.
 *   - "queue": pending mutations created offline — order creations and
 *     stock movements — waiting to be replayed against the API.
 *
 * SECURITY: access/refresh tokens are NEVER stored here (the access token
 * stays in memory in api.ts, the refresh token in its httpOnly cookie).
 * Only catalogue data and queued mutation payloads are cached. Cached data
 * is scoped by organizationId and is only used for that organization.
 *
 * Sync semantics:
 *   - Orders carry a client-generated idempotencyKey that the server
 *     dedupes, so replaying an order after a lost response is safe.
 *   - Stock movements have no server idempotency key: they are only queued
 *     when the device is known offline BEFORE sending. If the connection
 *     drops mid-send during sync, the entry is marked failed/uncertain so
 *     the user checks the product history before retrying (no silent
 *     duplicate, no silent loss).
 *   - Server rejections (400 insufficient stock, 404, …) keep the entry as
 *     a failed, actionable item with the server message: retry or discard,
 *     never silently dropped.
 *   - A 401 during sync stops the run and leaves entries pending; sync
 *     resumes after the user signs in again.
 */

import { ApiError, api, type Customer, type Product, type Warehouse } from "./api";

/* ------------------------------------------------------------------ types */

export interface CachedCatalogue {
  organizationId: string;
  syncedAt: string;
  products: Product[];
  customers: Customer[];
  warehouses: Warehouse[];
}

export interface QueuedOrderItem {
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  unitPrice: number;
}

interface QueueBase {
  id: string;
  organizationId: string;
  createdAt: string;
  status: "pending" | "failed";
  attempts: number;
  lastAttemptAt: string | null;
  /** Server message for failed entries (shown verbatim). */
  lastError: string | null;
  /** True when a stock movement may already have been recorded server-side. */
  uncertain?: boolean;
}

export interface QueuedOrder extends QueueBase {
  kind: "order";
  /** Also the idempotencyKey sent to POST /orders. */
  customerId: string;
  customerName: string;
  warehouseId: string | null;
  warehouseName: string | null;
  items: QueuedOrderItem[];
  estimatedTotal: number;
}

export interface QueuedStockMovement extends QueueBase {
  kind: "stockMovement";
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  reason: string;
  warehouseId: string | null;
  warehouseName: string | null;
  lotNumber?: string;
  expiryDate?: string;
}

export type QueuedItem = QueuedOrder | QueuedStockMovement;

export interface SyncResult {
  synced: number;
  failed: number;
  /** Stopped early because the device is still offline / session expired. */
  stopped: boolean;
}

/* ------------------------------------------------------- IndexedDB wrapper */

const DB_NAME = "nexora-offline";
const DB_VERSION = 1;
const CATALOGUE_STORE = "catalogue";
const QUEUE_STORE = "queue";
const CATALOGUE_KEY = "snapshot";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    return Promise.reject(new Error("IndexedDB unavailable"));
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CATALOGUE_STORE)) {
          db.createObjectStore(CATALOGUE_STORE);
        }
        if (!db.objectStoreNames.contains(QUEUE_STORE)) {
          db.createObjectStore(QUEUE_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
    });
    // Do not cache a rejected promise forever (e.g. private-mode quirks).
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

function tx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const request = run(transaction.objectStore(storeName));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error ?? new Error("IndexedDB request failed"));
        transaction.onerror = () =>
          reject(transaction.error ?? new Error("IndexedDB transaction failed"));
      }),
  );
}

/* ------------------------------------------------------------ change events */

type Listener = () => void;
const listeners = new Set<Listener>();

export function subscribeOffline(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitChange(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A broken listener must not break queue writes.
    }
  }
}

/* ------------------------------------------------------------- catalogue */

export async function saveCatalogue(
  catalogue: Omit<CachedCatalogue, "syncedAt">,
): Promise<void> {
  try {
    await tx(CATALOGUE_STORE, "readwrite", (store) =>
      store.put({ ...catalogue, syncedAt: new Date().toISOString() }, CATALOGUE_KEY),
    );
    emitChange();
  } catch {
    // Caching is best-effort: offline selling simply stays unavailable.
  }
}

export async function loadCatalogue(): Promise<CachedCatalogue | null> {
  try {
    const value = await tx<CachedCatalogue | undefined>(CATALOGUE_STORE, "readonly", (store) =>
      store.get(CATALOGUE_KEY),
    );
    return value ?? null;
  } catch {
    return null;
  }
}

/**
 * Fetch products/customers/warehouses and refresh the offline snapshot.
 * Best-effort: failures (offline, older backend) leave the old snapshot.
 */
export async function refreshCatalogueCache(organizationId: string): Promise<void> {
  try {
    const [products, customers, warehouses] = await Promise.all([
      api.products(),
      api.customers(),
      api.warehouses().catch(() => [] as Warehouse[]),
    ]);
    await saveCatalogue({
      organizationId,
      products: products.filter((p) => !p.archivedAt),
      customers: customers.filter((c) => !c.archivedAt),
      warehouses: warehouses.filter((w) => !w.archivedAt),
    });
  } catch {
    // Offline or API down: keep whatever snapshot we already have.
  }
}

/**
 * Wipe BOTH offline stores (catalogue snapshot + mutation queue).
 * Called on explicit logout so the next user of a shared device
 * cannot see or replay the previous user's cached customers,
 * prices and queued orders. Best-effort: failures never block
 * logout (the stores are also organization-scoped on read).
 */
export async function clearOfflineData(): Promise<void> {
  try {
    await tx(CATALOGUE_STORE, "readwrite", (store) => store.clear());
  } catch {
    // ignore: logout must proceed
  }
  try {
    await tx(QUEUE_STORE, "readwrite", (store) => store.clear());
  } catch {
    // ignore: logout must proceed
  }
  emitChange();
}

/* ------------------------------------------------------------------ queue */

export async function listQueue(organizationId?: string): Promise<QueuedItem[]> {
  try {
    const rows = await tx<QueuedItem[]>(QUEUE_STORE, "readonly", (store) => store.getAll());
    return (rows ?? [])
      .filter((item) => !organizationId || item.organizationId === organizationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    return [];
  }
}

export async function enqueue(item: QueuedItem): Promise<void> {
  await tx(QUEUE_STORE, "readwrite", (store) => store.put(item));
  emitChange();
}

async function updateQueued(item: QueuedItem): Promise<void> {
  await tx(QUEUE_STORE, "readwrite", (store) => store.put(item));
  emitChange();
}

export async function discardQueued(id: string): Promise<void> {
  await tx(QUEUE_STORE, "readwrite", (store) => store.delete(id));
  emitChange();
}

async function removeQueued(id: string): Promise<void> {
  await tx(QUEUE_STORE, "readwrite", (store) => store.delete(id));
  emitChange();
}

/* ------------------------------------------------------------------- sync */

let syncInFlight: Promise<SyncResult> | null = null;

/**
 * Replay queued items for one organization, oldest first.
 * Pending items always run; failed items only when `includeFailed` is set
 * (manual retry) or when `onlyId` targets one entry — a stock conflict
 * will not fix itself by blind auto-retrying.
 */
export function syncQueue(
  organizationId: string,
  options: { includeFailed?: boolean; onlyId?: string } = {},
): Promise<SyncResult> {
  if (syncInFlight) return syncInFlight;
  syncInFlight = runSync(organizationId, options).finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

async function runSync(
  organizationId: string,
  options: { includeFailed?: boolean; onlyId?: string },
): Promise<SyncResult> {
  const result: SyncResult = { synced: 0, failed: 0, stopped: false };
  const queue = await listQueue(organizationId);
  const runnable = queue.filter(
    (item) =>
      (!options.onlyId || item.id === options.onlyId) &&
      (item.status === "pending" || options.includeFailed || options.onlyId === item.id),
  );

  for (const item of runnable) {
    const attempt: QueuedItem = {
      ...item,
      attempts: item.attempts + 1,
      lastAttemptAt: new Date().toISOString(),
    };
    try {
      if (attempt.kind === "order") {
        await api.createOrder({
          customerId: attempt.customerId,
          items: attempt.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
          // Same key as the original (possibly lost) submission: the
          // server dedupes, so this can never create a duplicate order.
          idempotencyKey: attempt.id,
          warehouseId: attempt.warehouseId ?? undefined,
        });
      } else {
        await api.createStockMovement(attempt.productId, {
          quantity: attempt.quantity,
          reason: attempt.reason,
          warehouseId: attempt.warehouseId ?? undefined,
          ...(attempt.quantity > 0 && attempt.lotNumber
            ? { lotNumber: attempt.lotNumber }
            : {}),
          ...(attempt.quantity > 0 && attempt.expiryDate
            ? { expiryDate: attempt.expiryDate }
            : {}),
        });
      }
      await removeQueued(attempt.id);
      result.synced += 1;
    } catch (err) {
      const isNetwork = err instanceof ApiError && err.isNetwork;
      const is401 = err instanceof ApiError && err.status === 401;
      if (is401) {
        // Session expired: keep everything pending for after sign-in.
        await updateQueued({ ...attempt, status: "pending", lastError: null });
        result.stopped = true;
        break;
      }
      if (isNetwork && attempt.kind === "order") {
        // Still offline; the idempotency key makes a later retry safe.
        await updateQueued({ ...attempt, status: "pending" });
        result.stopped = true;
        break;
      }
      if (isNetwork && attempt.kind === "stockMovement") {
        // The movement may or may not have been recorded. Mark it failed
        // and uncertain instead of risking a duplicate on auto-retry.
        await updateQueued({
          ...attempt,
          status: "failed",
          uncertain: true,
          lastError: null,
        });
        result.failed += 1;
        result.stopped = true;
        break;
      }
      // Genuine server rejection (insufficient stock, unknown product…):
      // keep it as an actionable failed item with the server's message.
      await updateQueued({
        ...attempt,
        status: "failed",
        uncertain: false,
        lastError: err instanceof Error ? err.message : String(err),
      });
      result.failed += 1;
    }
  }

  if (result.synced > 0) {
    // Stock/prices changed server-side: refresh the offline snapshot.
    void refreshCatalogueCache(organizationId);
  }
  emitChange();
  return result;
}

/* ------------------------------------------------------------ online state */

export function isOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine;
}
