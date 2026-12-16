import { loadPdfDocument } from '../common/pdfkit-loader';

/**
 * Invoice PDF rendering (pdfkit, built-in Helvetica — no font files to
 * ship). All snapshot strings are sanitised (control characters
 * stripped, length capped) before they reach the page, so stored data
 * can never break the document structure.
 */

export interface InvoicePdfData {
  number: string;
  issuedAt: Date | string;
  dueDate: Date | string;
  status: string;
  /** HT after discount. Gross HT = subtotalHt + discountHt. */
  subtotalHt: string;
  discountHt?: string;
  discountLabel?: string | null;
  totalTva: string;
  totalTtc: string;
  customerSnapshot: Record<string, unknown>;
  orgSnapshot: Record<string, unknown>;
  lines: Record<string, unknown>[];
}

const LABELS = {
  fr: {
    invoice: 'FACTURE',
    issued: "Date d'émission",
    due: "Date d'échéance",
    billedTo: 'Facturé à',
    product: 'Produit',
    qty: 'Qté',
    unitHt: 'P.U. HT',
    tva: 'TVA',
    grossHt: 'Sous-total HT brut',
    discount: 'Remise',
    totalHt: 'Total HT',
    totalTva: 'Total TVA',
    totalTtc: 'Total TTC',
    currency: 'MAD',
  },
  en: {
    invoice: 'INVOICE',
    issued: 'Issued',
    due: 'Due date',
    billedTo: 'Billed to',
    product: 'Product',
    qty: 'Qty',
    unitHt: 'Unit HT',
    tva: 'VAT',
    grossHt: 'Gross subtotal HT',
    discount: 'Discount',
    totalHt: 'Subtotal HT',
    totalTva: 'Total VAT',
    totalTtc: 'Total TTC',
    currency: 'MAD',
  },
} as const;

export function sanitizePdfText(value: unknown, maxLength = 200): string {
  if (value === null || value === undefined) return '';
  return String(value)
    // Strip control characters (incl. newlines) so a stored string can
    // never inject extra lines into the document layout.
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function formatDate(value: Date | string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? sanitizePdfText(value, 32)
    : date.toISOString().slice(0, 10);
}

export async function generateInvoicePdf(
  invoice: InvoicePdfData,
  locale: 'fr' | 'en' = 'fr',
): Promise<Buffer> {
  const labels = LABELS[locale] ?? LABELS.fr;
  const PDFDocument = await loadPdfDocument();
  const org = invoice.orgSnapshot ?? {};
  const customer = invoice.customerSnapshot ?? {};

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 48;
    const right = 547; // A4 width 595 - margin 48

    // Header: organization legal identity.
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

    // Title + numbers, right-aligned block.
    doc.font('Helvetica-Bold').fontSize(20);
    doc.text(labels.invoice, left, 48, { width: right - left, align: 'right' });
    doc.font('Helvetica').fontSize(11);
    doc.text(sanitizePdfText(invoice.number, 40), left, 76, {
      width: right - left,
      align: 'right',
    });
    doc.fontSize(10);
    doc.text(
      `${labels.issued}: ${formatDate(invoice.issuedAt)}`,
      left,
      94,
      { width: right - left, align: 'right' },
    );
    doc.text(`${labels.due}: ${formatDate(invoice.dueDate)}`, left, 108, {
      width: right - left,
      align: 'right',
    });

    y = Math.max(y, 132) + 16;
    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 16;

    // Customer block.
    doc.font('Helvetica-Bold').fontSize(11);
    doc.text(labels.billedTo, left, y);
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
    y += 12;

    // Lines table.
    const columns = [
      { label: labels.product, x: left, width: 190, align: 'left' as const },
      { label: 'SKU', x: 242, width: 70, align: 'left' as const },
      { label: labels.qty, x: 316, width: 36, align: 'right' as const },
      { label: labels.unitHt, x: 356, width: 62, align: 'right' as const },
      { label: labels.tva, x: 422, width: 44, align: 'right' as const },
      { label: labels.totalHt, x: 470, width: 77, align: 'right' as const },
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

    for (const line of invoice.lines ?? []) {
      if (y > 740) {
        doc.addPage();
        y = 48;
        headerRow();
      }
      const cells = [
        sanitizePdfText(line.productName, 80),
        sanitizePdfText(line.sku, 32),
        sanitizePdfText(line.quantity, 12),
        sanitizePdfText(line.unitPrice, 20),
        `${sanitizePdfText(line.taxRate, 6)}%`,
        sanitizePdfText(line.lineHt, 20),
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

    // Totals, right-aligned. Line HT amounts in the table are already
    // discounted; when a discount applies, show gross HT and the
    // discount (with its snapshot label) above the discounted total.
    const discountCents = Math.round(
      (Number(invoice.discountHt ?? 0) || 0) * 100,
    );
    const totals: [string, string, boolean][] = [];
    if (discountCents > 0) {
      const grossCents =
        Math.round((Number(invoice.subtotalHt) || 0) * 100) + discountCents;
      totals.push([labels.grossHt, (grossCents / 100).toFixed(2), false]);
      const discountLabel = sanitizePdfText(invoice.discountLabel, 60);
      totals.push([
        discountLabel
          ? `${labels.discount} (${discountLabel})`
          : labels.discount,
        `-${(discountCents / 100).toFixed(2)}`,
        false,
      ]);
    }
    totals.push(
      [labels.totalHt, invoice.subtotalHt, false],
      [labels.totalTva, invoice.totalTva, false],
      [labels.totalTtc, invoice.totalTtc, true],
    );
    for (const [label, amount, bold] of totals) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 12 : 10);
      doc.text(`${label}:`, 246, y, {
        width: 220,
        align: 'right',
        ellipsis: true,
        lineBreak: false,
      });
      doc.text(
        `${sanitizePdfText(amount, 24)} ${labels.currency}`,
        470,
        y,
        { width: 77, align: 'right' },
      );
      y += bold ? 20 : 16;
    }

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
