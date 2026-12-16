/** Shared helpers for AI tools: money/discount math, figure labels,
 * tool context and optional-delegate access. (split from ai-tools.ts) */
import { moneyNumber, roundMoney } from '../common/common';
import { TenantTx } from '../../prisma/prisma.service';
import { allocateProportionalCents } from '../promos/promos.service';
import { AiFigure, DetectedLanguage } from './types';

export const DAY_MS = 86_400_000;

/**
 * Customer pseudonyms for anything that may reach the LLM provider:
 * real customer names never leave the API. Within one tool result
 * the same customer keeps the same label ("Client A", "Client B",
 * ...), so rankings/debts stay readable without identifying anyone.
 * A fresh pseudonymizer per tool call means labels are not stable
 * across questions and cannot be correlated over time.
 */
export function makeCustomerPseudonymizer(): (name: string) => string {
  const labels = new Map<string, string>();
  return (name: string) => {
    let label = labels.get(name);
    if (!label) {
      let n = labels.size;
      let suffix = '';
      do {
        suffix = String.fromCharCode(65 + (n % 26)) + suffix;
        n = Math.floor(n / 26) - 1;
      } while (n >= 0);
      label = `Client ${suffix}`;
      labels.set(name, label);
    }
    return label;
  };
}
export const cents = (value: unknown) => Math.round(moneyNumber(value) * 100);
export const fromCents = (value: number) => roundMoney(value / 100);

/**
 * Promo/customer discounts (v0.6.0): SalesOrder.total is HT AFTER
 * discount and discountTotal is the HT magnitude, but item.lineTotal
 * stays pre-discount. Any aggregation summing lineTotal must net the
 * discount out — per order for totals, allocated over lines
 * proportionally to line gross for product buckets. Allocation is
 * the same largest-remainder, item-id-sorted, gross-capped rule
 * invoices/return credits use, so discounted sales and their
 * (already discounted) return credits net symmetrically.
 * Aggregations over order.total need no adjustment.
 */
export function cappedDiscountCents(grossCents: number, discountTotal: unknown): number {
  return Math.min(grossCents, Math.max(0, cents(discountTotal ?? 0)));
}

