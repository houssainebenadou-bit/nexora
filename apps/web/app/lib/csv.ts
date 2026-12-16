import type { ImportRowInput } from "./api";

/* ------------------------------------------------------------------ export */

function escapeCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",;\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(
  headers: string[],
  rows: (string | number | null | undefined)[][],
): string {
  const lines = [headers, ...rows].map((row) => row.map(escapeCell).join(","));
  return lines.join("\r\n");
}

/** Download a CSV file with a UTF-8 BOM so Excel renders accents correctly. */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Download any Blob (invoice PDF, JSON backup…) with a filename. */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function datedFilename(prefix: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${prefix}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.csv`;
}

/* ------------------------------------------------------------------ import */

/**
 * Robust CSV parser: quoted fields, escaped double quotes (""), commas or
 * semicolons inside quotes, CRLF/LF line endings, optional BOM.
 * The delimiter (comma vs semicolon, common in French Excel exports) is
 * detected from the first line, outside of quotes.
 */
export function parseCsv(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(input);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === delimiter) {
      endField();
    } else if (ch === "\r") {
      if (input[i + 1] === "\n") i++;
      endRow();
    } else if (ch === "\n") {
      endRow();
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) endRow();
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

function detectDelimiter(text: string): string {
  const firstLineEnd = text.search(/\r?\n/);
  const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
  let commas = 0;
  let semicolons = 0;
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === ",") commas++;
    else if (!inQuotes && ch === ";") semicolons++;
  }
  return semicolons > commas ? ";" : ",";
}

function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents: catégorie -> categorie
    .replace(/[^a-z0-9]/g, "");
}

const HEADER_ALIASES: Record<keyof ImportRowInput, string[]> = {
  name: ["name", "nom", "produit", "product", "designation", "libelle"],
  sku: ["sku", "reference", "ref", "code", "codeproduit"],
  unitPrice: ["unitprice", "price", "prix", "prixunitaire", "pu", "tarif"],
  initialStock: ["initialstock", "stock", "stockinitial", "quantity", "quantite", "qte"],
  reorderLevel: [
    "reorderlevel",
    "reorder",
    "seuil",
    "seuildereassort",
    "seuilderassort",
    "stockminimum",
    "stockmin",
    "minstock",
  ],
  categoryName: ["categoryname", "category", "categorie", "famille"],
  costPrice: ["costprice", "cost", "cout", "prixachat", "prixdachat", "purchaseprice"],
  taxRate: ["taxrate", "tax", "tva", "tauxtva", "vat", "vatrate"],
  trackLots: ["tracklots", "suivilots", "suiviparlot", "lots", "gestionlots"],
  lotNumber: ["lotnumber", "lot", "numerolot", "nlot", "batch", "batchnumber"],
  expiryDate: [
    "expirydate",
    "expiry",
    "expiration",
    "dateexpiration",
    "datedeperemption",
    "peremption",
    "dlc",
  ],
};

export type ImportErrorCode =
  | "nameRequired"
  | "skuRequired"
  | "priceInvalid"
  | "stockInvalid"
  | "reorderInvalid"
  | "costInvalid"
  | "taxInvalid"
  | "expiryInvalid"
  | "trackLotsInvalid";

export interface ParsedImportRow {
  /** 1-based row number in the file, counting the header as row 1. */
  fileRow: number;
  input: ImportRowInput;
  errors: ImportErrorCode[];
}

export interface ParsedImport {
  rows: ParsedImportRow[];
  missingHeaders: boolean;
  empty: boolean;
}

/** Parse a decimal that may use a comma (French format) or spaces. */
function parseDecimal(raw: string): number {
  const cleaned = raw.trim().replace(/[\s\u00A0]/g, "").replace(",", ".");
  if (cleaned === "") return NaN;
  return Number(cleaned);
}

export function parseProductImport(text: string): ParsedImport {
  const table = parseCsv(text);
  if (table.length === 0) return { rows: [], missingHeaders: false, empty: true };

  const headers = table[0].map(normalizeHeader);
  const columnFor = (field: keyof ImportRowInput): number =>
    headers.findIndex((h) => HEADER_ALIASES[field].includes(h));

  const col = {
    name: columnFor("name"),
    sku: columnFor("sku"),
    unitPrice: columnFor("unitPrice"),
    initialStock: columnFor("initialStock"),
    reorderLevel: columnFor("reorderLevel"),
    categoryName: columnFor("categoryName"),
    costPrice: columnFor("costPrice"),
    taxRate: columnFor("taxRate"),
    trackLots: columnFor("trackLots"),
    lotNumber: columnFor("lotNumber"),
    expiryDate: columnFor("expiryDate"),
  };
  if (col.name === -1 || col.sku === -1 || col.unitPrice === -1) {
    return { rows: [], missingHeaders: true, empty: false };
  }
  if (table.length === 1) return { rows: [], missingHeaders: false, empty: true };

  const cell = (row: string[], idx: number): string =>
    idx === -1 ? "" : (row[idx] ?? "").trim();

  const rows: ParsedImportRow[] = table.slice(1).map((raw, i) => {
    const errors: ImportErrorCode[] = [];
    const name = cell(raw, col.name);
    const sku = cell(raw, col.sku);
    const unitPrice = parseDecimal(cell(raw, col.unitPrice));
    const initialStockRaw = cell(raw, col.initialStock);
    const reorderRaw = cell(raw, col.reorderLevel);
    const initialStock = initialStockRaw === "" ? undefined : parseDecimal(initialStockRaw);
    const reorderLevel = reorderRaw === "" ? undefined : parseDecimal(reorderRaw);
    const categoryName = cell(raw, col.categoryName) || undefined;
    const costRaw = cell(raw, col.costPrice);
    const taxRaw = cell(raw, col.taxRate).replace("%", "");
    const costPrice = costRaw === "" ? undefined : parseDecimal(costRaw);
    const taxRate = taxRaw === "" ? undefined : parseDecimal(taxRaw);
    const trackLotsRaw = cell(raw, col.trackLots).toLowerCase();
    const trackLots =
      trackLotsRaw === ""
        ? undefined
        : ["true", "1", "oui", "yes"].includes(trackLotsRaw)
          ? true
          : ["false", "0", "non", "no"].includes(trackLotsRaw)
            ? false
            : null; // unrecognized value -> row error below
    const lotNumber = cell(raw, col.lotNumber) || undefined;
    const expiryDate = cell(raw, col.expiryDate) || undefined;

    if (!name) errors.push("nameRequired");
    if (!sku) errors.push("skuRequired");
    if (!Number.isFinite(unitPrice) || unitPrice < 0) errors.push("priceInvalid");
    if (
      initialStock !== undefined &&
      (!Number.isFinite(initialStock) || initialStock < 0 || !Number.isInteger(initialStock))
    ) {
      errors.push("stockInvalid");
    }
    if (
      reorderLevel !== undefined &&
      (!Number.isFinite(reorderLevel) || reorderLevel < 0 || !Number.isInteger(reorderLevel))
    ) {
      errors.push("reorderInvalid");
    }
    if (costPrice !== undefined && (!Number.isFinite(costPrice) || costPrice < 0)) {
      errors.push("costInvalid");
    }
    if (
      taxRate !== undefined &&
      (!Number.isFinite(taxRate) || ![0, 7, 10, 14, 20].includes(taxRate))
    ) {
      errors.push("taxInvalid");
    }
    if (trackLots === null) errors.push("trackLotsInvalid");
    if (expiryDate !== undefined && !isValidIsoDate(expiryDate)) {
      errors.push("expiryInvalid");
    }

    return {
      fileRow: i + 2,
      input: {
        name,
        sku,
        unitPrice: Number.isFinite(unitPrice) ? unitPrice : 0,
        initialStock,
        reorderLevel,
        categoryName,
        costPrice,
        taxRate,
        trackLots: trackLots ?? undefined,
        lotNumber,
        expiryDate,
      },
      errors,
    };
  });

  return { rows, missingHeaders: false, empty: false };
}

/** Strict YYYY-MM-DD calendar-date check (rejects e.g. 2026-02-30). */
function isValidIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return (
    d.getUTCFullYear() === Number(m[1]) &&
    d.getUTCMonth() === Number(m[2]) - 1 &&
    d.getUTCDate() === Number(m[3])
  );
}

export const IMPORT_TEMPLATE =
  "name,sku,unitPrice,costPrice,taxRate,initialStock,reorderLevel,categoryName,trackLots,lotNumber,expiryDate\r\n" +
  '"Exemple, produit",EX-001,149.90,90.00,20,25,5,Catégorie exemple,true,LOT-2026-001,2027-06-30\r\n';
