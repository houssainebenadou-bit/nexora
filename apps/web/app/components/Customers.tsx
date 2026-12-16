"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Archive, Eye, Pencil, Plus, Search } from "lucide-react";
import { api, canManage, canWrite, errorMessage, type Customer } from "../lib/api";
import { formatMoney, formatNumber } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel, type SectionProps } from "./ui";
import CustomerDetail from "./CustomerDetail";

interface CustomerForm {
  name: string;
  email: string;
  phone: string;
  address: string;
  discountPercent: string;
}

const EMPTY_FORM: CustomerForm = {
  name: "",
  email: "",
  phone: "",
  address: "",
  discountPercent: "",
};

export default function Customers(
  props: SectionProps & { initialCustomerId?: string | null },
) {
  const { d, locale, role, notify, initialCustomerId } = props;
  const [detailCustomerId, setDetailCustomerId] = useState<string | null>(
    initialCustomerId ?? null,
  );
  const write = canWrite(role);
  const manage = canManage(role);

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [form, setForm] = useState<CustomerForm>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setCustomers(await api.customers(search.trim() || undefined));
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  const visible = useMemo(
    () => customers.filter((c) => showArchived || !c.archivedAt),
    [customers, showArchived],
  );

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(c: Customer) {
    setEditing(c);
    setForm({
      name: c.name,
      email: c.email ?? "",
      phone: c.phone ?? "",
      address: c.address ?? "",
      discountPercent:
        (c.discountPercent ?? 0) > 0 ? String(c.discountPercent) : "",
    });
    setFormError(null);
    setFormOpen(true);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setFormError(null);
    const payload = {
      name: form.name.trim(),
      email: form.email.trim() || undefined,
      phone: form.phone.trim() || undefined,
      address: form.address.trim() || undefined,
      // Standing pricing is ADMIN+ server-side; MEMBER creates omit it.
      discountPercent: manage
        ? form.discountPercent.trim() === ""
          ? 0
          : Number(form.discountPercent)
        : undefined,
    };
    try {
      if (editing) {
        await api.updateCustomer(editing.id, payload);
        notify(d.customers.customerUpdated);
      } else {
        await api.createCustomer(payload);
        notify(d.customers.customerCreated);
      }
      setFormOpen(false);
      setEditing(null);
      await load();
    } catch (err) {
      setFormError(errorMessage(err, d));
    } finally {
      setSaving(false);
    }
  }

  async function archive(c: Customer) {
    if (!window.confirm(d.customers.confirmArchiveCustomer)) return;
    try {
      await api.archiveCustomer(c.id);
      notify(d.customers.customerArchived);
      await load();
    } catch (err) {
      setError(errorMessage(err, d));
    }
  }

  if (detailCustomerId) {
    return (
      <CustomerDetail
        {...props}
        customerId={detailCustomerId}
        onBack={() => setDetailCustomerId(null)}
      />
    );
  }

  return (
    <div className="stack">
      {!write ? <div className="banner banner-info">{d.common.readOnlyNotice}</div> : null}
      {write && !manage ? <div className="banner banner-info">{d.common.memberNotice}</div> : null}
      {error ? (
        <ErrorBanner
          message={`${d.customers.loadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      ) : null}

      <Panel
        title={d.customers.listTitle}
        action={
          write ? (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={15} aria-hidden /> {d.customers.newCustomer}
            </button>
          ) : undefined
        }
      >
        <div className="filters-row">
          <label className="search-box">
            <Search size={16} aria-hidden />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={d.customers.searchPlaceholder}
              aria-label={d.common.search}
            />
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            {d.customers.showArchived}
          </label>
        </div>

        {formOpen && write ? (
          <form className="form-card" onSubmit={submit}>
            <h3>{editing ? d.customers.editCustomer : d.customers.newCustomer}</h3>
            {formError ? <ErrorBanner message={formError} /> : null}
            <div className="form-grid">
              <Field label={d.common.name} required>
                <input
                  className="input"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </Field>
              <Field label={d.common.email} hint={d.common.optional}>
                <input
                  className="input"
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                />
              </Field>
              <Field label={d.common.phone} hint={d.common.optional}>
                <input
                  className="input"
                  type="tel"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </Field>
              <Field label={d.common.address} hint={d.common.optional}>
                <input
                  className="input"
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                />
              </Field>
              {manage ? (
                <Field
                  label={d.customers.discountPercent}
                  hint={d.customers.discountPercentHint}
                >
                  <input
                    className="input"
                    type="number"
                    min="0"
                    max="90"
                    step="0.01"
                    value={form.discountPercent}
                    onChange={(e) =>
                      setForm({ ...form, discountPercent: e.target.value })
                    }
                    placeholder="0"
                  />
                </Field>
              ) : null}
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setFormOpen(false)}
                disabled={saving}
              >
                {d.common.cancel}
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? d.common.saving : editing ? d.common.save : d.common.create}
              </button>
            </div>
          </form>
        ) : null}

        {loading && customers.length === 0 ? (
          <Loading label={d.common.loading} />
        ) : visible.length === 0 ? (
          <EmptyState message={search ? d.customers.empty : d.customers.emptyAll} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{d.common.name}</th>
                  <th>{d.common.email}</th>
                  <th>{d.common.phone}</th>
                  <th className="num">{d.customers.discountPercent}</th>
                  <th className="num">{d.customers.orderCount}</th>
                  <th className="num">{d.customers.totalSpent}</th>
                  <th>{d.common.status}</th>
                  <th className="actions-col">{d.common.actions}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => setDetailCustomerId(c.id)}
                        aria-label={`${d.customers.view360} — ${c.name}`}
                      >
                        {c.name}
                      </button>
                    </td>
                    <td>{c.email ?? "—"}</td>
                    <td>{c.phone ?? "—"}</td>
                    <td className="num">
                      {(c.discountPercent ?? 0) > 0 ? (
                        <Badge tone="gold">-{c.discountPercent}%</Badge>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="num">{formatNumber(locale, c.orderCount)}</td>
                    <td className="num">{formatMoney(locale, c.totalSpent)}</td>
                    <td>
                      {c.archivedAt ? (
                        <Badge tone="muted">{d.customers.archived}</Badge>
                      ) : (
                        <Badge tone="green">{d.inventory.statusActive}</Badge>
                      )}
                    </td>
                    <td className="actions-col">
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-small"
                          onClick={() => setDetailCustomerId(c.id)}
                        >
                          <Eye size={14} aria-hidden /> {d.customers.view360}
                        </button>
                      {manage && !c.archivedAt ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-ghost btn-small"
                            onClick={() => openEdit(c)}
                            aria-label={`${d.common.edit} — ${c.name}`}
                          >
                            <Pencil size={14} aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-small btn-danger-ghost"
                            onClick={() => void archive(c)}
                            aria-label={`${d.common.archive} — ${c.name}`}
                          >
                            <Archive size={14} aria-hidden />
                          </button>
                        </>
                      ) : null}
                      </div>
                    </td>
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
