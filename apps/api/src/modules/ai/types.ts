/** AI copilot tool types and tool-name registry. (split from ai-tools.ts) */

export type AiLanguage = 'fr' | 'en' | 'darija';
export type AiScript = 'arabic' | 'latin';

export interface DetectedLanguage {
  language: AiLanguage;
  script: AiScript;
  /** True when the question itself carried a clear language signal. */
  confident: boolean;
}

export const AI_TOOL_NAMES = [
  'sales_summary',
  'margin_summary',
  'treasury_summary',
  'customer_debts',
  'top_customers',
  'overdue_invoices',
  'low_stock_reorder',
  'expiring_lots',
  'returns_summary',
  'dormant_products',
  'sales_forecast',
] as const;
export type AiToolName = (typeof AI_TOOL_NAMES)[number];

export interface AiFigure {
  /** Stable machine key (frontend may localise by key). */
  key: string;
  /** Server-localised label in the answer language. */
  label: string;
  value: number;
  unit: 'MAD' | 'count' | 'units' | '%';
}

export interface AiToolResult {
  tool: AiToolName;
  available: boolean;
  /** Present when available; bounded JSON, amounts in MAD (numbers). */
  data?: Record<string, unknown>;
  /** Headline figures extracted deterministically from `data`. */
  figures: AiFigure[];
  /** Present when unavailable, or a caveat the model must respect. */
  note?: string;
}
