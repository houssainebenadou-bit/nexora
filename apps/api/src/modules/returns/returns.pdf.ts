import { loadPdfDocument } from '../common/pdfkit-loader';
import { sanitizePdfText } from '../invoices/invoices.pdf';

/**
 * Credit note (avoir) PDF for a customer return, FR/EN. Amounts are
 * the positive credit magnitudes stored on the return; the original
 * invoice number is referenced when the credit applies to one.
 * Snapshot strings are sanitised before they reach the page
 * (see invoices.pdf).
 */

export interface CustomerReturnPdfData {
  number: string;
  status: string;
  confirmedAt: Date | string;
  reason: string | null;
  invoiceNumber: string | null;
  subtotalHt: string;
  totalTva: string;
  totalTtc: string;
  customerSnapshot: Record<string, unknown>;
  orgSnapshot: Record<string, unknown>;
  items: Record<string, unknown>[];
}

const LABELS = {
  fr: {
    title: 'AVOIR',
    date: "Date d'émission",
    creditFor: 'Avoir sur facture',
    customer: 'Client',
    reason: 'Motif',
    cancelled: 'ANNULÉ',
    product: 'Produit',
    condition: 'État',
    resellable: 'Revendable',
    damaged: 'Endommagé',
    qty: 'Qté',
    unitHt: 'P.U. HT',
    tva: 'TVA',
    totalHt: 'Total HT',
    totalTva: 'Total TVA',
    totalTtc: 'Total TTC à créditer',
    currency: 'MAD',
  },
  en: {
    title: 'CREDIT NOTE',
    date: 'Issued',
    creditFor: 'Credit against invoice',
    customer: 'Customer',
    reason: 'Reason',
    cancelled: 'CANCELLED',
    product: 'Product',
    condition: 'Condition',
    resellable: 'Resellable',
    damaged: 'Damaged',
    qty: 'Qty',
    unitHt: 'Unit HT',
    tva: 'VAT',
    totalHt: 'Subtotal HT',
    totalTva: 'Total VAT',
    totalTtc: 'Total TTC credited',
    currency: 'MAD',
  },
} as const;

function formatDate(value: Date | string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? sanitizePdfText(value, 32)
    : date.toISOString().slice(0, 10);
}

export async function generateCustomerReturnPdf(
  ret: CustomerReturnPdfData,
  locale: 'fr' | 'en' = 'fr',
): Promise<Buffer> {
  const labels = LABELS[locale] ?? LABELS.fr;
  const PDFDocument = await loadPdfDocument();
  const org = ret.orgSnapshot ?? {};
  const customer = ret.customerSnapshot ?? {};

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 48;
    const right = 547; // A4 width 595 - margin 48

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
    doc.text(sanitizePdfText(ret.number, 40), left, 76, {
      width: right - left,
      align: 'right',
    });
    doc.fontSize(10);
    doc.text(`${labels.date}: ${formatDate(ret.confirmedAt)}`, left, 94, {
      width: right - left,
      align: 'right',
    });
    let headerY = 108;
    if (ret.invoiceNumber) {
      doc.text(
        `${labels.creditFor}: ${sanitizePdfText(ret.invoiceNumber, 40)}`,
        left,
        headerY,
        { width: right - left, align: 'right' },
      );
      headerY += 14;
    }
    if (ret.status === 'CANCELLED') {
      doc.font('Helvetica-Bold').fontSize(11);
      doc.text(labels.cancelled, left, headerY, {
        width: right - left,
        align: 'right',
      });
      doc.font('Helvetica').fontSize(10);
      headerY += 14;
    }

    y = Math.max(y, headerY) + 16;
    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 16;

    doc.font('Helvetica-Bold').fontSize(11);
    doc.text(labels.customer, left, y);
    y += 16;
    doc.font('Helvetica').fontSize(10);
    const customerLines = [
      sanitizePdfText(customer.name, 120),
      sanitizePdfText(customer.address, 200),
      sanitizePdfText(customer.email, 120),
      sanitizePdfText(customer.phone, 40),
    ].filter(Boolean);
    for (const line of customerLines) {
      doc.text(line, left, y);
      y += 14;
    }
    if (ret.reason) {
      y += 6;
      doc.text(
        `${labels.reason}: ${sanitizePdfText(ret.reason, 300)}`,
        left,
        y,
        { width: right - left },
      );
      y += 28;
    }
    y += 12;

    const columns = [
      { label: labels.product, x: left, width: 160, align: 'left' as const },
      { label: 'SKU', x: 212, width: 62, align: 'left' as const },
      { label: labels.condition, x: 278, width: 74, align: 'left' as const },
      { label: labels.qty, x: 356, width: 32, align: 'right' as const },
      { label: labels.unitHt, x: 392, width: 56, align: 'right' as const },
      { label: labels.tva, x: 452, width: 36, align: 'right' as const },
      { label: labels.totalHt, x: 492, width: 55, align: 'right' as const },
    ];
    const headerRow = () => {
      doc.font('Helvetica-Bold').fontSize(9);
      for (const col of columns) {
        doc.text(col.label, col.x, y, { width: col.width, align: col.align });
      }
      y += 14;
      doc.moveTo(left, y).lineTo(right, y).stroke();
      y += 6;
      doc.font('Helvetica').fontSize(9);
    };
    headerRow();

    for (const item of ret.items ?? []) {
      if (y > 740) {
        doc.addPage();
        y = 48;
        headerRow();
      }
      const cells = [
        sanitizePdfText(item.productName, 80),
        sanitizePdfText(item.sku, 32),
        item.condition === 'DAMAGED' ? labels.damaged : labels.resellable,
        sanitizePdfText(item.quantity, 12),
        sanitizePdfText(item.unitPrice, 20),
        `${sanitizePdfText(item.taxRate, 6)}%`,
        sanitizePdfText(item.lineHt, 20),
      ];
      cells.forEach((cell, i) => {
        const col = columns[i];
        doc.text(cell, col.x, y, {
          width: col.width,
          align: col.align,
          ellipsis: true,
          lineBreak: false,
        });
      });
      y += 16;
    }

    y += 6;
    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 12;

    const totals: [string, string, boolean][] = [
      [labels.totalHt, ret.subtotalHt, false],
      [labels.totalTva, ret.totalTva, false],
      [labels.totalTtc, ret.totalTtc, true],
    ];
    for (const [label, amount, bold] of totals) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 12 : 10);
      doc.text(`${label}:`, 356, y, { width: 110, align: 'right' });
      doc.text(
        `${sanitizePdfText(amount, 24)} ${labels.currency}`,
        470,
        y,
        { width: 77, align: 'right' },
      );
      y += bold ? 20 : 16;
    }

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
