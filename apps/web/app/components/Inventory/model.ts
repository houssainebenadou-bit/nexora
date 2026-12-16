/** Inventory: local types, constants and helpers (split from Inventory.tsx). */

export const TAX_RATES = [0, 7, 10, 14, 20];

/** Whole days from today (local) until an ISO expiry date; null if unknown. */
export function daysUntilExpiry(expiryDate: string | null): number | null {
  if (!expiryDate) return null;
  const expiry = new Date(`${expiryDate.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(expiry.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((expiry.getTime() - today.getTime()) / 86_400_000);
}

export interface ProductForm {
  name: string;
  sku: string;
  unitPrice: string;
  costPrice: string;
  taxRate: string;
  initialStock: string;
  reorderLevel: string;
  categoryId: string;
  warehouseId: string;
  trackLots: boolean;
}

export const EMPTY_FORM: ProductForm = {
  name: "",
  sku: "",
  unitPrice: "",
  costPrice: "",
  taxRate: "20",
  initialStock: "0",
  reorderLevel: "0",
  categoryId: "",
  warehouseId: "",
  trackLots: false,
};
