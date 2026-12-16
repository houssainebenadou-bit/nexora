/** Deterministic FR/EN/Darija language detection, period parsing
 * and intent routing to tools. (split from ai-tools.ts) */
import { AiLanguage, AiToolName, DetectedLanguage } from './types';

/* ------------------------------------------------------------------ */
/* Language detection                                                  */
/* ------------------------------------------------------------------ */

export const LATIN_DARIJA_MARKERS = [
  'chhal', 'ch7al', 'wach', 'bghit', 'bghina', 'khassna', 'khassni',
  'ghadi', 'dyal', 'flouss', 'lflouss', 'lyoum', 'chhar', 'sala',
  'salat', 'ma3a', 'kifach', '3lach', 'chkoun', 'finahowa', 'daba',
  'bzaf', 'shwiya', 'kayn', 'kayna', 'makaynch', 'tba3', 'bi3na',
  'khallas', 'khallasch', 'dyoun', 'masarif', 'ribh', 'khsara',
  'sel3a', 'zboun', 'zaboun', 'clients dyalna',
];
export const EN_MARKERS = [
  'what', 'how', 'who', 'which', 'show', 'give', 'list', 'overdue',
  'unpaid', 'revenue', 'sales', 'margin', 'treasury', 'cash', 'debt',
  'debts', 'owe', 'owes', 'reorder', 'restock', 'forecast', 'returns',
  'expiring', 'dormant', 'customers', 'expenses', 'profit', 'low stock', 'top', 'this month', 'last month',
];
export const FR_MARKERS = [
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

export function markerScore(normalized: string, markers: string[]): number {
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

export const INTENT_PATTERNS: { tool: AiToolName; patterns: RegExp[] }[] = [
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
