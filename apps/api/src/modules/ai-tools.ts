import { TenantTx } from '../prisma/prisma.service';
import { moneyNumber, roundMoney } from './common';
import { allocateProportionalCents } from './promos.service';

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

const DAY_MS = 86_400_000;
const cents = (value: unknown) => Math.round(moneyNumber(value) * 100);
const fromCents = (value: number) => roundMoney(value / 100);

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
function cappedDiscountCents(grossCents: number, discountTotal: unknown): number {
  return Math.min(grossCents, Math.max(0, cents(discountTotal ?? 0)));
}

/** Per-line discount shares (cents), aligned with `items` order. */
function discountSharesCents(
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

/* ------------------------------------------------------------------ */
/* Language detection                                                  */
/* ------------------------------------------------------------------ */

const LATIN_DARIJA_MARKERS = [
  'chhal', 'ch7al', 'wach', 'bghit', 'bghina', 'khassna', 'khassni',
  'ghadi', 'dyal', 'flouss', 'lflouss', 'lyoum', 'chhar', 'sala',
  'salat', 'ma3a', 'kifach', '3lach', 'chkoun', 'finahowa', 'daba',
  'bzaf', 'shwiya', 'kayn', 'kayna', 'makaynch', 'tba3', 'bi3na',
  'khallas', 'khallasch', 'dyoun', 'masarif', 'ribh', 'khsara',
  'sel3a', 'zboun', 'zaboun', 'clients dyalna',
];
const EN_MARKERS = [
  'what', 'how', 'who', 'which', 'show', 'give', 'list', 'overdue',
  'unpaid', 'revenue', 'sales', 'margin', 'treasury', 'cash', 'debt',
  'debts', 'owe', 'owes', 'reorder', 'restock', 'forecast', 'returns',
  'expiring', 'dormant', 'customers', 'expenses', 'profit', 'low stock', 'top', 'this month', 'last month',
];
const FR_MARKERS = [
  'quel', 'quels', 'quelle', 'quelles', 'combien', 'montre', 'donne',
  'liste', 'ventes', 'marge', 'tresorerie', 'caisse', 'dettes',
  'impayes', 'retard', 'reapprovisionnement', 'rupture', 'previsions',
  'retours', 'peremption', 'dormant', 'clients', 'depenses',
  'benefice', 'stock faible', 'ce mois', 'mois dernier', 'chiffre',
  'doivent', 'doit', 'commander',
];

/** Lowercase + strip accents/Arabic diacritics so patterns stay simple. */
export function normalizeQuestion(question: string): string {
  return question
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

function markerScore(normalized: string, markers: string[]): number {
  let score = 0;
  for (const marker of markers) {
    const pattern = new RegExp(
      `(^|[^a-z0-9])${marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`,
    );
    if (pattern.test(normalized)) score += 1;
  }
  return score;
}

/**
 * Detect the answer language from the question itself. Arabic script
 * answers in Moroccan Darija (Arabic script); strong Latin-Darija
 * markers answer in Darija (Latin script); otherwise FR vs EN marker
 * scores decide. When the question carries no clear signal, the
 * client locale is used (confident=false).
 */
export function detectLanguage(
  question: string,
  fallbackLocale?: AiLanguage,
): DetectedLanguage {
  if (/[\u0600-\u06ff]/.test(question)) {
    return { language: 'darija', script: 'arabic', confident: true };
  }
  const normalized = normalizeQuestion(question);
  const darija = markerScore(normalized, LATIN_DARIJA_MARKERS);
  const en = markerScore(normalized, EN_MARKERS);
  const fr = markerScore(normalized, FR_MARKERS);
  if (darija >= 1 && darija >= en && darija >= fr) {
    return { language: 'darija', script: 'latin', confident: true };
  }
  if (en > fr) return { language: 'en', script: 'latin', confident: true };
  if (fr > en) return { language: 'fr', script: 'latin', confident: true };
  const fallback = fallbackLocale ?? 'fr';
  return {
    language: fallback,
    script: fallback === 'darija' ? 'arabic' : 'latin',
    confident: false,
  };
}

/* ------------------------------------------------------------------ */
/* Period parsing                                                      */
/* ------------------------------------------------------------------ */

/** Period length in days mentioned in the question (default 30). */
export function parsePeriodDays(question: string): number {
  const q = normalizeQuestion(question);
  const numeric = q.match(/(\d{1,3})\s*(jours?|days?|يوم|ايام)/);
  if (numeric) {
    return Math.min(365, Math.max(1, Number(numeric[1])));
  }
  if (/\b(annee|year|عام|سنه)\b/.test(q) || q.includes('هاد العام')) return 365;
  if (/trimestre|quarter|ربع سنه|3 mois|3 months/.test(q)) return 90;
  if (/semaine|week|اسبوع|سيمانه|simana/.test(q)) return 7;
  if (/aujourd|today|اليوم|lyoum|hier|yesterday|البارح/.test(q)) return 1;
  return 30;
}

/* ------------------------------------------------------------------ */
/* Deterministic intent routing                                        */
/* ------------------------------------------------------------------ */

const INTENT_PATTERNS: { tool: AiToolName; patterns: RegExp[] }[] = [
  {
    tool: 'treasury_summary',
    patterns: [
      /tresorerie|caisse|liquidite|flux de tresorerie/,
      /treasury|cash (position|flow)|liquidity/,
      /depenses|charges|expenses|spending/,
      /benefice net|resultat net|net profit/,
      /الخزينه|الفلوس|المصاريف|الصافي|الكيس/,
      /flouss|lflouss|masarif|khazina/,
    ],
  },
  {
    tool: 'customer_debts',
    patterns: [
      /dettes?|impayes?|creances?|qui (me |nous )?doit|doivent/,
      /debts?|owes?|unpaid|receivables?|outstanding/,
      /ديون|دين|ما خلص|مازال ما خلص|كي تسال|كنتسال|يسالوني/,
      /dyoun|dayn|ma khallas|chkoun kaytsal/,
    ],
  },
  {
    tool: 'overdue_invoices',
    patterns: [
      /en retard|echeance|factures? (en retard|impayees?|echues?)/,
      /overdue|late (payment|invoice)|past due/,
      /تاخير|فات الاجل|فواتير متاخره|تجاوز الاجل/,
      /retard|fat l ajal/,
    ],
  },
  {
    tool: 'margin_summary',
    patterns: [
      /marge|rentabilite|profit par|plus rentable/,
      /margin|profitab|most profitable|gross profit/,
      /هامش|الربح ديال|ارباح المنتجات/,
      /marge|ribh dyal/,
    ],
  },
  {
    tool: 'sales_forecast',
    patterns: [
      /prevision|prevoir|projection|mois prochain|prochain mois|a venir/,
      /forecast|predict|next month|projection|outlook/,
      /توقع|الشهر الجاي|غادي نبيع|المستقبل/,
      /chhar jay|ghadi nbi3|previsions?/,
    ],
  },
  {
    tool: 'low_stock_reorder',
    patterns: [
      /stock faible|rupture|reapprovisionn|commander|seuil/,
      /low stock|reorder|restock|running out|out of stock/,
      /سالي الستوك|غادي يسالي|خاصنا نطلبو|نعاودو نطلبو|الستوك قليل/,
      /sala stock|ghadi ysali|khassna ntalbo|stock qalil/,
    ],
  },
  {
    tool: 'expiring_lots',
    patterns: [
      /peremption|expire|expiration|lots?/,
      /expir|expiry|shelf life/,
      /الصلاحيه|غادي تسالي الصلاحيه|انتهاء/,
      /peremption|salhiya/,
    ],
  },
  {
    tool: 'returns_summary',
    patterns: [
      /retours?|avoirs?|remboursement/,
      /returns?|refund|credit notes?/,
      /مرتجعات|رجعو السلعه|الرجوع ديال السلعه|avoir/,
      /rja3o sel3a|retour dyal/,
    ],
  },
  {
    tool: 'dormant_products',
    patterns: [
      /dormants?|invendus?|ne se vend|stock mort|sans vente/,
      /dormant|not selling|dead stock|unsold|slow.moving/,
      /ما كيتباع|راكد|ما تباع/,
      /ma kaytba3ch|ma tba3ch|raked/,
    ],
  },
  {
    tool: 'top_customers',
    patterns: [
      /meilleurs? clients?|top clients?|plus gros clients?/,
      /top customers?|best customers?|biggest customers?/,
      /احسن زبناء|اكبر زبناء|افضل العملاء/,
      /ahsan clients|akbar clients/,
    ],
  },
  {
    tool: 'sales_summary',
    patterns: [
      /ventes?|chiffre d.affaires|vendu|commandes?/,
      /sales|revenue|sold|orders?/,
      /المبيعات|شحال بعنا|بعنا|البيع/,
      /chhal bi3na|mabi3at|bi3na/,
    ],
  },
];

/**
 * Select 1-3 tools for a question, best intent match first. Generic
 * questions fall back to sales + treasury so the answer is still
 * grounded in current figures (the base summary is always included
 * separately by the caller).
 */
export function selectTools(question: string): AiToolName[] {
  const q = normalizeQuestion(question);
  const scored = INTENT_PATTERNS.map(({ tool, patterns }, index) => ({
    tool,
    index,
    score: patterns.filter((p) => p.test(q)).length,
  }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 3)
    .map((entry) => entry.tool);
  return scored.length > 0 ? scored : ['sales_summary', 'treasury_summary'];
}

/* ------------------------------------------------------------------ */
/* Suggested follow-up questions                                       */
/* ------------------------------------------------------------------ */

type LangKey = 'fr' | 'en' | 'darijaArabic' | 'darijaLatin';
const langKey = (lang: DetectedLanguage): LangKey =>
  lang.language === 'darija'
    ? lang.script === 'arabic'
      ? 'darijaArabic'
      : 'darijaLatin'
    : lang.language;

const SUGGESTIONS: Record<AiToolName | 'default', Record<LangKey, string>> = {
  sales_summary: {
    fr: "Quelles sont mes ventes ce mois-ci ?",
    en: 'What are my sales this month?',
    darijaArabic: 'شحال بعنا هاد الشهر؟',
    darijaLatin: 'Chhal bi3na had chhar?',
  },
  margin_summary: {
    fr: 'Quels produits ont la meilleure marge ?',
    en: 'Which products have the best margin?',
    darijaArabic: 'شنو هما المنتجات لي عندهم أحسن هامش ربح؟',
    darijaLatin: 'Chnou houma les produits li 3andhoum ahsan marge?',
  },
  treasury_summary: {
    fr: 'Quelle est ma position de trésorerie ?',
    en: 'What is my cash position?',
    darijaArabic: 'شنو هي وضعية الخزينة ديالي؟',
    darijaLatin: 'Chnou hiya wad3iyat lflouss dyali?',
  },
  customer_debts: {
    fr: 'Quels clients me doivent de l’argent ?',
    en: 'Which customers owe me money?',
    darijaArabic: 'شكون هما الزبناء لي مازال ما خلصوش؟',
    darijaLatin: 'Chkoun houma les clients li mazal ma khallasouch?',
  },
  top_customers: {
    fr: 'Qui sont mes meilleurs clients ?',
    en: 'Who are my top customers?',
    darijaArabic: 'شكون هما أحسن الزبناء عندي؟',
    darijaLatin: 'Chkoun houma ahsan clients 3andi?',
  },
  overdue_invoices: {
    fr: 'Quelles factures sont en retard ?',
    en: 'Which invoices are overdue?',
    darijaArabic: 'شنو هما الفواتير لي فات الأجل ديالهم؟',
    darijaLatin: 'Chnou houma les factures li fat l ajal dyalhoum?',
  },
  low_stock_reorder: {
    fr: 'Quels produits dois-je recommander ?',
    en: 'Which products should I reorder?',
    darijaArabic: 'شنو هما المنتجات لي خاصنا نعاودو نطلبو؟',
    darijaLatin: 'Chnou houma les produits li khassna n3awdo ntalbo?',
  },
  expiring_lots: {
    fr: 'Quels lots arrivent à péremption ?',
    en: 'Which lots are expiring soon?',
    darijaArabic: 'شنو هما اللوطات لي غادي تسالي الصلاحية ديالهم؟',
    darijaLatin: 'Chnou houma les lots li ghadi tsali salhiya dyalhoum?',
  },
  returns_summary: {
    fr: 'Combien de retours ce mois-ci ?',
    en: 'How many returns this month?',
    darijaArabic: 'شحال من مرتجعات كانو هاد الشهر؟',
    darijaLatin: 'Chhal men retours kanou had chhar?',
  },
  dormant_products: {
    fr: 'Quels produits ne se vendent plus ?',
    en: 'Which products are not selling?',
    darijaArabic: 'شنو هما المنتجات لي ما كيتباعوش؟',
    darijaLatin: 'Chnou houma les produits li ma kaytba3ouch?',
  },
  sales_forecast: {
    fr: 'Quelle est la prévision de ventes du mois prochain ?',
    en: 'What is next month’s sales forecast?',
    darijaArabic: 'شنو هو التوقع ديال المبيعات ديال الشهر الجاي؟',
    darijaLatin: 'Chnou houwa tawaqo3 dyal lmabi3at dyal chhar jay?',
  },
  default: {
    fr: 'Comment va mon entreprise ?',
    en: 'How is my business doing?',
    darijaArabic: 'كيفاش دايرة الخدمة عندي؟',
    darijaLatin: 'Kifach dayra lkhedma 3andi?',
  },
};

/** Three localised follow-ups: unused tools first, then defaults. */
export function suggestedQuestionsFor(
  lang: DetectedLanguage,
  toolsUsed: AiToolName[],
): string[] {
  const key = langKey(lang);
  const preferred: (AiToolName | 'default')[] = [
    'customer_debts',
    'low_stock_reorder',
    'treasury_summary',
    'sales_forecast',
    'margin_summary',
    'returns_summary',
    'default',
  ];
  const picks = preferred.filter(
    (tool) => tool === 'default' || !toolsUsed.includes(tool),
  );
  return picks.slice(0, 3).map((tool) => SUGGESTIONS[tool][key]);
}

/* ------------------------------------------------------------------ */
/* Figure labels                                                       */
/* ------------------------------------------------------------------ */

const FIGURE_LABELS: Record<string, Record<LangKey, string>> = {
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

function figure(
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

interface ToolContext {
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
function optionalDelegate<T>(prisma: TenantTx, name: string): T | null {
  const delegate = (prisma as unknown as Record<string, unknown>)[name] as
    | Record<string, unknown>
    | undefined;
  return delegate && typeof delegate.findMany === 'function'
    ? (delegate as T)
    : null;
}

interface ReturnDelegate {
  findMany: (args: unknown) => Promise<
    { invoiceId: string | null; totalTtc: unknown }[]
  >;
  aggregate: (args: unknown) => Promise<{
    _count: { _all: number };
    _sum: { subtotalHt: unknown; totalTva: unknown; totalTtc: unknown };
  }>;
}

/** Confirmed return credits per invoice id (empty when unavailable). */
async function returnCreditsByInvoice(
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

async function salesSummary(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, from, now, periodDays, lang } = ctx;
  const prevFrom = new Date(from.getTime() - periodDays * DAY_MS);
  const aggregate = (gte: Date, lt?: Date) =>
    prisma.salesOrder.aggregate({
      where: {
        organizationId,
        status: 'CONFIRMED',
        createdAt: lt ? { gte, lt } : { gte, lte: now },
      },
      _count: { _all: true },
      _sum: { total: true },
    });
  const [current, previous, topProducts, discountedOrders] = await Promise.all([
    aggregate(from),
    aggregate(prevFrom, from),
    prisma.salesOrderItem.groupBy({
      by: ['productId', 'productName', 'sku'],
      where: {
        order: { organizationId, status: 'CONFIRMED', createdAt: { gte: from, lte: now } },
      },
      _sum: { quantity: true, lineTotal: true },
      orderBy: { _sum: { lineTotal: 'desc' } },
      take: 5,
    }),
    // groupBy sums pre-discount lineTotal; fetch only discounted
    // orders to net each product's allocated discount share out of
    // the displayed top-products revenue (headline revenue above
    // already sums order.total, i.e. after discount). Guarded like
    // the optional delegates: a partial fake without findMany
    // degrades to gross top-products instead of crashing the tool.
    typeof prisma.salesOrder.findMany === 'function'
      ? prisma.salesOrder.findMany({
          where: {
            organizationId,
            status: 'CONFIRMED',
            createdAt: { gte: from, lte: now },
            discountTotal: { gt: 0 },
          },
          select: {
            discountTotal: true,
            items: {
              select: { id: true, productId: true, productName: true, sku: true, lineTotal: true },
            },
          },
        })
      : Promise.resolve([]),
  ]);
  const discountByProduct = new Map<string, number>();
  for (const order of discountedOrders) {
    const shares = discountSharesCents(order.items, order.discountTotal);
    order.items.forEach((item, index) => {
      const key = `${item.productId}\0${item.productName}\0${item.sku}`;
      discountByProduct.set(key, (discountByProduct.get(key) ?? 0) + shares[index]);
    });
  }
  const revenueCents = cents(current._sum.total ?? 0);
  const prevRevenueCents = cents(previous._sum.total ?? 0);
  const orders = current._count._all;
  const changePct =
    prevRevenueCents > 0
      ? roundMoney(((revenueCents - prevRevenueCents) / prevRevenueCents) * 100)
      : null;
  return {
    tool: 'sales_summary',
    available: true,
    data: {
      periodDays,
      from: from.toISOString(),
      to: now.toISOString(),
      orders,
      revenue: fromCents(revenueCents),
      avgBasket: orders > 0 ? fromCents(Math.round(revenueCents / orders)) : 0,
      previousPeriod: {
        orders: previous._count._all,
        revenue: fromCents(prevRevenueCents),
      },
      revenueChangePct: changePct,
      // Ranked by net revenue (the DB take-5 is by gross lineTotal,
      // so a heavily discounted product can only drop, never enter).
      topProducts: topProducts
        .map((p) => ({
          name: p.productName,
          sku: p.sku,
          quantitySold: p._sum.quantity ?? 0,
          revenue: fromCents(
            cents(p._sum.lineTotal ?? 0) -
              (discountByProduct.get(`${p.productId}\0${p.productName}\0${p.sku}`) ?? 0),
          ),
        }))
        .sort((a, b) => b.revenue - a.revenue),
    },
    figures: [
      figure(lang, 'revenue', fromCents(revenueCents), 'MAD'),
      figure(lang, 'orders', orders, 'count'),
      ...(changePct !== null
        ? [figure(lang, 'revenueChangePct', changePct, '%')]
        : []),
    ],
  };
}

async function marginSummary(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, from, now, periodDays, lang } = ctx;
  const orders = await prisma.salesOrder.findMany({
    where: { organizationId, status: 'CONFIRMED', createdAt: { gte: from, lte: now } },
    select: {
      id: true,
      discountTotal: true,
      items: {
        select: {
          id: true,
          productId: true,
          productName: true,
          sku: true,
          quantity: true,
          lineTotal: true,
          costPrice: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 2000,
  });
  let revenueCents = 0;
  let costCents = 0;
  const byProduct = new Map<
    string,
    { name: string; sku: string; quantity: number; revenueCents: number; costCents: number }
  >();
  for (const order of orders) {
    // Revenue net of the order discount, allocated per line so the
    // per-product margins below are net too.
    const shares = discountSharesCents(order.items, order.discountTotal);
    order.items.forEach((item, index) => {
      const rev = cents(item.lineTotal) - shares[index];
      const cost = cents(item.costPrice ?? 0) * item.quantity;
      revenueCents += rev;
      costCents += cost;
      const entry = byProduct.get(item.productId) ?? {
        name: item.productName,
        sku: item.sku,
        quantity: 0,
        revenueCents: 0,
        costCents: 0,
      };
      entry.quantity += item.quantity;
      entry.revenueCents += rev;
      entry.costCents += cost;
      byProduct.set(item.productId, entry);
    });
  }
  const productView = (p: { name: string; sku: string; quantity: number; revenueCents: number; costCents: number }) => ({
    name: p.name,
    sku: p.sku,
    quantitySold: p.quantity,
    revenue: fromCents(p.revenueCents),
    margin: fromCents(p.revenueCents - p.costCents),
    marginPct:
      p.revenueCents > 0
        ? roundMoney(((p.revenueCents - p.costCents) / p.revenueCents) * 100)
        : 0,
  });
  const products = [...byProduct.values()].map(productView);
  const marginCents = revenueCents - costCents;
  const marginPct =
    revenueCents > 0 ? roundMoney((marginCents / revenueCents) * 100) : 0;
  return {
    tool: 'margin_summary',
    available: true,
    data: {
      periodDays,
      orders: orders.length,
      truncated: orders.length >= 2000,
      revenue: fromCents(revenueCents),
      cost: fromCents(costCents),
      margin: fromCents(marginCents),
      marginPct,
      topMarginProducts: [...products].sort((a, b) => b.margin - a.margin).slice(0, 5),
      lowestMarginProducts: [...products]
        .filter((p) => p.revenue > 0)
        .sort((a, b) => a.marginPct - b.marginPct)
        .slice(0, 5),
    },
    figures: [
      figure(lang, 'margin', fromCents(marginCents), 'MAD'),
      figure(lang, 'marginPct', marginPct, '%'),
      figure(lang, 'revenue', fromCents(revenueCents), 'MAD'),
    ],
    note: 'Revenue is net of promo/customer discounts; cost uses the costPrice snapshot taken at sale time.',
  };
}

async function treasurySummary(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, from, now, periodDays, lang } = ctx;
  const inPeriod = (value: Date | string | null | undefined) => {
    if (!value) return false;
    const t = new Date(value).getTime();
    return t >= from.getTime() && t <= now.getTime();
  };
  const receiptDelegate = optionalDelegate<{
    findMany: (args: unknown) => Promise<{ total: unknown }[]>;
  }>(prisma, 'purchaseReceipt');
  const returnDelegate = optionalDelegate<ReturnDelegate>(prisma, 'customerReturn');
  const [invoices, orders, expenses, receipts, returns] = await Promise.all([
    prisma.invoice.findMany({
      where: { organizationId, status: { not: 'CANCELLED' }, issuedAt: { lte: now } },
      select: { status: true, issuedAt: true, paidAt: true, dueDate: true, subtotalHt: true, totalTtc: true },
      orderBy: { issuedAt: 'desc' },
      take: 5000,
    }),
    prisma.salesOrder.findMany({
      where: { organizationId, status: 'CONFIRMED', createdAt: { gte: from, lte: now } },
      select: {
        discountTotal: true,
        items: { select: { quantity: true, costPrice: true, lineTotal: true } },
      },
      take: 2000,
    }),
    prisma.expense.findMany({
      where: { organizationId, date: { gte: from, lte: now } },
      select: { category: true, amount: true },
      take: 2000,
    }),
    receiptDelegate
      ? receiptDelegate
          .findMany({
            where: { organizationId, createdAt: { gte: from, lte: now } },
            select: { total: true },
          })
          .catch(() => [])
      : Promise.resolve([]),
    returnDelegate
      ? returnDelegate
          .aggregate({
            where: {
              organizationId,
              status: 'CONFIRMED',
              confirmedAt: { gte: from, lte: now },
            },
            _count: { _all: true },
            _sum: { subtotalHt: true, totalTva: true, totalTtc: true },
          })
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  // Same definitions as ExpensesService.treasurySummary.
  let invoicedCents = 0;
  let paidCents = 0;
  let receivablesCents = 0;
  let overdueCents = 0;
  let overdueCount = 0;
  for (const invoice of invoices) {
    if (invoice.status === 'ISSUED') {
      receivablesCents += cents(invoice.totalTtc);
      if (new Date(invoice.dueDate).getTime() < now.getTime()) {
        overdueCents += cents(invoice.totalTtc);
        overdueCount += 1;
      }
    }
    if (inPeriod(invoice.issuedAt)) invoicedCents += cents(invoice.subtotalHt);
    if (invoice.paidAt && inPeriod(invoice.paidAt)) paidCents += cents(invoice.totalTtc);
  }
  let salesCents = 0;
  let cogsCents = 0;
  for (const order of orders) {
    // Sales revenue net of the order discount (lineTotal is
    // pre-discount), same definition as ExpensesService treasury.
    let orderGrossCents = 0;
    for (const item of order.items) {
      orderGrossCents += cents(item.lineTotal);
      cogsCents += cents(item.costPrice ?? 0) * item.quantity;
    }
    salesCents +=
      orderGrossCents - cappedDiscountCents(orderGrossCents, order.discountTotal);
  }
  const byCategory = new Map<string, number>();
  let expensesCents = 0;
  for (const expense of expenses) {
    expensesCents += cents(expense.amount);
    byCategory.set(
      expense.category,
      (byCategory.get(expense.category) ?? 0) + cents(expense.amount),
    );
  }
  const receiptsCents = receipts.reduce((sum, r) => sum + cents(r.total), 0);
  const grossMarginCents = salesCents - cogsCents;
  const cashCents = paidCents - expensesCents - receiptsCents;
  return {
    tool: 'treasury_summary',
    available: true,
    data: {
      periodDays,
      invoicedRevenueHt: fromCents(invoicedCents),
      paidRevenueTtc: fromCents(paidCents),
      unpaidReceivables: fromCents(receivablesCents),
      overdueReceivables: fromCents(overdueCents),
      overdueInvoiceCount: overdueCount,
      salesRevenue: fromCents(salesCents),
      cogs: fromCents(cogsCents),
      grossMargin: fromCents(grossMarginCents),
      expensesTotal: fromCents(expensesCents),
      expensesByCategory: [...byCategory.entries()]
        .map(([category, amount]) => ({ category, amount: fromCents(amount) }))
        .sort((a, b) => b.amount - a.amount),
      netProfit: fromCents(grossMarginCents - expensesCents),
      purchaseReceiptsValue: fromCents(receiptsCents),
      cashPositionEstimate: fromCents(cashCents),
      returnsCreditTtc: returns ? moneyNumber(returns._sum.totalTtc ?? 0) : null,
      returnsCount: returns ? returns._count._all : null,
    },
    figures: [
      figure(lang, 'cashPositionEstimate', fromCents(cashCents), 'MAD'),
      figure(lang, 'paidRevenue', fromCents(paidCents), 'MAD'),
      figure(lang, 'expensesTotal', fromCents(expensesCents), 'MAD'),
      figure(lang, 'unpaidReceivables', fromCents(receivablesCents), 'MAD'),
      figure(lang, 'netProfit', fromCents(grossMarginCents - expensesCents), 'MAD'),
    ],
    note:
      'cashPositionEstimate is a period cash-flow estimate (paid invoices - expenses - purchase receipts), not a bank balance. ' +
      'returnsCreditTtc is reported separately and is not deducted from the cash estimate.',
  };
}

async function customerDebts(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const invoices = await prisma.invoice.findMany({
    where: { organizationId, status: 'ISSUED' },
    select: {
      id: true,
      number: true,
      totalTtc: true,
      dueDate: true,
      issuedAt: true,
      order: { select: { customerId: true, customerName: true } },
    },
    orderBy: { dueDate: 'asc' },
    take: 1000,
  });
  const credits = await returnCreditsByInvoice(ctx, invoices.map((i) => i.id));
  const byCustomer = new Map<
    string,
    {
      customerId: string;
      customerName: string;
      netDebtCents: number;
      grossDebtCents: number;
      returnCreditsCents: number;
      invoiceCount: number;
      overdueCount: number;
      overdueCents: number;
      oldestDueDate: string;
    }
  >();
  let totalNetCents = 0;
  let totalOverdueCents = 0;
  for (const invoice of invoices) {
    const gross = cents(invoice.totalTtc);
    const credit = Math.min(credits.get(invoice.id) ?? 0, gross);
    const net = gross - credit;
    if (net <= 0) continue;
    const overdue = new Date(invoice.dueDate).getTime() < now.getTime();
    totalNetCents += net;
    if (overdue) totalOverdueCents += net;
    const key = invoice.order.customerId;
    const entry = byCustomer.get(key) ?? {
      customerId: key,
      customerName: invoice.order.customerName,
      netDebtCents: 0,
      grossDebtCents: 0,
      returnCreditsCents: 0,
      invoiceCount: 0,
      overdueCount: 0,
      overdueCents: 0,
      oldestDueDate: new Date(invoice.dueDate).toISOString(),
    };
    entry.netDebtCents += net;
    entry.grossDebtCents += gross;
    entry.returnCreditsCents += credit;
    entry.invoiceCount += 1;
    if (overdue) {
      entry.overdueCount += 1;
      entry.overdueCents += net;
    }
    if (new Date(invoice.dueDate).toISOString() < entry.oldestDueDate) {
      entry.oldestDueDate = new Date(invoice.dueDate).toISOString();
    }
    byCustomer.set(key, entry);
  }
  const customers = [...byCustomer.values()]
    .sort((a, b) => b.netDebtCents - a.netDebtCents)
    .slice(0, 10)
    .map((c) => ({
      customerName: c.customerName,
      netDebt: fromCents(c.netDebtCents),
      grossDebt: fromCents(c.grossDebtCents),
      returnCredits: fromCents(c.returnCreditsCents),
      unpaidInvoices: c.invoiceCount,
      overdueInvoices: c.overdueCount,
      overdueAmount: fromCents(c.overdueCents),
      oldestDueDate: c.oldestDueDate,
    }));
  return {
    tool: 'customer_debts',
    available: true,
    data: {
      totalNetDebt: fromCents(totalNetCents),
      totalOverdueAmount: fromCents(totalOverdueCents),
      customersWithDebt: byCustomer.size,
      truncated: invoices.length >= 1000,
      customers,
    },
    figures: [
      figure(lang, 'totalNetDebt', fromCents(totalNetCents), 'MAD'),
      figure(lang, 'customersWithDebt', byCustomer.size, 'count'),
      figure(lang, 'overdueAmount', fromCents(totalOverdueCents), 'MAD'),
    ],
    note: 'Net debt = unpaid issued invoices minus confirmed return credits linked to those invoices.',
  };
}

async function topCustomers(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, from, now, periodDays, lang } = ctx;
  const where = {
    organizationId,
    status: 'CONFIRMED' as const,
    createdAt: { gte: from, lte: now },
  };
  const [grouped, total] = await Promise.all([
    prisma.salesOrder.groupBy({
      by: ['customerId', 'customerName'],
      where,
      _sum: { total: true },
      _count: { _all: true },
      orderBy: { _sum: { total: 'desc' } },
      take: 10,
    }),
    prisma.salesOrder.aggregate({ where, _sum: { total: true } }),
  ]);
  const totalCents = cents(total._sum.total ?? 0);
  const customers = grouped.map((g) => {
    const revenueCents = cents(g._sum.total ?? 0);
    return {
      customerName: g.customerName,
      orders: g._count._all,
      revenue: fromCents(revenueCents),
      sharePct:
        totalCents > 0 ? roundMoney((revenueCents / totalCents) * 100) : 0,
    };
  });
  return {
    tool: 'top_customers',
    available: true,
    data: { periodDays, totalRevenue: fromCents(totalCents), customers },
    figures: [
      figure(
        lang,
        'topCustomersRevenue',
        roundMoney(customers.reduce((s, c) => s + c.revenue, 0)),
        'MAD',
      ),
    ],
  };
}

async function overdueInvoices(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const invoices = await prisma.invoice.findMany({
    where: { organizationId, status: 'ISSUED', dueDate: { lt: now } },
    select: {
      id: true,
      number: true,
      totalTtc: true,
      dueDate: true,
      order: { select: { customerName: true } },
    },
    orderBy: { dueDate: 'asc' },
    take: 1000,
  });
  const credits = await returnCreditsByInvoice(ctx, invoices.map((i) => i.id));
  let netCents = 0;
  const list = invoices
    .map((invoice) => {
      const gross = cents(invoice.totalTtc);
      const net = Math.max(gross - (credits.get(invoice.id) ?? 0), 0);
      netCents += net;
      return {
        number: invoice.number,
        customerName: invoice.order.customerName,
        amountTtc: fromCents(gross),
        netAmount: fromCents(net),
        dueDate: new Date(invoice.dueDate).toISOString(),
        daysOverdue: Math.floor(
          (now.getTime() - new Date(invoice.dueDate).getTime()) / DAY_MS,
        ),
      };
    })
    .filter((i) => i.netAmount > 0);
  return {
    tool: 'overdue_invoices',
    available: true,
    data: {
      overdueCount: list.length,
      overdueNetAmount: fromCents(netCents),
      truncated: invoices.length >= 1000,
      invoices: list.slice(0, 10),
    },
    figures: [
      figure(lang, 'overdueCount', list.length, 'count'),
      figure(lang, 'overdueAmount', fromCents(netCents), 'MAD'),
    ],
    note: 'Net amount deducts confirmed return credits linked to each invoice.',
  };
}

async function lowStockReorder(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const velocityFrom = new Date(now.getTime() - 30 * DAY_MS);
  const [products, velocity] = await Promise.all([
    prisma.product.findMany({
      where: { organizationId, archivedAt: null },
      select: {
        id: true,
        name: true,
        sku: true,
        stock: true,
        reorderLevel: true,
        costPrice: true,
      },
      orderBy: { stock: 'asc' },
      take: 500,
    }),
    prisma.salesOrderItem.groupBy({
      by: ['productId'],
      where: {
        order: {
          organizationId,
          status: 'CONFIRMED',
          createdAt: { gte: velocityFrom, lte: now },
        },
      },
      _sum: { quantity: true },
    }),
  ]);
  const sold30 = new Map(velocity.map((v) => [v.productId, v._sum.quantity ?? 0]));
  const low = products
    .filter((p) => p.stock <= p.reorderLevel)
    .map((p) => {
      const sold = sold30.get(p.id) ?? 0;
      const dailyVelocity = sold / 30;
      // Target cover: max(2x reorder level, 21 days of recent velocity).
      const target = Math.max(p.reorderLevel * 2, Math.ceil(dailyVelocity * 21));
      const suggestedQty = Math.max(target - p.stock, 0);
      return {
        name: p.name,
        sku: p.sku,
        stock: p.stock,
        reorderLevel: p.reorderLevel,
        soldLast30d: sold,
        daysOfCover:
          dailyVelocity > 0 ? roundMoney(p.stock / dailyVelocity) : null,
        suggestedQty,
        estimatedCost: roundMoney(suggestedQty * moneyNumber(p.costPrice)),
      };
    })
    .sort((a, b) => {
      if (a.daysOfCover === null && b.daysOfCover === null) return a.stock - b.stock;
      if (a.daysOfCover === null) return 1;
      if (b.daysOfCover === null) return -1;
      return a.daysOfCover - b.daysOfCover;
    });
  const estimatedCost = roundMoney(
    low.reduce((sum, p) => sum + p.estimatedCost, 0),
  );
  return {
    tool: 'low_stock_reorder',
    available: true,
    data: {
      lowStockCount: low.length,
      suggestedUnitsTotal: low.reduce((s, p) => s + p.suggestedQty, 0),
      estimatedReorderCost: estimatedCost,
      products: low.slice(0, 10),
    },
    figures: [
      figure(lang, 'lowStockCount', low.length, 'count'),
      figure(lang, 'estimatedReorderCost', estimatedCost, 'MAD'),
    ],
    note:
      'suggestedQty is computed in code: target = max(2 x reorderLevel, 21 days of last-30d sales velocity), minus current stock. ' +
      'Present it as a suggestion, not a fact.',
  };
}

async function expiringLots(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const delegate = optionalDelegate<{
    findMany: (args: unknown) => Promise<
      {
        lotNumber: string;
        expiryDate: Date | string | null;
        quantity: number;
        product: { name: string; sku: string };
        warehouse: { name: string };
      }[]
    >;
    aggregate: (args: unknown) => Promise<{
      _count: { _all: number };
      _sum: { quantity: number | null };
    }>;
  }>(prisma, 'lot');
  if (!delegate) {
    return {
      tool: 'expiring_lots',
      available: false,
      figures: [],
      note: 'Lot tracking is not available in this deployment.',
    };
  }
  const horizon = new Date(now.getTime() + 30 * DAY_MS);
  const [lots, expired, soon] = await Promise.all([
    delegate.findMany({
      where: {
        organizationId,
        quantity: { gt: 0 },
        expiryDate: { not: null, lte: horizon },
      },
      select: {
        lotNumber: true,
        expiryDate: true,
        quantity: true,
        product: { select: { name: true, sku: true } },
        warehouse: { select: { name: true } },
      },
      orderBy: { expiryDate: 'asc' },
      take: 10,
    }),
    delegate.aggregate({
      where: { organizationId, quantity: { gt: 0 }, expiryDate: { lt: now } },
      _count: { _all: true },
      _sum: { quantity: true },
    }),
    delegate.aggregate({
      where: {
        organizationId,
        quantity: { gt: 0 },
        expiryDate: { gte: now, lte: horizon },
      },
      _count: { _all: true },
      _sum: { quantity: true },
    }),
  ]);
  return {
    tool: 'expiring_lots',
    available: true,
    data: {
      expiredLots: expired._count._all,
      expiredUnits: expired._sum.quantity ?? 0,
      expiringWithin30dLots: soon._count._all,
      expiringWithin30dUnits: soon._sum.quantity ?? 0,
      lots: lots.map((lot) => ({
        productName: lot.product.name,
        sku: lot.product.sku,
        lotNumber: lot.lotNumber,
        warehouse: lot.warehouse.name,
        quantity: lot.quantity,
        expiryDate: lot.expiryDate
          ? new Date(lot.expiryDate).toISOString().slice(0, 10)
          : null,
        daysLeft: lot.expiryDate
          ? Math.floor((new Date(lot.expiryDate).getTime() - now.getTime()) / DAY_MS)
          : null,
      })),
    },
    figures: [
      figure(lang, 'expiredLots', expired._count._all, 'count'),
      figure(lang, 'expiringSoonUnits', soon._sum.quantity ?? 0, 'units'),
    ],
  };
}

async function returnsSummary(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, from, now, periodDays, lang } = ctx;
  const delegate = optionalDelegate<ReturnDelegate>(prisma, 'customerReturn');
  if (!delegate) {
    return {
      tool: 'returns_summary',
      available: false,
      figures: [],
      note: 'Customer returns are not available in this deployment yet.',
    };
  }
  const itemDelegate = optionalDelegate<{
    groupBy: (args: unknown) => Promise<Record<string, unknown>[]>;
  }>(prisma, 'customerReturnItem');
  const returnWhere = {
    organizationId,
    status: 'CONFIRMED',
    confirmedAt: { gte: from, lte: now },
  };
  const [aggregate, byCondition, topProducts, sales] = await Promise.all([
    delegate.aggregate({
      where: returnWhere,
      _count: { _all: true },
      _sum: { subtotalHt: true, totalTva: true, totalTtc: true },
    }),
    itemDelegate
      ? itemDelegate
          .groupBy({
            by: ['condition'],
            where: { customerReturn: returnWhere },
            _sum: { quantity: true, lineTtc: true },
          })
          .catch(() => [])
      : Promise.resolve([]),
    itemDelegate
      ? itemDelegate
          .groupBy({
            by: ['productId', 'productName', 'sku'],
            where: { customerReturn: returnWhere },
            _sum: { quantity: true, lineTtc: true },
            orderBy: { _sum: { quantity: 'desc' } },
            take: 5,
          })
          .catch(() => [])
      : Promise.resolve([]),
    prisma.salesOrder.aggregate({
      where: { organizationId, status: 'CONFIRMED', createdAt: { gte: from, lte: now } },
      _sum: { total: true },
    }),
  ]);
  const creditHtCents = cents(aggregate._sum.subtotalHt ?? 0);
  const salesCents = cents(sales._sum.total ?? 0);
  const returnRatePct =
    salesCents > 0 ? roundMoney((creditHtCents / salesCents) * 100) : null;
  const groupSum = (row: Record<string, unknown>) =>
    (row._sum ?? {}) as { quantity?: number | null; lineTtc?: unknown };
  return {
    tool: 'returns_summary',
    available: true,
    data: {
      periodDays,
      returnsCount: aggregate._count._all,
      creditHt: fromCents(creditHtCents),
      creditTva: moneyNumber(aggregate._sum.totalTva ?? 0),
      creditTtc: moneyNumber(aggregate._sum.totalTtc ?? 0),
      salesRevenue: fromCents(salesCents),
      returnRatePct,
      byCondition: (byCondition as Record<string, unknown>[]).map((row) => ({
        condition: row.condition,
        quantity: groupSum(row).quantity ?? 0,
        creditTtc: moneyNumber(groupSum(row).lineTtc ?? 0),
      })),
      topReturnedProducts: (topProducts as Record<string, unknown>[]).map((row) => ({
        name: row.productName,
        sku: row.sku,
        quantityReturned: groupSum(row).quantity ?? 0,
        creditTtc: moneyNumber(groupSum(row).lineTtc ?? 0),
      })),
    },
    figures: [
      figure(lang, 'returnsCount', aggregate._count._all, 'count'),
      figure(lang, 'returnsCreditTtc', moneyNumber(aggregate._sum.totalTtc ?? 0), 'MAD'),
      ...(returnRatePct !== null
        ? [figure(lang, 'returnRatePct', returnRatePct, '%')]
        : []),
    ],
    note: 'returnRatePct = return credits HT / confirmed sales revenue of the same period.',
  };
}

async function dormantProducts(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const since = new Date(now.getTime() - 90 * DAY_MS);
  const [products, sold] = await Promise.all([
    prisma.product.findMany({
      where: { organizationId, archivedAt: null, stock: { gt: 0 } },
      select: {
        id: true,
        name: true,
        sku: true,
        stock: true,
        costPrice: true,
        unitPrice: true,
      },
      take: 1000,
    }),
    prisma.salesOrderItem.groupBy({
      by: ['productId'],
      where: {
        order: {
          organizationId,
          status: 'CONFIRMED',
          createdAt: { gte: since, lte: now },
        },
      },
      _sum: { quantity: true },
    }),
  ]);
  const soldIds = new Set(sold.map((s) => s.productId));
  const dormant = products
    .filter((p) => !soldIds.has(p.id))
    .map((p) => ({
      name: p.name,
      sku: p.sku,
      stock: p.stock,
      valueAtCost: roundMoney(p.stock * moneyNumber(p.costPrice)),
      valueAtPrice: roundMoney(p.stock * moneyNumber(p.unitPrice)),
    }))
    .sort((a, b) => b.valueAtCost - a.valueAtCost);
  const totalValueAtCost = roundMoney(
    dormant.reduce((sum, p) => sum + p.valueAtCost, 0),
  );
  return {
    tool: 'dormant_products',
    available: true,
    data: {
      dormantCount: dormant.length,
      noSaleSinceDays: 90,
      totalValueAtCost,
      products: dormant.slice(0, 10),
    },
    figures: [
      figure(lang, 'dormantCount', dormant.length, 'count'),
      figure(lang, 'dormantValueAtCost', totalValueAtCost, 'MAD'),
    ],
    note: 'Dormant = in stock with no confirmed sale in the last 90 days.',
  };
}

async function salesForecast(ctx: ToolContext): Promise<AiToolResult> {
  const { prisma, organizationId, now, lang } = ctx;
  const from30 = new Date(now.getTime() - 30 * DAY_MS);
  const from60 = new Date(now.getTime() - 60 * DAY_MS);
  const aggregate = (gte: Date, lt?: Date) =>
    prisma.salesOrder.aggregate({
      where: {
        organizationId,
        status: 'CONFIRMED',
        createdAt: lt ? { gte, lt } : { gte, lte: now },
      },
      _count: { _all: true },
      _sum: { total: true },
    });
  const [current, previous, velocity] = await Promise.all([
    aggregate(from30),
    aggregate(from60, from30),
    prisma.salesOrderItem.groupBy({
      by: ['productId', 'productName', 'sku'],
      where: {
        order: { organizationId, status: 'CONFIRMED', createdAt: { gte: from30, lte: now } },
      },
      _sum: { quantity: true },
      orderBy: { _sum: { quantity: 'desc' } },
      take: 5,
    }),
  ]);
  const revenue30Cents = cents(current._sum.total ?? 0);
  const revenuePrevCents = cents(previous._sum.total ?? 0);
  const trendPct =
    revenuePrevCents > 0
      ? roundMoney(((revenue30Cents - revenuePrevCents) / revenuePrevCents) * 100)
      : null;
  // Trend-adjusted projection, clamped so a one-off spike cannot
  // produce an absurd forecast; labelled an estimate everywhere.
  const factor =
    trendPct === null ? 1 : Math.min(1.5, Math.max(0.5, 1 + trendPct / 100));
  const projectedCents = Math.round(revenue30Cents * factor);
  const stocks = velocity.length
    ? await prisma.product.findMany({
        where: { organizationId, id: { in: velocity.map((v) => v.productId) } },
        select: { id: true, stock: true },
      })
    : [];
  const stockById = new Map(stocks.map((p) => [p.id, p.stock]));
  return {
    tool: 'sales_forecast',
    available: true,
    data: {
      method:
        'Last-30-days revenue adjusted by the trend vs the previous 30 days, adjustment clamped to [-50%, +50%]. Estimate only.',
      revenueLast30d: fromCents(revenue30Cents),
      ordersLast30d: current._count._all,
      revenuePrevious30d: fromCents(revenuePrevCents),
      ordersPrevious30d: previous._count._all,
      trendPct,
      dailyAvgRevenue: fromCents(Math.round(revenue30Cents / 30)),
      projectedNext30dRevenue: fromCents(projectedCents),
      projectedNext30dOrders: Math.round(current._count._all * factor),
      topVelocityProducts: velocity.map((v) => {
        const sold = v._sum.quantity ?? 0;
        const stock = stockById.get(v.productId) ?? null;
        return {
          name: v.productName,
          sku: v.sku,
          soldLast30d: sold,
          stock,
          daysOfCover:
            stock !== null && sold > 0
              ? roundMoney(stock / (sold / 30))
              : null,
        };
      }),
    },
    figures: [
      figure(lang, 'projectedNext30Revenue', fromCents(projectedCents), 'MAD'),
      ...(trendPct !== null ? [figure(lang, 'trendPct', trendPct, '%')] : []),
      figure(lang, 'revenue', fromCents(revenue30Cents), 'MAD'),
    ],
    note: 'Forecast is a deterministic estimate from recent sales, not a guarantee; say so.',
  };
}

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
