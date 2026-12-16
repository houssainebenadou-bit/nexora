"use client";

import { useCallback, useEffect, useState } from "react";
import { CloudOff, RefreshCw, Trash2, Wifi, WifiOff } from "lucide-react";
import type { Dict, Locale } from "../lib/i18n";
import { formatDateTime, formatMoney, formatNumber } from "../lib/format";
import {
  discardQueued,
  isOnline,
  listQueue,
  loadCatalogue,
  subscribeOffline,
  syncQueue,
  type CachedCatalogue,
  type QueuedItem,
} from "../lib/offline";
import { Badge, EmptyState, Panel } from "./ui";

/** Live online/offline state from the browser's online/offline events. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    setOnline(isOnline());
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  return online;
}

/** Queued items for an organization, refreshed on every queue change. */
export function useQueue(organizationId: string | null): QueuedItem[] {
  const [queue, setQueue] = useState<QueuedItem[]>([]);
  const refresh = useCallback(() => {
    if (!organizationId) {
      setQueue([]);
      return;
    }
    void listQueue(organizationId).then(setQueue);
  }, [organizationId]);
  useEffect(() => {
    refresh();
    return subscribeOffline(refresh);
  }, [refresh]);
  return queue;
}

export function OfflineIndicator({ d }: { d: Dict }) {
  const online = useOnline();
  return (
    <Badge tone={online ? "green" : "red"}>
      {online ? <Wifi size={12} aria-hidden /> : <WifiOff size={12} aria-hidden />}{" "}
      {online ? d.offline.online : d.offline.offline}
    </Badge>
  );
}

function itemTitle(d: Dict, locale: Locale, item: QueuedItem): string {
  if (item.kind === "order") {
    const lines = item.items
      .map((i) => `${i.productName} ×${formatNumber(locale, i.quantity)}`)
      .join(", ");
    return `${d.offline.orderLabel} — ${item.customerName} · ${lines}`;
  }
  const sign = item.quantity > 0 ? "+" : "";
  return `${d.offline.movementLabel} — ${item.productName} (${item.sku}) ${sign}${formatNumber(locale, item.quantity)} · ${item.reason}`;
}

/**
 * Pending-sync queue: queued orders / stock movements with their status.
 * Failed entries keep the server's message and offer retry/discard —
 * nothing is ever silently lost.
 */
