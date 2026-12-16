import { loadPdfDocument } from '../common/pdfkit-loader';
import { sanitizePdfText } from '../invoices/invoices.pdf';

/**
 * Delivery note (bon de livraison) PDF, FR/EN. Quantities only —
 * a delivery note never carries prices. Snapshot strings are
 * sanitised before they reach the page (see invoices.pdf).
 */

export interface DeliveryNotePdfData {
  number: string;
  status: string;
  deliveryDate: Date | string | null;
  deliveredAt: Date | string | null;
  recipientName: string;
  deliveryAddress: string | null;
  warehouseName: string | null;
  receivedBy: string | null;
  customerSnapshot: Record<string, unknown>;
  orgSnapshot: Record<string, unknown>;
  items: Record<string, unknown>[];
}

const LABELS = {
  fr: {
    title: 'BON DE LIVRAISON',
    deliveryDate: 'Date de livraison',
    recipient: 'Destinataire',
    warehouse: 'Dépôt',
    product: 'Produit',
    qty: 'Qté',
    totalUnits: 'Total unités',
    preparedBy: 'Préparé par',
    receivedBy: 'Reçu par',
    signature: 'Signature',
  },
  en: {
    title: 'DELIVERY NOTE',
    deliveryDate: 'Delivery date',
    recipient: 'Recipient',
    warehouse: 'Warehouse',
    product: 'Product',
    qty: 'Qty',
    totalUnits: 'Total units',
    preparedBy: 'Prepared by',
    receivedBy: 'Received by',
    signature: 'Signature',
  },
} as const;

function formatDate(value: Date | string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? sanitizePdfText(value, 32)
    : date.toISOString().slice(0, 10);
}

export async function generateDeliveryNotePdf(
  note: DeliveryNotePdfData,
  locale: 'fr' | 'en' = 'fr',
): Promise<Buffer> {
  const labels = LABELS[locale] ?? LABELS.fr;
  const PDFDocument = await loadPdfDocument();
  const org = note.orgSnapshot ?? {};
  const customer = note.customerSnapshot ?? {};

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 48;
    const right = 547;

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

    doc.font('Helvetica-Bold').fontSize(18);
    doc.text(labels.title, left, 48, { width: right - left, align: 'right' });
    doc.font('Helvetica').fontSize(11);
    doc.text(sanitizePdfText(note.number, 40), left, 74, {
      width: right - left,
      align: 'right',
    });
    doc.fontSize(10);
    doc.text(
      `${labels.deliveryDate}: ${formatDate(note.deliveryDate ?? note.deliveredAt)}`,
      left,
      92,
      { width: right - left, align: 'right' },
    );
    if (note.warehouseName) {
      doc.text(
        `${labels.warehouse}: ${sanitizePdfText(note.warehouseName, 80)}`,
        left,
        106,
        { width: right - left, align: 'right' },
      );
    }

    y = Math.max(y, 126) + 16;
    doc.moveTo(left, y).lineTo(right, y).stroke();
    y += 16;

    doc.font('Helvetica-Bold').fontSize(11);
    doc.text(labels.recipient, left, y);
    y += 16;
    doc.font('Helvetica').fontSize(10);
    const recipientLines = [
      sanitizePdfText(note.recipientName, 120),
      note.recipientName !== customer.name
        ? sanitizePdfText(customer.name, 120)
        : '',
      sanitizePdfText(note.deliveryAddress ?? customer.address, 200),
      sanitizePdfText(customer.phone, 40),
    ].filter(Boolean);
    for (const line of recipientLines) {
      doc.text(line, left, y);
      y += 14;
    }
    y += 12;

    const columns = [
      { label: labels.product, x: left, width: 280, align: 'left' as const },
      { label: 'SKU', x: 340, width: 110, align: 'left' as const },
      { label: labels.qty, x: 470, width: 77, align: 'right' as const },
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

    let totalUnits = 0;
    for (const item of note.items ?? []) {
      if (y > 700) {
        doc.addPage();
        y = 48;
        headerRow();
      }
      const quantity = Number(item.quantity) || 0;
      totalUnits += quantity;
      const cells = [
        sanitizePdfText(item.productName, 80),
        sanitizePdfText(item.sku, 32),
        sanitizePdfText(quantity, 12),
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
    doc.font('Helvetica-Bold').fontSize(11);
    doc.text(`${labels.totalUnits}:`, 356, y, { width: 110, align: 'right' });
    doc.text(String(totalUnits), 470, y, { width: 77, align: 'right' });
    y += 36;

    // Signature blocks.
    doc.font('Helvetica').fontSize(10);
    doc.text(labels.preparedBy, left, y);
    doc.text(
      note.receivedBy
        ? `${labels.receivedBy}: ${sanitizePdfText(note.receivedBy, 80)}`
        : labels.receivedBy,
      320,
      y,
    );
    y += 44;
    doc.moveTo(left, y).lineTo(240, y).stroke();
    doc.moveTo(320, y).lineTo(right, y).stroke();
    y += 6;
    doc.fontSize(8);
    doc.text(labels.signature, left, y);
    doc.text(labels.signature, 320, y);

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
