"use client";

import type { ReactNode } from "react";
import { AlertTriangle, Inbox, Loader2 } from "lucide-react";
import type { Role } from "../lib/api";
import type { Dict, Locale } from "../lib/i18n";

export type SectionId =
  | "overview"
  | "inventory"
  | "sales"
  | "customers"
  | "procurement"
  | "invoices"
  | "returns"
  | "treasury"
  | "reports"
  | "ai"
  | "hr"
  | "account"
  | "settings";

export interface SectionProps {
  d: Dict;
  locale: Locale;
  role: Role;
  /** Current organization — scopes the offline cache/queue (round 4). */
  organizationId: string;
  notify: (message: string) => void;
  onNavigate?: (section: SectionId) => void;
  /** Open the Customer 360 profile (from Sales / Invoices customer names). */
  onOpenCustomer?: (customerId: string) => void;
  /** Open the Returns section with the create form for this order. */
  onCreateReturn?: (orderId: string) => void;
}

export function Loading({ label }: { label: string }) {
  return (
    <div className="state-box" role="status" aria-live="polite">
      <Loader2 className="spin" size={22} aria-hidden />
      <span>{label}</span>
    </div>
  );
}

export function ErrorBanner({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="banner banner-error" role="alert">
      <AlertTriangle size={16} aria-hidden />
      <span>{message}</span>
      {onRetry && retryLabel ? (
        <button type="button" className="btn btn-ghost btn-small" onClick={onRetry}>
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({ message }: { message: string }) {
  return (
    <div className="state-box state-empty">
      <Inbox size={22} aria-hidden />
      <span>{message}</span>
    </div>
  );
}

export function Panel({
  title,
  action,
  children,
  className,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel${className ? ` ${className}` : ""}`}>
      <div className="panel-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Badge({
  tone,
  children,
}: {
  tone: "gold" | "green" | "red" | "amber" | "muted";
  children: ReactNode;
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Field({
  label,
  required,
  hint,
  children,
}: {
  label: string;
  required?: boolean;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">
        {label}
        {required ? <span aria-hidden> *</span> : null}
        {hint ? <span className="field-hint"> ({hint})</span> : null}
      </span>
      {children}
    </label>
  );
}
