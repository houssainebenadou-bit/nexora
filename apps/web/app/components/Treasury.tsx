"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Banknote,
  CircleDollarSign,
  Download,
  HandCoins,
  Landmark,
  Pencil,
  Percent,
  Plus,
  ReceiptText,
  RefreshCw,
  ShoppingCart,
  Trash2,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import {
  api,
  canManage,
  canWrite,
  errorMessage,
  type Expense,
  type ExpenseCategory,
  type PaymentMethod,
  type Supplier,
  type TreasurySummary,
} from "../lib/api";
import { datedFilename, downloadCsv, toCsv } from "../lib/csv";
import { formatDate, formatDayLabel, formatMoney, formatNumber } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel, type SectionProps } from "./ui";

type Days = 30 | 90 | 365;

const CATEGORIES: ExpenseCategory[] = [
  "RENT",
  "SALARIES",
  "UTILITIES",
  "TRANSPORT",
  "MARKETING",
  "TAXES",
  "OTHER",
];
const METHODS: PaymentMethod[] = ["CASH", "BANK", "CARD"];

function todayIso(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

interface ExpenseForm {
  category: ExpenseCategory;
  label: string;
  amount: string;
  date: string;
  paymentMethod: PaymentMethod;
  supplierId: string;
  note: string;
}

function emptyForm(): ExpenseForm {
  return {
    category: "OTHER",
    label: "",
    amount: "",
    date: todayIso(),
    paymentMethod: "CASH",
    supplierId: "",
    note: "",
  };
}

export default function Treasury({ d, locale, role, notify }: SectionProps) {
  const write = canWrite(role);
  const manage = canManage(role);

  const [days, setDays] = useState<Days>(30);
  const [summary, setSummary] = useState<TreasurySummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [expensesLoading, setExpensesLoading] = useState(true);
  const [expensesError, setExpensesError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<"" | ExpenseCategory>("");
  const [fromFilter, setFromFilter] = useState("");
  const [toFilter, setToFilter] = useState("");
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [form, setForm] = useState<ExpenseForm>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      setSummary(await api.treasurySummary(days));
    } catch (err) {
      setSummaryError(errorMessage(err, d));
    } finally {
      setSummaryLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);

  const loadExpenses = useCallback(async () => {
    setExpensesLoading(true);
    setExpensesError(null);
    try {
      setExpenses(
        await api.expenses({
          category: categoryFilter || undefined,
          from: fromFilter || undefined,
          to: toFilter || undefined,
        }),
      );
    } catch (err) {
      setExpensesError(errorMessage(err, d));
    } finally {
      setExpensesLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryFilter, fromFilter, toFilter]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    void loadExpenses();
  }, [loadExpenses]);

  useEffect(() => {
    // Supplier picker is additive: a failure must not break the section.
    api
      .suppliers()
      .then((rows) => setSuppliers(rows.filter((s) => !s.archivedAt)))
      .catch(() => setSuppliers([]));
  }, []);

  const maxDay = useMemo(
    () =>
      summary
        ? Math.max(1, ...summary.byDay.map((x) => Math.max(x.revenue, x.expenses, 0)))
        : 1,
    [summary],
  );
  const categoryMax = useMemo(
    () =>
      summary
        ? Math.max(1, ...summary.expensesByCategory.map((c) => Math.max(c.total, 0)))
        : 1,
    [summary],
  );
  const sortedByCategory = useMemo(
    () =>
      summary
        ? [...summary.expensesByCategory]
            .filter((c) => c.total !== 0)
            .sort((a, b) => b.total - a.total)
        : [],
    [summary],
  );

  function openCreate() {
    setEditing(null);
    setForm(emptyForm());
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(expense: Expense) {
    setEditing(expense);
    setForm({
      category: expense.category,
      label: expense.label,
      amount: String(expense.amount),
      date: expense.date.slice(0, 10),
      paymentMethod: expense.paymentMethod,
      supplierId: expense.supplierId ?? "",
      note: expense.note ?? "",
    });
    setFormError(null);
    setFormOpen(true);
  }

  async function submitExpense(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const amount = Number(form.amount.replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) {
      setFormError(d.treasury.amountInvalid);
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (editing) {
        await api.updateExpense(editing.id, {
          category: form.category,
          label: form.label.trim(),
          amount,
          date: form.date,
          paymentMethod: form.paymentMethod,
          supplierId: form.supplierId || null,
          note: form.note.trim() || null,
        });
        notify(d.treasury.expenseUpdated);
      } else {
        await api.createExpense({
          category: form.category,
          label: form.label.trim(),
          amount,
          date: form.date,
          paymentMethod: form.paymentMethod,
          supplierId: form.supplierId || undefined,
          note: form.note.trim() || undefined,
        });
        notify(d.treasury.expenseCreated);
      }
      setFormOpen(false);
      setEditing(null);
      await Promise.all([loadExpenses(), loadSummary()]);
    } catch (err) {
      setFormError(errorMessage(err, d));
    } finally {
      setSaving(false);
    }
  }

  async function deleteExpense(expense: Expense) {
    if (deletingId) return;
    if (!window.confirm(d.treasury.confirmDeleteExpense)) return;
    setDeletingId(expense.id);
    try {
      await api.deleteExpense(expense.id);
      notify(d.treasury.expenseDeleted);
      await Promise.all([loadExpenses(), loadSummary()]);
    } catch (err) {
      setExpensesError(errorMessage(err, d));
    } finally {
      setDeletingId(null);
    }
  }

  function exportExpenses() {
    const csv = toCsv(
      ["date", "category", "label", "amount", "paymentMethod", "supplierName", "note"],
      expenses.map((e) => [
        e.date.slice(0, 10),
        e.category,
        e.label,
        e.amount,
        e.paymentMethod,
        e.supplierName ?? "",
        e.note ?? "",
      ]),
    );
    downloadCsv(datedFilename("nexora-expenses"), csv);
  }

  const periodOptions: { days: Days; label: string }[] = [
    { days: 30, label: d.treasury.days30 },
    { days: 90, label: d.treasury.days90 },
    { days: 365, label: d.treasury.days365 },
  ];

  const cards = summary
    ? [
        {
          label: d.treasury.invoicedRevenue,
          value: summary.invoicedRevenue,
          icon: ReceiptText,
        },
        { label: d.treasury.paidRevenue, value: summary.paidRevenue, icon: HandCoins },
        {
          label: d.treasury.unpaidReceivables,
          value: summary.unpaidReceivables,
          icon: CircleDollarSign,
        },
        { label: d.treasury.cogs, value: summary.cogs, icon: ShoppingCart },
        { label: d.treasury.grossMargin, value: summary.grossMargin, icon: Percent },
        {
          label: d.treasury.expensesTotal,
          value: summary.expensesTotal,
          icon: TrendingDown,
        },
        { label: d.treasury.netProfit, value: summary.netProfit, icon: TrendingUp },
        {
          label: d.treasury.cashPosition,
          value: summary.cashPositionEstimate,
          icon: Wallet,
          hint: d.treasury.cashDefinition,
        },
      ]
    : [];

  const chartWidth = summary ? Math.max(640, summary.byDay.length * 14) : 640;

  return (
    <div className="stack">
      {!write ? <div className="banner banner-info">{d.common.readOnlyNotice}</div> : null}

      <div className="section-toolbar">
        <div className="language-toggle" role="group" aria-label={d.treasury.period}>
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
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void Promise.all([loadSummary(), loadExpenses()])}
            disabled={summaryLoading || expensesLoading}
          >
            <RefreshCw
              size={15}
              aria-hidden
              className={summaryLoading || expensesLoading ? "spin" : undefined}
            />
            {d.common.refresh}
          </button>
        </div>
      </div>

      {summaryError ? (
        <ErrorBanner
          message={`${d.treasury.loadError} ${summaryError}`}
          retryLabel={d.common.retry}
          onRetry={() => void loadSummary()}
        />
      ) : null}

      {summaryLoading && !summary ? (
        <Loading label={d.common.loading} />
      ) : summary ? (
        <>
          <div className="metrics-grid metrics-grid-4">
            {cards.map((m) => (
              <div key={m.label} className="metric-card" title={m.hint}>
                <div className="metric-top">
                  <span className="metric-icon">
                    <m.icon size={17} aria-hidden />
                  </span>
                </div>
                <div
                  className={`metric-value${m.value < 0 ? " metric-negative" : ""}`}
                >
                  {formatMoney(locale, m.value)}
                </div>
                <div className="metric-label">{m.label}</div>
                {m.hint ? <p className="metric-note">{m.hint}</p> : null}
              </div>
            ))}
          </div>

          <div className="grid-2">
            <Panel title={d.treasury.byDayTitle}>
              {summary.byDay.length === 0 ? (
                <EmptyState message={d.treasury.byDayEmpty} />
              ) : (
                <figure className="chart">
                  <div className="chart-legend">
                    <span>
                      <span className="legend-swatch legend-in" aria-hidden />
                      {d.treasury.revenue}
                    </span>
                    <span>
                      <span className="legend-swatch legend-out" aria-hidden />
                      {d.treasury.expenses}
                    </span>
                  </div>
                  <svg
                    className="chart-svg"
                    viewBox={`0 0 ${chartWidth} 190`}
                    role="img"
                    aria-label={d.treasury.byDayTitle}
                    preserveAspectRatio="none"
                  >
                    {[0.25, 0.5, 0.75, 1].map((f) => (
                      <line
                        key={f}
                        x1="0"
                        x2={chartWidth}
                        y1={160 - 140 * f}
                        y2={160 - 140 * f}
                        className="chart-gridline"
                      />
                    ))}
                    {summary.byDay.map((x, i) => {
                      const slot = chartWidth / summary.byDay.length;
                      const bw = Math.max(1, Math.min(9, slot / 3));
                      const cx = slot * i + slot / 2;
                      const rh = Math.max(0, (x.revenue / maxDay) * 140);
                      const eh = Math.max(0, (x.expenses / maxDay) * 140);
                      const labelEvery =
                        summary.byDay.length <= 31 ? 1 : summary.byDay.length <= 92 ? 7 : 30;
                      return (
                        <g key={`${x.date}-${i}`}>
                          <rect
                            x={cx - bw - 1}
                            y={160 - rh}
                            width={bw}
                            height={rh}
                            rx="2"
                            className="bar-in"
                          >
                            <title>{`${x.date} — ${d.treasury.revenue} : ${formatMoney(locale, x.revenue)}`}</title>
                          </rect>
                          <rect
                            x={cx + 1}
                            y={160 - eh}
                            width={bw}
                            height={eh}
                            rx="2"
                            className="bar-out"
                          >
                            <title>{`${x.date} — ${d.treasury.expenses} : ${formatMoney(locale, x.expenses)}`}</title>
                          </rect>
                          {i % labelEvery === 0 ? (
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

            <Panel title={d.treasury.byCategoryTitle}>
              {sortedByCategory.length === 0 ? (
                <EmptyState message={d.treasury.byCategoryEmpty} />
              ) : (
                <ul className="category-bars">
                  {sortedByCategory.map((c) => {
                    const share =
                      summary.expensesTotal > 0
                        ? (c.total / summary.expensesTotal) * 100
                        : 0;
                    return (
                      <li key={c.category}>
                        <div className="category-bar-head">
                          <span className="category-bar-name">
                            {d.treasury.categories[c.category]}
                          </span>
                          <span className="category-bar-value">
                            {formatMoney(locale, c.total)}
                          </span>
                        </div>
                        <div className="category-bar-track" aria-hidden>
                          <div
                            className="category-bar-fill"
                            style={{
                              width: `${Math.min(100, Math.max(0, (c.total / categoryMax) * 100))}%`,
                            }}
                          />
                        </div>
                        <span className="category-bar-sub">
                          {formatNumber(locale, Math.round(share * 10) / 10)} %
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="disclaimer">
                <Landmark size={13} aria-hidden /> {d.treasury.cashDefinition}
              </p>
            </Panel>
          </div>
        </>
      ) : null}

      <Panel
        title={d.treasury.expensesTitle}
        action={
          <div className="toolbar-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={exportExpenses}
              disabled={expenses.length === 0}
            >
              <Download size={15} aria-hidden /> {d.treasury.exportCsv}
            </button>
            {write ? (
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> {d.treasury.newExpense}
              </button>
            ) : null}
          </div>
        }
      >
        {expensesError ? (
          <ErrorBanner
            message={`${d.treasury.expensesLoadError} ${expensesError}`}
            retryLabel={d.common.retry}
            onRetry={() => void loadExpenses()}
          />
        ) : null}
        <div className="filters-row">
          <select
            className="input select-inline"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as typeof categoryFilter)}
            aria-label={d.treasury.category}
          >
            <option value="">{d.treasury.allCategories}</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {d.treasury.categories[c]}
              </option>
            ))}
          </select>
          <label className="filter-date">
            <span>{d.treasury.from}</span>
            <input
              className="input select-inline"
              type="date"
              value={fromFilter}
              max={toFilter || undefined}
              onChange={(e) => setFromFilter(e.target.value)}
              aria-label={d.treasury.from}
            />
          </label>
          <label className="filter-date">
            <span>{d.treasury.to}</span>
            <input
              className="input select-inline"
              type="date"
              value={toFilter}
              min={fromFilter || undefined}
              onChange={(e) => setToFilter(e.target.value)}
              aria-label={d.treasury.to}
            />
          </label>
          {categoryFilter || fromFilter || toFilter ? (
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => {
                setCategoryFilter("");
                setFromFilter("");
                setToFilter("");
              }}
            >
              {d.common.all}
            </button>
          ) : null}
        </div>

        {formOpen && write && (!editing || manage) ? (
          <form className="form-card" onSubmit={submitExpense}>
            <h3>{editing ? d.treasury.editExpense : d.treasury.newExpense}</h3>
            {formError ? <ErrorBanner message={formError} /> : null}
            <div className="form-grid">
              <Field label={d.treasury.label} required>
                <input
                  className="input"
                  required
                  value={form.label}
                  onChange={(e) => setForm({ ...form, label: e.target.value })}
                  placeholder={d.treasury.labelPlaceholder}
                />
              </Field>
              <Field label={d.treasury.category} required>
                <select
                  className="input"
                  required
                  value={form.category}
                  onChange={(e) =>
                    setForm({ ...form, category: e.target.value as ExpenseCategory })
                  }
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {d.treasury.categories[c]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={d.treasury.amount} required>
                <input
                  className="input"
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  inputMode="decimal"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                />
              </Field>
              <Field label={d.common.date} required>
                <input
                  className="input"
                  required
                  type="date"
                  value={form.date}
                  onChange={(e) => setForm({ ...form, date: e.target.value })}
                />
              </Field>
              <Field label={d.treasury.paymentMethod} required>
                <select
                  className="input"
                  required
                  value={form.paymentMethod}
                  onChange={(e) =>
                    setForm({ ...form, paymentMethod: e.target.value as PaymentMethod })
                  }
                >
                  {METHODS.map((m) => (
                    <option key={m} value={m}>
                      {d.treasury.methods[m]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={d.treasury.supplier} hint={d.common.optional}>
                <select
                  className="input"
                  value={form.supplierId}
                  onChange={(e) => setForm({ ...form, supplierId: e.target.value })}
                >
                  <option value="">{d.treasury.noSupplier}</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                  {editing?.supplierId &&
                  !suppliers.some((s) => s.id === editing.supplierId) ? (
                    <option value={editing.supplierId}>
                      {editing.supplierName ?? editing.supplierId}
                    </option>
                  ) : null}
                </select>
              </Field>
              <Field label={d.treasury.note} hint={d.common.optional}>
                <input
                  className="input"
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                />
              </Field>
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setFormOpen(false);
                  setEditing(null);
                }}
                disabled={saving}
              >
                {d.common.cancel}
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                <Banknote size={15} aria-hidden />
                {saving ? d.common.saving : editing ? d.common.save : d.common.create}
              </button>
            </div>
          </form>
        ) : null}

        {expensesLoading && expenses.length === 0 ? (
          <Loading label={d.common.loading} />
        ) : expenses.length === 0 ? (
          <EmptyState message={d.treasury.empty} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{d.common.date}</th>
                  <th>{d.treasury.label}</th>
                  <th>{d.treasury.category}</th>
                  <th className="num">{d.treasury.amount}</th>
                  <th>{d.treasury.paymentMethod}</th>
                  <th>{d.treasury.supplier}</th>
                  {manage ? <th className="actions-col">{d.common.actions}</th> : null}
                </tr>
              </thead>
              <tbody>
                {expenses.map((expense) => (
                  <tr key={expense.id}>
                    <td>{formatDate(locale, expense.date)}</td>
                    <td>
                      {expense.label}
                      {expense.note ? (
                        <div className="mini-sub">{expense.note}</div>
                      ) : null}
                    </td>
                    <td>
                      <Badge tone="gold">{d.treasury.categories[expense.category]}</Badge>
                    </td>
                    <td className="num">{formatMoney(locale, expense.amount)}</td>
                    <td>{d.treasury.methods[expense.paymentMethod]}</td>
                    <td>{expense.supplierName || "—"}</td>
                    {manage ? (
                      <td className="actions-col">
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-small"
                            onClick={() => openEdit(expense)}
                            aria-label={`${d.common.edit} — ${expense.label}`}
                          >
                            <Pencil size={14} aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-small btn-danger-ghost"
                            onClick={() => void deleteExpense(expense)}
                            disabled={deletingId === expense.id}
                            aria-label={`${d.common.delete} — ${expense.label}`}
                          >
                            <Trash2 size={14} aria-hidden />
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
