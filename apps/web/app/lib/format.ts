import type { Locale } from "./i18n";

/** BCP-47 tag used for Intl formatting per UI locale. */
export function intlLocale(locale: Locale): string {
  return locale === "fr" ? "fr-MA" : "en-GB";
}

/** Money fields may arrive as string | number from the API. */
export function num(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function formatMoney(locale: Locale, value: string | number | null | undefined): string {
  return new Intl.NumberFormat(intlLocale(locale), {
    style: "currency",
    currency: "MAD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num(value));
}

export function formatNumber(locale: Locale, value: string | number | null | undefined): string {
  return new Intl.NumberFormat(intlLocale(locale)).format(num(value));
}

export function formatDate(locale: Locale, iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat(intlLocale(locale), {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

export function formatDateTime(locale: Locale, iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat(intlLocale(locale), {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

/** Short day/month label for chart axes. Accepts a YYYY-MM-DD date string. */
export function formatDayLabel(locale: Locale, date: string): string {
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  return new Intl.DateTimeFormat(intlLocale(locale), {
    day: "2-digit",
    month: "2-digit",
  }).format(d);
}
