/**
 * Cross-module input limits — keep API Zod, domain asserts, and web forms aligned.
 * Prefer importing these over hardcoding min/max in UI or contracts.
 */

/** Customer order / cart plate quantity (single line). */
export const ORDER_QTY_MIN = 1;
export const ORDER_QTY_MAX = 50;
export const REPEAT_PLAN_QTY_MAX = 10;

/** Cook plate price (rupees entered in desk; converted to paise). */
export const PLATE_PRICE_RUPEES_MIN = 1;
export const PLATE_PRICE_RUPEES_MAX = 1_000_000;

/** Cook plate price in paise (API). */
export const PLATE_PRICE_PAISE_MIN = 100;
export const PLATE_PRICE_PAISE_MAX = 100_000_000;

/** Menu stock: -1 unlimited. */
export const MENU_STOCK_UNLIMITED = -1;
export const MENU_STOCK_MAX = 100_000;
/** Plates in one saved menu template (a full week of breakfast/lunch/dinner fits). */
export const MENU_TEMPLATE_MAX_ITEMS = 40;

export const ITEM_NAME_MAX = 100;
export const PORTION_NOTE_MAX = 120;

export const ADDRESS_LINE_MIN = 5;
export const ADDRESS_LINE_MAX = 300;
export const FULL_NAME_MIN = 2;
export const FULL_NAME_MAX = 80;
export const PIN_CODE_LENGTH = 6;
export const OTP_LENGTH = 6;
export const FSSAI_DIGIT_COUNT = 14;

export const KITCHEN_NAME_MIN = 3;
export const KITCHEN_NAME_MAX = 100;

/** Indian mobile: 10 digits starting 6–9 (after stripping +91 / spaces). */
export function indianMobileDigits(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

export function isValidIndianMobile(raw: string): boolean {
  return /^\+?[0-9\s-]+$/.test(raw.trim()) && /^[6-9]\d{9}$/.test(indianMobileDigits(raw));
}

export function isValidPinCode(raw: string): boolean {
  return new RegExp(`^\\d{${PIN_CODE_LENGTH}}$`).test(raw.trim());
}

export function isValidFssaiNumber(raw: string): boolean {
  const digits = raw.replace(/\s+/g, "").trim();
  return new RegExp(`^\\d{${FSSAI_DIGIT_COUNT}}$`).test(digits);
}

export function isValidOtp(raw: string): boolean {
  return new RegExp(`^\\d{${OTP_LENGTH}}$`).test(raw.trim());
}

export function clampOrderQty(qty: number): number {
  const n = Math.floor(Number(qty) || ORDER_QTY_MIN);
  return Math.min(ORDER_QTY_MAX, Math.max(ORDER_QTY_MIN, n));
}

export function assertOrderQty(qty: number): void {
  if (!Number.isInteger(qty) || qty < ORDER_QTY_MIN || qty > ORDER_QTY_MAX) {
    throw new Error(`Quantity must be ${ORDER_QTY_MIN}–${ORDER_QTY_MAX}`);
  }
}

export function assertPlatePriceRupees(rupees: number): void {
  if (!Number.isFinite(rupees) || rupees < PLATE_PRICE_RUPEES_MIN || rupees > PLATE_PRICE_RUPEES_MAX) {
    throw new Error(
      `Price must be ₹${PLATE_PRICE_RUPEES_MIN}–₹${PLATE_PRICE_RUPEES_MAX.toLocaleString("en-IN")}`,
    );
  }
}