export function OfflineQueuePanel({
  d,
  locale,
  organizationId,
  notify,
  onChanged,
  readOnly = false,
}: {
  d: Dict;
  locale: Locale;
  organizationId: string;
  notify?: (message: string) => void;
  /** Called after a sync that sent at least one item (refresh lists). */
  onChanged?: () => void;
  /** Offline shell (no verified session): show the queue, no sync actions. */
  readOnly?: boolean;
}) {
  const queue = useQueue(organizationId);
  const online = useOnline();
  const [syncing, setSyncing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const runSync = useCallback(
    async (options: { includeFailed?: boolean; onlyId?: string }) => {
      if (syncing) return;
      setSyncing(true);
      try {
        const result = await syncQueue(organizationId, options);
        if (notify) {
          if (result.failed > 0) notify(d.offline.syncFailedSome);
          else if (result.synced > 0)
            notify(d.offline.syncDone.replace("{synced}", String(result.synced)));
        }
        if (result.synced > 0) onChanged?.();
      } finally {
        setSyncing(false);
        setBusyId(null);
      }
    },
    [syncing, organizationId, notify, onChanged, d],
  );

  if (queue.length === 0) return null;
  const pending = queue.filter((i) => i.status === "pending").length;
  const failed = queue.length - pending;

  return (
    <Panel
      title={d.offline.queueTitle}
      action={
        readOnly ? undefined : (
          <button
            type="button"
            className="btn btn-primary btn-small"
            onClick={() => void runSync({ includeFailed: true })}
            disabled={syncing || !online}
          >
            <RefreshCw size={14} aria-hidden className={syncing ? "spin" : undefined} />
            {syncing ? d.offline.syncing : d.offline.syncNow}
          </button>
        )
      }
    >
      <div className="filters-row">
        {pending > 0 ? (
          <Badge tone="amber">
            {d.offline.pendingCount.replace("{count}", String(pending))}
          </Badge>
        ) : null}
        {failed > 0 ? (
          <Badge tone="red">{d.offline.failedCount.replace("{count}", String(failed))}</Badge>
        ) : null}
        {!online ? <Badge tone="red">{d.offline.offline}</Badge> : null}
      </div>
      {readOnly ? (
        <div className="banner banner-info" role="status">
          {d.offline.queueNeedsLogin}
        </div>
      ) : null}
      <ul className="mini-list">
        {queue.map((item) => (
          <li key={item.id}>
            <div className="mini-main">
              <span className="mini-title">{itemTitle(d, locale, item)}</span>
              <span className="mini-sub">
                {d.offline.queuedAt} {formatDateTime(locale, item.createdAt)}
                {item.attempts > 0
                  ? ` · ${formatNumber(locale, item.attempts)} ${d.offline.attempts}`
                  : ""}
                {item.kind === "order"
                  ? ` · ${d.offline.estimatedTotal} : ${formatMoney(locale, item.estimatedTotal)}`
                  : ""}
                {item.warehouseName ? ` · ${item.warehouseName}` : ""}
              </span>
              {item.status === "failed" ? (
                <span className="cell-error" role="alert">
                  {item.uncertain ? d.offline.movementUncertain : item.lastError}
                </span>
              ) : null}
            </div>
            <div className="mini-side">
              <Badge tone={item.status === "failed" ? "red" : "amber"}>
                {item.status === "failed" ? d.offline.statusFailed : d.offline.statusPending}
              </Badge>
              {!readOnly ? (
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    disabled={syncing || !online || busyId === item.id}
                    onClick={() => {
                      setBusyId(item.id);
                      void runSync({ onlyId: item.id });
                    }}
                  >
                    <RefreshCw size={13} aria-hidden /> {d.offline.retryItem}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small btn-danger-ghost"
                    disabled={syncing || busyId === item.id}
                    onClick={() => {
                      if (!window.confirm(d.offline.confirmDiscard)) return;
                      void discardQueued(item.id).then(() => notify?.(d.offline.discarded));
                    }}
                  >
                    <Trash2 size={13} aria-hidden /> {d.offline.discardItem}
                  </button>
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/**
 * Shown when session restore fails because of the NETWORK (not a 401):
 * the session could not be verified, so no authenticated UI is faked —
 * only the cached catalogue and the pending queue on this device.
 */
export function OfflineShell({
  d,
  locale,
  onRetry,
  onGoLogin,
  retrying,
}: {
  d: Dict;
  locale: Locale;
  onRetry: () => void;
  onGoLogin: () => void;
  retrying: boolean;
}) {
  const [catalogue, setCatalogue] = useState<CachedCatalogue | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void loadCatalogue().then((value) => {
      setCatalogue(value);
      setLoaded(true);
    });
  }, []);

  return (
    <main className="offline-shell">
      <div className="stack">
        <Panel title={d.offline.shellTitle}>
          <div className="ai-hero">
            <span className="ai-hero-icon">
              <CloudOff size={20} aria-hidden />
            </span>
            <p className="muted-text">{d.offline.shellHint}</p>
          </div>
          <div className="form-actions form-actions-start">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onRetry}
              disabled={retrying}
            >
              <RefreshCw size={15} aria-hidden className={retrying ? "spin" : undefined} />
              {d.offline.shellRetry}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onGoLogin}>
              {d.offline.shellGoLogin}
            </button>
          </div>
          {loaded && catalogue ? (
            <p className="disclaimer">
              {d.offline.cachedAt.replace(
                "{date}",
                formatDateTime(locale, catalogue.syncedAt),
              )}
            </p>
          ) : null}
        </Panel>

        {loaded && !catalogue ? (
          <Panel title={d.offline.shellTitle}>
            <EmptyState message={d.offline.shellNoCache} />
          </Panel>
        ) : null}

        {catalogue ? (
          <>
            <OfflineQueuePanel
              d={d}
              locale={locale}
              organizationId={catalogue.organizationId}
              readOnly
            />
            <Panel title={d.offline.cachedProducts}>
              {catalogue.products.length === 0 ? (
                <EmptyState message={d.common.none} />
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>{d.common.name}</th>
                        <th>{d.inventory.sku}</th>
                        <th className="num">{d.offline.price}</th>
                        <th className="num">{d.offline.stock}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {catalogue.products.map((p) => (
                        <tr key={p.id}>
                          <td>{p.name}</td>
                          <td className="mono">{p.sku}</td>
                          <td className="num">{formatMoney(locale, p.unitPrice)}</td>
                          <td className="num">{formatNumber(locale, p.stock)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
            <Panel title={d.offline.cachedCustomers}>
              {catalogue.customers.length === 0 ? (
                <EmptyState message={d.common.none} />
              ) : (
                <ul className="mini-list">
                  {catalogue.customers.map((c) => (
                    <li key={c.id}>
                      <div className="mini-main">
                        <span className="mini-title">{c.name}</span>
                        <span className="mini-sub">
                          {[c.email, c.phone].filter(Boolean).join(" · ") || "—"}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </>
        ) : null}
      </div>
    </main>
  );
}
