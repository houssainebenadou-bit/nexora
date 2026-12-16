/**
 * i18n entry point. Dictionaries live in ./fr and ./en; this module
 * re-exports them and owns locale persistence, so existing imports
 * from "../lib/i18n" keep working unchanged.
 */
import { fr, type Dict, type Locale } from "./fr";
import { en } from "./en";

export { fr } from "./fr";
export { en } from "./en";
export type { Dict, Locale } from "./fr";

export const dictionaries: Record<Locale, Dict> = { fr, en };

export const LOCALE_STORAGE_KEY = "nexora-locale";

export function loadLocale(): Locale {
  if (typeof window === "undefined") return "fr";
  try {
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return saved === "en" ? "en" : "fr";
  } catch {
    return "fr";
  }
}

export function saveLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // storage unavailable (private mode): locale simply won't persist
  }
}
