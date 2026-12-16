"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, CheckCheck } from "lucide-react";
import { api, errorMessage, type AppNotification } from "../lib/api";
import { formatDate, formatDateTime, formatMoney, formatNumber } from "../lib/format";
import type { Dict, Locale } from "../lib/i18n";
import { Badge, EmptyState, ErrorBanner, Loading, type SectionId } from "./ui";

function param(params: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = params[k];
    if (v !== undefined && v !== null && v !== "") return String(v);
  }
  return "";
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? "—");
}

/** Render a localized message from notification type + params (defensive). */
export function notificationMessage(
  n: AppNotification,
  d: Dict,
  locale: Locale,
): string {
  const p = n.params ?? {};
  switch (n.type) {
    case "LOW_STOCK": {
      const name = param(p, "productName", "name");
      if (!name) return d.notifications.lowStockGeneric;
      return fill(d.notifications.lowStock, {
        name,
        sku: param(p, "sku"),
        stock: formatNumber(locale, Number(param(p, "stock", "quantity") || 0)),
        reorderLevel: formatNumber(locale, Number(param(p, "reorderLevel", "threshold") || 0)),
      });
    }
    case "DORMANT_PRODUCT": {
      const name = param(p, "productName", "name");
      if (!name) return d.notifications.dormantGeneric;
      return fill(d.notifications.dormant, {
        name,
        sku: param(p, "sku"),
        days: formatNumber(locale, Number(param(p, "days", "dormantDays", "daysSinceSale") || 0)),
      });
    }
    case "SALES_DROP": {
      const pct = param(p, "dropPct", "pct", "percent", "changePct");
      if (!pct) return d.notifications.salesDropGeneric;
      return fill(d.notifications.salesDrop, {
        pct: formatNumber(locale, Math.abs(Number(pct))),
      });
    }
    case "OVERDUE_INVOICE": {
      const number = param(p, "invoiceNumber", "number");
      if (!number) return d.notifications.overdueInvoiceGeneric;
      const due = param(p, "dueDate");
      return fill(d.notifications.overdueInvoice, {
        number,
        // Template already appends "MAD"; strip it wherever Intl put it
        // (suffix in fr-MA, prefix in en-GB) to avoid "MAD … MAD".
        amount: formatMoney(locale, Number(param(p, "amount", "totalTtc") || 0))
          .replace(/MAD/g, "")
          .trim(),
        dueDate: due ? formatDateTime(locale, due).split(" ").slice(0, 3).join(" ") : "—",
      });
    }
    case "LOT_EXPIRING_SOON":
    case "LOT_EXPIRED": {
      const expired = n.type === "LOT_EXPIRED";
      const name = param(p, "productName", "name");
      const lotNumber = param(p, "lotNumber", "lot");
      if (!name && !lotNumber) {
        return expired
          ? d.notifications.lotExpiredGeneric
          : d.notifications.lotExpiringGeneric;
      }
      const expiry = param(p, "expiryDate", "expiry", "expirationDate");
      return fill(
        expired ? d.notifications.lotExpired : d.notifications.lotExpiring,
        {
          name: name || "—",
          lotNumber: lotNumber || "—",
          expiryDate: expiry ? formatDate(locale, expiry) : "—",
          quantity: formatNumber(
            locale,
            Number(param(p, "quantity", "stock", "qty") || 0),
          ),
        },
      );
    }
    default:
      return fill(d.notifications.generic, { type: n.type });
  }
}

function targetSection(n: AppNotification): SectionId | null {
  switch (n.type) {
    case "LOW_STOCK":
    case "DORMANT_PRODUCT":
    case "LOT_EXPIRING_SOON":
    case "LOT_EXPIRED":
      return "inventory";
    case "SALES_DROP":
      return "reports";
    case "OVERDUE_INVOICE":
      return "invoices";
    default:
      return null;
  }
}

function severityTone(severity: string): "red" | "amber" | "gold" | "muted" {
  const s = severity.toLowerCase();
  if (s === "critical" || s === "high" || s === "error") return "red";
  if (s === "warning" || s === "medium") return "amber";
  if (s === "low") return "gold";
  return "muted";
}

export default function Notifications({
  d,
  locale,
  onNavigate,
  organizationId,
}: {
  d: Dict;
  locale: Locale;
  onNavigate: (section: SectionId) => void;
  organizationId: string;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.notifications();
      setItems(res.items);
      setUnread(res.unreadCount);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function openItem(n: AppNotification) {
    if (!n.readAt) {
      setItems((prev) =>
        prev.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)),
      );
      setUnread((u) => Math.max(0, u - 1));
      try {
        await api.markNotificationRead(n.id);
      } catch {
        void load();
      }
    }
    const target = targetSection(n);
    if (target) {
      setOpen(false);
      onNavigate(target);
    }
  }

  async function markAll() {
    try {
      await api.markAllNotificationsRead();
      setItems((prev) =>
        prev.map((x) => ({ ...x, readAt: x.readAt ?? new Date().toISOString() })),
      );
      setUnread(0);
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  return (
    <div className="notif-root" ref={rootRef}>
      <button
        type="button"
        className="btn btn-ghost btn-small notif-bell"
        aria-label={`${d.notifications.title}${unread > 0 ? ` — ${unread} ${d.notifications.unread}` : ""}`}
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          if (!open) void load();
        }}
      >
        <Bell size={16} aria-hidden />
        {unread > 0 ? <span className="notif-badge">{unread > 99 ? "99+" : unread}</span> : null}
      </button>
      {open ? (
        <div className="notif-panel" role="dialog" aria-label={d.notifications.title}>
          <div className="notif-head">
            <strong>{d.notifications.title}</strong>
            {unread > 0 ? (
              <button type="button" className="btn btn-ghost btn-small" onClick={() => void markAll()}>
                <CheckCheck size={14} aria-hidden /> {d.notifications.markAllRead}
              </button>
            ) : null}
          </div>
          {error ? (
            <ErrorBanner
              message={`${d.notifications.loadError} ${error}`}
              retryLabel={d.common.retry}
              onRetry={() => void load()}
            />
          ) : loading && items.length === 0 ? (
            <Loading label={d.common.loading} />
          ) : items.length === 0 ? (
            <EmptyState message={d.notifications.empty} />
          ) : (
            <ul className="notif-list">
              {items.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    className={`notif-item${n.readAt ? "" : " notif-unread"}`}
                    onClick={() => void openItem(n)}
                  >
                    <span className="notif-item-top">
                      <Badge tone={severityTone(n.severity)}>{n.type}</Badge>
                      <span className="mini-sub">{formatDateTime(locale, n.createdAt)}</span>
                    </span>
                    <span className="notif-message">{notificationMessage(n, d, locale)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
