"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CircleDollarSign, Download, Percent, RefreshCw, ShoppingCart, TrendingUp } from "lucide-react";
import { api, errorMessage, type MarginReport, type MarginRow } from "../lib/api";
import { datedFilename, downloadCsv, toCsv } from "../lib/csv";
import { formatDayLabel, formatMoney, formatNumber } from "../lib/format";
import { EmptyState, ErrorBanner, Loading, Panel, type SectionProps } from "./ui";

type Days = 7 | 30 | 90;

function MarginTable({
  rows,
  nameLabel,
  emptyName,
  d,
  locale,
}: {
  rows: MarginRow[];
  nameLabel: string;
  emptyName: string;
  d: SectionProps["d"];
  locale: SectionProps["locale"];
}) {
  if (rows.length === 0) return <EmptyState message={d.reports.empty} />;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{nameLabel}</th>
            <th className="num">{d.reports.orders}</th>
            <th className="num">{d.reports.revenue}</th>
            <th className="num">{d.reports.cost}</th>
            <th className="num">{d.reports.margin}</th>
            <th className="num">{d.reports.marginPct}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.name ?? emptyName}-${i}`}>
              <td>{r.name ?? emptyName}</td>
              <td className="num">{formatNumber(locale, r.orders)}</td>
              <td className="num">{formatMoney(locale, r.revenue)}</td>
              <td className="num">{formatMoney(locale, r.cost)}</td>
              <td className="num">{formatMoney(locale, r.margin)}</td>
              <td className="num">{formatNumber(locale, r.marginPct)} %</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Reports({ d, locale }: SectionProps) {
  const [days, setDays] = useState<Days>(30);
  const [report, setReport] = useState<MarginReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.marginReport(days));
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);

  useEffect(() => {
    void load();
  }, [load]);

  const maxDay = useMemo(
    () =>
      report
        ? Math.max(1, ...report.byDay.map((x) => Math.max(x.revenue, x.margin, 0)))
        : 1,
    [report],
  );

  function exportCsv() {
    if (!report) return;
    const rows: (string | number)[][] = [
      ...report.byDay.map((x) => ["byDay", x.date, x.revenue, x.cost, x.margin, ""]),
      ...report.byCustomer.map((r) => [
        "byCustomer",
        r.name ?? "",
        r.revenue,
        r.cost,
        r.margin,
        r.marginPct,
      ]),
      ...report.byCategory.map((r) => [
        "byCategory",
        r.name ?? d.reports.uncategorized,
        r.revenue,
        r.cost,
        r.margin,
        r.marginPct,
      ]),
    ];
    downloadCsv(
      datedFilename(`nexora-margin-${days}d`),
      toCsv(["scope", "name", "revenue", "cost", "margin", "marginPct"], rows),
    );
  }

  const periodOptions: { days: Days; label: string }[] = [
    { days: 7, label: d.reports.days7 },
    { days: 30, label: d.reports.days30 },
    { days: 90, label: d.reports.days90 },
  ];

  return (
    <div className="stack">
      <div className="section-toolbar">
        <div className="language-toggle" role="group" aria-label={d.reports.period}>
          {periodOptions.map((o) => (
            <button
              key={o.days}
              type="button"
              className={`btn btn-small ${days === o.days ? "btn-primary" : "btn-ghost"}`}
              onClick={() => setDays(o.days)}
              aria-pressed={days === o.days}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="toolbar-actions">
          <button type="button" className="btn btn-ghost" onClick={exportCsv} disabled={!report}>
            <Download size={15} aria-hidden /> {d.reports.exportCsv}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} aria-hidden className={loading ? "spin" : undefined} />
            {d.common.refresh}
          </button>
        </div>
      </div>

      {error ? (
        <ErrorBanner
          message={`${d.reports.loadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      ) : null}

      {loading && !report ? (
        <Loading label={d.common.loading} />
      ) : !report ? null : (
        <>
          <div className="metrics-grid metrics-grid-5">
            {[
              { label: d.reports.revenue, value: formatMoney(locale, report.totals.revenue), icon: CircleDollarSign },
              { label: d.reports.cost, value: formatMoney(locale, report.totals.cost), icon: ShoppingCart },
              { label: d.reports.margin, value: formatMoney(locale, report.totals.margin), icon: TrendingUp },
              { label: d.reports.marginPct, value: `${formatNumber(locale, report.totals.marginPct)} %`, icon: Percent },
              { label: d.reports.orders, value: formatNumber(locale, report.totals.orders), icon: ShoppingCart },
            ].map((m) => (
              <div key={m.label} className="metric-card">
                <div className="metric-top">
                  <span className="metric-icon">
                    <m.icon size={17} aria-hidden />
                  </span>
                </div>
                <div className="metric-value">{m.value}</div>
                <div className="metric-label">{m.label}</div>
              </div>
            ))}
          </div>

          <Panel title={d.reports.byDayTitle}>
            {report.byDay.length === 0 ? (
              <EmptyState message={d.reports.byDayEmpty} />
            ) : (
              <figure className="chart">
                <div className="chart-legend">
                  <span>
                    <span className="legend-swatch legend-in" aria-hidden />
                    {d.reports.revenue}
                  </span>
                  <span>
                    <span className="legend-swatch legend-margin" aria-hidden />
                    {d.reports.margin}
                  </span>
                </div>
                <svg
                  className="chart-svg"
                  viewBox={`0 0 ${Math.max(320, report.byDay.length * 26)} 190`}
                  role="img"
                  aria-label={d.reports.byDayTitle}
                  preserveAspectRatio="none"
                >
                  {[0.25, 0.5, 0.75, 1].map((f) => (
                    <line
                      key={f}
                      x1="0"
                      x2={Math.max(320, report.byDay.length * 26)}
                      y1={160 - 140 * f}
                      y2={160 - 140 * f}
                      className="chart-gridline"
                    />
                  ))}
                  {report.byDay.map((x, i) => {
                    const slot = Math.max(320, report.byDay.length * 26) / report.byDay.length;
                    const bw = Math.min(9, slot / 3);
                    const cx = slot * i + slot / 2;
                    const rh = Math.max(0, (x.revenue / maxDay) * 140);
                    const mh = Math.max(0, (x.margin / maxDay) * 140);
                    return (
                      <g key={`${x.date}-${i}`}>
                        <rect x={cx - bw - 1} y={160 - rh} width={bw} height={rh} rx="2" className="bar-in">
                          <title>{`${x.date} — ${d.reports.revenue} : ${formatMoney(locale, x.revenue)}`}</title>
                        </rect>
                        <rect x={cx + 1} y={160 - mh} width={bw} height={mh} rx="2" className="bar-margin">
                          <title>{`${x.date} — ${d.reports.margin} : ${formatMoney(locale, x.margin)}`}</title>
                        </rect>
                        {report.byDay.length <= 31 || i % 7 === 0 ? (
                          <text x={cx} y="178" textAnchor="middle" className="chart-axis">
                            {formatDayLabel(locale, x.date)}
                          </text>
                        ) : null}
                      </g>
                    );
                  })}
                </svg>
              </figure>
            )}
          </Panel>

          <div className="grid-2">
            <Panel title={d.reports.byCustomerTitle}>
              <MarginTable
                rows={report.byCustomer}
                nameLabel={d.reports.customer}
                emptyName="—"
                d={d}
                locale={locale}
              />
            </Panel>
            <Panel title={d.reports.byCategoryTitle}>
              <MarginTable
                rows={report.byCategory}
                nameLabel={d.reports.category}
                emptyName={d.reports.uncategorized}
                d={d}
                locale={locale}
              />
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
