"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Boxes,
  CircleDollarSign,
  Bell,
  FileWarning,
  Package,
  RefreshCw,
  ShoppingCart,
  TrendingUp,
  Users,
  Warehouse as WarehouseIcon,
} from "lucide-react";
import { api, errorMessage, type DashboardSummary } from "../lib/api";
import { formatDate, formatDayLabel, formatMoney, formatNumber } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Loading, Panel, type SectionProps } from "./ui";

export default function Overview({ d, locale, onNavigate }: SectionProps) {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setSummary(await api.dashboardSummary());
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !summary) return <Loading label={d.common.loading} />;
  if (error && !summary) {
    return (
      <ErrorBanner
        message={`${d.overview.loadError} ${error}`}
        retryLabel={d.common.retry}
        onRetry={() => void load()}
      />
    );
  }
  if (!summary) return null;

  const t = summary.totals;
  const metrics = [
    { label: d.overview.products, value: formatNumber(locale, t.products), icon: Package },
    {
      label: d.overview.lowStock,
      value: formatNumber(locale, t.lowStock),
      icon: AlertTriangle,
      warn: t.lowStock > 0,
    },
    {
      label: d.overview.inventoryValue,
      value: formatMoney(locale, t.inventoryValue),
      icon: Boxes,
    },
    { label: d.overview.revenue, value: formatMoney(locale, t.revenue), icon: CircleDollarSign },
    { label: d.overview.orders, value: formatNumber(locale, t.orders), icon: ShoppingCart },
    { label: d.overview.customers, value: formatNumber(locale, t.customers), icon: Users },
  ];

  // Round-2 fields: rendered only when the backend provides them.
  const alertCards: {
    label: string;
    value: string;
    icon: typeof Bell;
    warn?: boolean;
    section?: "invoices" | "reports" | "inventory";
  }[] = [];
  if (summary.unreadNotifications !== undefined) {
    alertCards.push({
      label: d.overview.unreadNotifications,
      value: formatNumber(locale, summary.unreadNotifications),
      icon: Bell,
      warn: summary.unreadNotifications > 0,
    });
  }
  if (summary.overdueInvoices) {
    alertCards.push({
      label: d.overview.overdueInvoices,
      value: `${formatNumber(locale, summary.overdueInvoices.count)} · ${formatMoney(locale, summary.overdueInvoices.amount)}`,
      icon: FileWarning,
      warn: summary.overdueInvoices.count > 0,
      section: "invoices",
    });
  }
  if (summary.margin30d) {
    alertCards.push({
      label: d.overview.margin30d,
      value:
        formatMoney(locale, summary.margin30d.margin) +
        (summary.margin30d.marginPct !== undefined
          ? ` (${formatNumber(locale, summary.margin30d.marginPct)} %)`
          : ""),
      icon: TrendingUp,
      section: "reports",
    });
  }
  if (summary.warehousesCount !== undefined) {
    alertCards.push({
      label: d.overview.warehouses,
      value: formatNumber(locale, summary.warehousesCount),
      icon: WarehouseIcon,
      section: "inventory",
    });
  }

  return (
    <div className="stack">
      <div className="section-toolbar">
        <span />
        <button type="button" className="btn btn-ghost" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={15} aria-hidden className={loading ? "spin" : undefined} />
          {d.common.refresh}
        </button>
      </div>
      {error ? <ErrorBanner message={error} /> : null}

      <div className="metrics-grid">
        {metrics.map((m) => (
          <div key={m.label} className="metric-card">
            <div className="metric-top">
              <span className={`metric-icon${m.warn ? " metric-icon-warn" : ""}`}>
                <m.icon size={17} aria-hidden />
              </span>
            </div>
            <div className="metric-value">{m.value}</div>
            <div className="metric-label">{m.label}</div>
          </div>
        ))}
      </div>

      {alertCards.length > 0 ? (
        <div className="metrics-grid metrics-grid-alerts" aria-label={d.overview.alertsTitle}>
          {alertCards.map((m) => {
            const content = (
              <>
                <div className="metric-top">
                  <span className={`metric-icon${m.warn ? " metric-icon-warn" : ""}`}>
                    <m.icon size={17} aria-hidden />
                  </span>
                </div>
                <div className="metric-value">{m.value}</div>
                <div className="metric-label">{m.label}</div>
              </>
            );
            return m.section && onNavigate ? (
              <button
                key={m.label}
                type="button"
                className="metric-card metric-card-button"
                onClick={() => onNavigate(m.section!)}
              >
                {content}
              </button>
            ) : (
              <div key={m.label} className="metric-card">
                {content}
              </div>
            );
          })}
        </div>
      ) : null}

      <div className="grid-2">
        <Panel title={d.overview.movementsTitle}>
          <MovementsChart summary={summary} d={d} locale={locale} />
        </Panel>
        <Panel title={d.overview.byCategoryTitle}>
          <CategoryBars summary={summary} d={d} locale={locale} />
        </Panel>
      </div>

      <div className="grid-3">
        <Panel title={d.overview.lowStockTitle}>
          {summary.lowStockProducts.length === 0 ? (
            <EmptyState message={d.overview.lowStockEmpty} />
          ) : (
            <ul className="mini-list">
              {summary.lowStockProducts.map((p) => (
                <li key={p.id}>
                  <div className="mini-main">
                    <span className="mini-title">{p.name}</span>
                    <span className="mini-sub">
                      {p.sku} · {d.overview.reorderAt} {formatNumber(locale, p.reorderLevel)}
                    </span>
                  </div>
                  <Badge tone={p.stock <= 0 ? "red" : "amber"}>
                    {formatNumber(locale, p.stock)} {d.overview.inStock}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={d.overview.recentOrdersTitle}>
          {summary.recentOrders.length === 0 ? (
            <EmptyState message={d.overview.recentOrdersEmpty} />
          ) : (
            <ul className="mini-list">
              {summary.recentOrders.map((o) => (
                <li key={o.id}>
                  <div className="mini-main">
                    <span className="mini-title">{o.customerName}</span>
                    <span className="mini-sub">
                      {formatDate(locale, o.createdAt)} ·{" "}
                      {formatNumber(
                        locale,
                        o.items.reduce((sum, i) => sum + i.quantity, 0),
                      )}{" "}
                      {d.common.items}
                    </span>
                  </div>
                  <div className="mini-side">
                    <span className="mini-amount">{formatMoney(locale, o.total)}</span>
                    <Badge tone={o.status === "CONFIRMED" ? "green" : "red"}>
                      {o.status === "CONFIRMED" ? d.sales.confirmed : d.sales.cancelled}
                    </Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={d.overview.recentMovementsTitle}>
          {summary.recentMovements.length === 0 ? (
            <EmptyState message={d.overview.recentMovementsEmpty} />
          ) : (
            <ul className="mini-list">
              {summary.recentMovements.map((m) => (
                <li key={m.id}>
                  <span className={`qty ${m.quantity >= 0 ? "qty-in" : "qty-out"}`}>
                    {m.quantity >= 0 ? (
                      <ArrowDownToLine size={14} aria-hidden />
                    ) : (
                      <ArrowUpFromLine size={14} aria-hidden />
                    )}
                    {m.quantity > 0 ? `+${formatNumber(locale, m.quantity)}` : formatNumber(locale, m.quantity)}
                  </span>
                  <div className="mini-main">
                    <span className="mini-title">{m.productName}</span>
                    <span className="mini-sub">
                      {m.reason}
                      {m.warehouseName ? ` · ${m.warehouseName}` : ""} ·{" "}
                      {formatDate(locale, m.createdAt)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- SVG charts */

function MovementsChart({
  summary,
  d,
  locale,
}: {
  summary: DashboardSummary;
  d: SectionProps["d"];
  locale: SectionProps["locale"];
}) {
  const data = summary.movements14d;
  const max = Math.max(0, ...data.map((m) => Math.max(m.in, m.out)));
  if (data.length === 0 || max === 0) {
    return <EmptyState message={d.overview.movementsEmpty} />;
  }

  const width = 640;
  const height = 240;
  const padLeft = 38;
  const padRight = 8;
  const padTop = 14;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const groupW = plotW / data.length;
  const barW = Math.max(3, Math.min(14, groupW / 2 - 3));
  const y = (v: number) => padTop + plotH - (v / max) * plotH;
  const ticks = [0, Math.ceil(max / 2), max];

  return (
    <figure className="chart">
      <div className="chart-legend">
        <span>
          <span className="legend-swatch legend-in" aria-hidden /> {d.overview.movementsIn}
        </span>
        <span>
          <span className="legend-swatch legend-out" aria-hidden /> {d.overview.movementsOut}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={d.overview.movementsTitle}
        className="chart-svg"
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={y(tick)}
              y2={y(tick)}
              className="chart-gridline"
            />
            <text x={padLeft - 6} y={y(tick) + 3} textAnchor="end" className="chart-axis">
              {formatNumber(locale, tick)}
            </text>
          </g>
        ))}
        {data.map((m, i) => {
          const cx = padLeft + groupW * i + groupW / 2;
          return (
            <g key={`${m.date}-${i}`}>
              <rect
                x={cx - barW - 1}
                y={y(m.in)}
                width={barW}
                height={Math.max(0, padTop + plotH - y(m.in))}
                rx={2}
                className="bar-in"
              >
                <title>{`${formatDayLabel(locale, m.date)} · ${d.overview.movementsIn}: ${formatNumber(locale, m.in)}`}</title>
              </rect>
              <rect
                x={cx + 1}
                y={y(m.out)}
                width={barW}
                height={Math.max(0, padTop + plotH - y(m.out))}
                rx={2}
                className="bar-out"
              >
                <title>{`${formatDayLabel(locale, m.date)} · ${d.overview.movementsOut}: ${formatNumber(locale, m.out)}`}</title>
              </rect>
              {(i % 2 === 0 || data.length <= 7) && (
                <text x={cx} y={height - 10} textAnchor="middle" className="chart-axis">
                  {formatDayLabel(locale, m.date)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

function CategoryBars({
  summary,
  d,
  locale,
}: {
  summary: DashboardSummary;
  d: SectionProps["d"];
  locale: SectionProps["locale"];
}) {
  const rows = [...summary.byCategory].sort((a, b) => b.value - a.value);
  const max = Math.max(0, ...rows.map((r) => r.value));
  // Zero-value categories (e.g. all stock sold) still exist: only a
  // truly empty list gets the empty state.
  if (rows.length === 0) {
    return <EmptyState message={d.overview.byCategoryEmpty} />;
  }
  return (
    <ul className="category-bars">
      {rows.map((r) => (
        <li key={r.categoryId ?? "uncategorized"}>
          <div className="category-bar-head">
            <span className="category-bar-name">{r.name ?? d.overview.uncategorized}</span>
            <span className="category-bar-value">{formatMoney(locale, r.value)}</span>
          </div>
          <div className="category-bar-track" aria-hidden>
            <div
              className="category-bar-fill"
              style={{
                width: `${max > 0 ? Math.max(2, (r.value / max) * 100) : 0}%`,
              }}
            />
          </div>
          <div className="category-bar-sub">
            {formatNumber(locale, r.products)} {d.overview.categoryProducts} ·{" "}
            {formatNumber(locale, r.stock)} {d.overview.categoryStock}
          </div>
        </li>
      ))}
    </ul>
  );
}
