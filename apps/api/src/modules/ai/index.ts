
/**
 * Deterministic data tools for the AI copilot (item 20).
 *
 * Architecture choice: deterministic intent routing in code instead of
 * Gemini function-calling. The question is matched against FR / EN /
 * Darija (Arabic script + Latin script) keyword patterns, 1-3 tools
 * are selected, and each tool runs bounded, tenant-scoped Prisma
 * queries (organizationId always comes from the authenticated context,
 * never from the client or the model) and computes its figures in
 * code (integer cents). Gemini only synthesises prose from the base
 * summary + tool results JSON; it never queries anything itself, so
 * every number in an answer is traceable to a tool result / figure.
 * This is testable without a provider and works identically in direct
 * mode and relay mode (the relay only receives the enriched summary).
 *
 * Optional delegates (customerReturn, purchaseReceipt, lot) are
 * accessed structurally and guarded, like AuditService does: if a
 * delegate is absent (older generated client / partial fake), the
 * tool reports `available: false` instead of breaking compilation or
 * the request, and lights up automatically once the table exists.
 */

import { TenantTx } from '../../prisma/prisma.service';
import { DAY_MS, ToolContext } from './shared';
import {
  AiToolName,
  AiToolResult,
  DetectedLanguage,
} from './types';
import { dormantProducts, expiringLots, lowStockReorder } from './tools/inventory';
import { customerDebts, overdueInvoices, topCustomers } from './tools/customers';
import { returnsSummary } from './tools/returns';
import { marginSummary, salesForecast, salesSummary } from './tools/sales';
import { treasurySummary } from './tools/treasury';

export * from './types';
export { makeCustomerPseudonymizer } from './shared';
export {
  detectLanguage,
  normalizeQuestion,
  parsePeriodDays,
  selectTools,
} from './language';
export { suggestedQuestionsFor } from './suggestions';

const TOOL_RUNNERS: Record<AiToolName, (ctx: ToolContext) => Promise<AiToolResult>> = {
  sales_summary: salesSummary,
  margin_summary: marginSummary,
  treasury_summary: treasurySummary,
  customer_debts: customerDebts,
  top_customers: topCustomers,
  overdue_invoices: overdueInvoices,
  low_stock_reorder: lowStockReorder,
  expiring_lots: expiringLots,
  returns_summary: returnsSummary,
  dormant_products: dormantProducts,
  sales_forecast: salesForecast,
};

/**
 * Run the selected tools for one tenant. A failing tool degrades to
 * `available: false` (no error detail leaks) so the copilot can still
 * answer from the base summary and say what is missing.
 */
export async function runAiTools(
  prisma: TenantTx,
  organizationId: string,
  tools: AiToolName[],
  periodDays: number,
  lang: DetectedLanguage,
  now: Date = new Date(),
): Promise<AiToolResult[]> {
  const ctx: ToolContext = {
    prisma,
    organizationId,
    periodDays,
    lang,
    now,
    from: new Date(now.getTime() - periodDays * DAY_MS),
  };
  return Promise.all(
    tools.map(async (tool) => {
      try {
        return await TOOL_RUNNERS[tool](ctx);
      } catch {
        return {
          tool,
          available: false,
          figures: [],
          note: 'This data could not be loaded; say the information is unavailable.',
        } satisfies AiToolResult;
      }
    }),
  );
}
