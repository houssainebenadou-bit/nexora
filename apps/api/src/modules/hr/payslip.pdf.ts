import { loadPdfDocument } from '../common/pdfkit-loader';
import { sanitizePdfText } from '../invoices/invoices.pdf';

/**
 * Payslip (bulletin de paie) PDF rendering, following invoices.pdf.ts:
 * pdfkit with built-in Helvetica, every stored string sanitised before
 * it reaches the page. Amounts arrive as 2-decimal strings (money
 * serialisation used across the API); the breakdown snapshot supplies
 * the CNSS base, professional-expenses and taxable lines.
 */

export interface PayslipPdfData {
  periodYear: number;
  periodMonth: number;
  status: string;
  employeeName: string;
  position: string;
  baseSalary: string;
  workedDays: number;
  absentDays: number;
  gross: string;
  cnss: string;
  amo: string;
  ir: string;
  net: string;
  /** Frozen calculation snapshot (see payroll.ts PayrollBreakdown). */
  breakdown: Record<string, unknown> | null;
  organization: {
    name?: unknown;
    legalName?: unknown;
    address?: unknown;
    phone?: unknown;
    ice?: unknown;
    taxId?: unknown;
    rc?: unknown;
  };
}

const MONTHS = {
  fr: [
    'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
    'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
  ],
  en: [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ],
} as const;

const LABELS = {
  fr: {
    title: 'BULLETIN DE PAIE',
    period: 'Période',
    employee: 'Salarié',
    position: 'Poste',
    baseSalary: 'Salaire de base mensuel',
    workedDays: 'Jours travaillés (base 26)',
    absentDays: 'Jours d’absence non rémunérés',
    gross: 'Salaire brut',
    cnss: 'CNSS (part salariale 4,48 %)',
    amo: 'AMO (part salariale 2,26 %)',
    professionalExpenses: 'Frais professionnels (base IR uniquement)',
    taxable: 'Salaire net imposable',
    ir: 'Impôt sur le revenu (IR)',
    net: 'Net à payer',
    draft: 'BROUILLON — non finalisé',
    currency: 'MAD',
  },
  en: {
    title: 'PAYSLIP',
    period: 'Period',
    employee: 'Employee',
    position: 'Position',
    baseSalary: 'Monthly base salary',
    workedDays: 'Worked days (26-day basis)',
    absentDays: 'Unpaid absent days',
    gross: 'Gross salary',
    cnss: 'CNSS (employee share 4.48%)',
    amo: 'AMO (employee share 2.26%)',
    professionalExpenses: 'Professional expenses (IR base only)',
    taxable: 'Taxable net salary',
    ir: 'Income tax (IR)',
    net: 'Net pay',
    draft: 'DRAFT — not finalized',
    currency: 'MAD',
  },
} as const;

/** Cents integer from the breakdown snapshot → "1234.56", or null. */
function centsString(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? (value / 100).toFixed(2)
    : null;
}

export async function generatePayslipPdf(
  payslip: PayslipPdfData,
  locale: 'fr' | 'en' = 'fr',
): Promise<Buffer> {
  const labels = LABELS[locale] ?? LABELS.fr;
  const PDFDocument = await loadPdfDocument();
  const org = payslip.organization ?? {};
  const breakdown = payslip.breakdown ?? {};
  const monthName =
    MONTHS[locale][Math.min(12, Math.max(1, payslip.periodMonth)) - 1] ??
    String(payslip.periodMonth);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 48;
    const right = 547; // A4 width 595 - margin 48

    // Header: organization legal identity (same block as invoices).
    doc.font('Helvetica-Bold').fontSize(16);
    doc.text(sanitizePdfText(org.legalName ?? org.name, 120) || 'NEXORA', left, 48);
    doc.font('Helvetica').fontSize(10);
    const orgLines = [
      org.legalName && org.name && org.legalName !== org.name
        ? sanitizePdfText(org.name, 120)
        : '',
      sanitizePdfText(org.address, 200),
      sanitizePdfText(org.phone, 40),
    ].filter(Boolean);
    let y = 72;
    for (const line of orgLines) {
      doc.text(line, left, y);
      y += 14;
    }

    doc.font('Helvetica-Bold').fontSize(20);
    doc.text(labels.title, left, 48, { width: right - left, align: 'right' });
    doc.font('Helvetica').fontSize(11);
    doc.text(
      `${labels.period}: ${monthName} ${payslip.periodYear}`,
      left,
      76,
      { width: right - left, align: 'right' },
    );
    if (payslip.status !== 'FINALIZED') {
      doc.font('Helvetica-Bold').fontSize(10);
      doc.text(labels.draft, left, 94, { width: right - left, align: 'right' });
    }

    y = Math.max(y, 120) + 16;
    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 18;

    // Employee block.
    doc.font('Helvetica-Bold').fontSize(11);
    doc.text(labels.employee, left, y);
    y += 16;
    doc.font('Helvetica').fontSize(11);
    doc.text(sanitizePdfText(payslip.employeeName, 120), left, y);
    y += 15;
    doc.fontSize(10);
    doc.text(
      `${labels.position}: ${sanitizePdfText(payslip.position, 120)}`,
      left,
      y,
    );
    y += 26;

    // Amount lines: label left, amount right.
    const money = (value: string) =>
      `${sanitizePdfText(value, 24)} ${labels.currency}`;
    const lines: Array<[string, string, boolean]> = [
      [labels.baseSalary, money(payslip.baseSalary), false],
      [labels.workedDays, sanitizePdfText(payslip.workedDays, 8), false],
      [labels.absentDays, sanitizePdfText(payslip.absentDays, 8), false],
      [labels.gross, money(payslip.gross), true],
      [labels.cnss, `-${money(payslip.cnss)}`, false],
      [labels.amo, `-${money(payslip.amo)}`, false],
    ];
    const frais = centsString(breakdown.professionalExpensesCents);
    if (frais !== null) {
      lines.push([labels.professionalExpenses, money(frais), false]);
    }
    const taxable = centsString(breakdown.taxableCents);
    if (taxable !== null) {
      lines.push([labels.taxable, money(taxable), false]);
    }
    lines.push([labels.ir, `-${money(payslip.ir)}`, false]);

    for (const [label, amount, bold] of lines) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10);
      doc.text(label, left, y, { width: 360 });
      doc.text(amount, 420, y, { width: right - 420, align: 'right' });
      y += 18;
    }

    y += 6;
    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 14;
    doc.font('Helvetica-Bold').fontSize(13);
    doc.text(`${labels.net}:`, left, y, { width: 360 });
    doc.text(money(payslip.net), 420, y, {
      width: right - 420,
      align: 'right',
    });

    // Footer: Moroccan legal identifiers.
    const footerParts = [
      org.ice ? `ICE: ${sanitizePdfText(org.ice, 20)}` : '',
      org.taxId ? `IF: ${sanitizePdfText(org.taxId, 20)}` : '',
      org.rc ? `RC: ${sanitizePdfText(org.rc, 20)}` : '',
    ].filter(Boolean);
    if (footerParts.length > 0) {
      doc.font('Helvetica').fontSize(9);
      doc.text(footerParts.join('   ·   '), left, 790, {
        width: right - left,
        align: 'center',
      });
    }

    doc.end();
  });
}
