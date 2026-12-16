/** Sales: local types, constants and helpers (split from Sales.tsx). */

export interface OrderLine {
  key: string;
  productId: string;
  quantity: string;
}

export function newLine(): OrderLine {
  return { key: crypto.randomUUID(), productId: "", quantity: "1" };
}

export interface PromoForm {
  code: string;
  type: "PERCENT" | "FIXED";
  value: string;
  minSubtotalHt: string;
  maxUses: string;
  validFrom: string;
  validUntil: string;
  customerId: string;
  active: boolean;
}

export const EMPTY_PROMO_FORM: PromoForm = {
  code: "",
  type: "PERCENT",
  value: "",
  minSubtotalHt: "",
  maxUses: "",
  validFrom: "",
  validUntil: "",
  customerId: "",
  active: true,
};