/** Per-line discount shares (cents), aligned with `items` order. */
export function discountSharesCents(
  items: { id?: string; lineTotal: unknown }[],
  discountTotal: unknown,
): number[] {
  const gross = items.map((item) => cents(item.lineTotal));
  const sortedIndexes = items
    .map((item, index) => ({ id: String(item.id ?? ''), index }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const allocation = allocateProportionalCents(
    sortedIndexes.map(({ index }) => gross[index]),
    cappedDiscountCents(
      gross.reduce((sum, value) => sum + value, 0),
      discountTotal,
    ),
  );
  const shares = items.map(() => 0);
  sortedIndexes.forEach(({ index }, position) => {
    shares[index] = allocation[position];
  });
  return shares;
}

export type LangKey = 'fr' | 'en' | 'darijaArabic' | 'darijaLatin';
export const langKey = (lang: DetectedLanguage): LangKey =>
  lang.language === 'darija'
    ? lang.script === 'arabic'
      ? 'darijaArabic'
      : 'darijaLatin'
    : lang.language;

/* ------------------------------------------------------------------ */
/* Figure labels                                                       */
/* ------------------------------------------------------------------ */

export const FIGURE_LABELS: Record<string, Record<LangKey, string>> = {
  revenue: { fr: "Chiffre d'affaires", en: 'Revenue', darijaArabic: 'المبيعات', darijaLatin: 'Lmabi3at' },
  orders: { fr: 'Commandes', en: 'Orders', darijaArabic: 'الطلبات', darijaLatin: 'Les commandes' },
  avgBasket: { fr: 'Panier moyen', en: 'Average basket', darijaArabic: 'متوسط الطلب', darijaLatin: 'Moyenne dyal commande' },
  revenueChangePct: { fr: 'Évolution des ventes', en: 'Sales change', darijaArabic: 'تطور المبيعات', darijaLatin: 'Tatawor lmabi3at' },
  margin: { fr: 'Marge brute', en: 'Gross margin', darijaArabic: 'هامش الربح', darijaLatin: 'Marge dyal ribh' },
  marginPct: { fr: 'Taux de marge', en: 'Margin rate', darijaArabic: 'نسبة هامش الربح', darijaLatin: 'Nisbat lmarge' },
  paidRevenue: { fr: 'Encaissements', en: 'Cash received', darijaArabic: 'الفلوس لي دخلت', darijaLatin: 'Lflouss li dkhlat' },
  expensesTotal: { fr: 'Dépenses', en: 'Expenses', darijaArabic: 'المصاريف', darijaLatin: 'Lmasarif' },
  cashPositionEstimate: { fr: 'Position de caisse estimée', en: 'Estimated cash position', darijaArabic: 'وضعية الخزينة التقديرية', darijaLatin: 'Wad3iyat lflouss taqdiriya' },
  unpaidReceivables: { fr: 'Créances impayées', en: 'Unpaid receivables', darijaArabic: 'الديون لي مازال ما تخلصاتش', darijaLatin: 'Dyoun li mazal ma tkhalssatch' },
  netProfit: { fr: 'Résultat net', en: 'Net profit', darijaArabic: 'الربح الصافي', darijaLatin: 'Ribh safi' },
  totalNetDebt: { fr: 'Dette clients nette', en: 'Net customer debt', darijaArabic: 'مجموع ديون الزبناء', darijaLatin: 'Majmou3 dyoun les clients' },
  customersWithDebt: { fr: 'Clients débiteurs', en: 'Customers with debt', darijaArabic: 'الزبناء لي عندهم دين', darijaLatin: 'Les clients li 3andhoum dayn' },
  overdueAmount: { fr: 'Montant en retard', en: 'Overdue amount', darijaArabic: 'المبلغ المتأخر', darijaLatin: 'Lmablagh lmot2akhir' },
  overdueCount: { fr: 'Factures en retard', en: 'Overdue invoices', darijaArabic: 'الفواتير المتأخرة', darijaLatin: 'Les factures lmot2akhra' },
  lowStockCount: { fr: 'Produits en stock faible', en: 'Low-stock products', darijaArabic: 'المنتجات لي الستوك ديالهم قليل', darijaLatin: 'Les produits li stock dyalhoum qalil' },
  estimatedReorderCost: { fr: 'Coût de réapprovisionnement estimé', en: 'Estimated reorder cost', darijaArabic: 'تكلفة إعادة الطلب التقديرية', darijaLatin: 'Taklifat i3adat talab taqdiriya' },
  expiredLots: { fr: 'Lots périmés', en: 'Expired lots', darijaArabic: 'اللوطات المنتهية الصلاحية', darijaLatin: 'Les lots li salat salhiya dyalhoum' },
  expiringSoonUnits: { fr: 'Unités bientôt périmées', en: 'Units expiring soon', darijaArabic: 'الوحدات لي غادي تسالي صلاحيتهم', darijaLatin: 'Les unités li ghadi tsali salhiya dyalhoum' },
  returnsCount: { fr: 'Retours', en: 'Returns', darijaArabic: 'المرتجعات', darijaLatin: 'Les retours' },
  returnsCreditTtc: { fr: 'Avoirs émis (TTC)', en: 'Credit notes issued (incl. tax)', darijaArabic: 'مجموع الأفوار', darijaLatin: 'Majmou3 les avoirs' },
  returnRatePct: { fr: 'Taux de retour', en: 'Return rate', darijaArabic: 'نسبة المرتجعات', darijaLatin: 'Nisbat lmortaja3at' },
  dormantCount: { fr: 'Produits dormants', en: 'Dormant products', darijaArabic: 'المنتجات الراكدة', darijaLatin: 'Les produits rakdin' },
  dormantValueAtCost: { fr: 'Valeur dormante (au coût)', en: 'Dormant value (at cost)', darijaArabic: 'قيمة الستوك الراكد', darijaLatin: 'Qimat stock raked' },
  projectedNext30Revenue: { fr: 'Ventes projetées (30 j)', en: 'Projected sales (30d)', darijaArabic: 'المبيعات المتوقعة', darijaLatin: 'Lmabi3at lmotawaqa3a' },
  trendPct: { fr: 'Tendance des ventes', en: 'Sales trend', darijaArabic: 'اتجاه المبيعات', darijaLatin: 'Itijah lmabi3at' },
  topCustomersRevenue: { fr: 'CA des meilleurs clients', en: 'Top customers revenue', darijaArabic: 'مبيعات أحسن الزبناء', darijaLatin: 'Mabi3at ahsan clients' },
};

export function figure(
  lang: DetectedLanguage,
  key: string,
  value: number,
  unit: AiFigure['unit'],
): AiFigure {
  return {
    key,
    label: FIGURE_LABELS[key]?.[langKey(lang)] ?? key,
    value: roundMoney(value),
    unit,
  };
}

/* ------------------------------------------------------------------ */
/* Tool implementations (tenant-scoped, bounded, computed in code)     */
/* ------------------------------------------------------------------ */

export interface ToolContext {
  // Org-scoped transaction client from PrismaService.withOrganization
  // (RLS GUC set by the caller); tools must never receive the root
  // client, which would run tenant queries unscoped.
  prisma: TenantTx;
  organizationId: string;
  periodDays: number;
  lang: DetectedLanguage;
  now: Date;
  from: Date;
}

/** Optional delegate access (guarded; see header comment). */
export function optionalDelegate<T>(prisma: TenantTx, name: string): T | null {
  const delegate = (prisma as unknown as Record<string, unknown>)[name] as
    | Record<string, unknown>
    | undefined;
  return delegate && typeof delegate.findMany === 'function'
    ? (delegate as T)
    : null;
}

export interface ReturnDelegate {
  findMany: (args: unknown) => Promise<
    { invoiceId: string | null; totalTtc: unknown }[]
  >;
  aggregate: (args: unknown) => Promise<{
    _count: { _all: number };
    _sum: { subtotalHt: unknown; totalTva: unknown; totalTtc: unknown };
  }>;
}

/** Confirmed return credits per invoice id (empty when unavailable). */
export async function returnCreditsByInvoice(
  ctx: ToolContext,
  invoiceIds: string[],
): Promise<Map<string, number>> {
  const credits = new Map<string, number>();
  const delegate = optionalDelegate<ReturnDelegate>(ctx.prisma, 'customerReturn');
  if (!delegate || invoiceIds.length === 0) return credits;
  try {
    const rows = await delegate.findMany({
      where: {
        organizationId: ctx.organizationId,
        status: 'CONFIRMED',
        invoiceId: { in: invoiceIds },
      },
      select: { invoiceId: true, totalTtc: true },
    });
    for (const row of rows) {
      if (!row.invoiceId) continue;
      credits.set(
        row.invoiceId,
        (credits.get(row.invoiceId) ?? 0) + cents(row.totalTtc),
      );
    }
  } catch {
    return new Map();
  }
  return credits;
}
