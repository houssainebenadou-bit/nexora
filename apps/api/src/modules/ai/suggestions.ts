/** Localised suggested follow-up questions per tool. (split from ai-tools.ts) */
import { LangKey, langKey } from './shared';
import { AiToolName, DetectedLanguage } from './types';

/* ------------------------------------------------------------------ */
/* Suggested follow-up questions                                       */
/* ------------------------------------------------------------------ */

export const SUGGESTIONS: Record<AiToolName | 'default', Record<LangKey, string>> = {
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
