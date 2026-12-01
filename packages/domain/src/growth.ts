import { addDaysISO, dayOfWeekForServiceDate } from "./cutoff.js";

/** Default credit for each side of a referral (₹50); API env REFERRAL_CREDIT_PAISE overrides. */
export const REFERRAL_CREDIT_PAISE = 5_000;
/** Loyalty: credit after every N delivered meals (API env LOYALTY_EVERY_DELIVERED overrides). */
export const LOYALTY_EVERY_DELIVERED = 10;
/** Loyalty credit per milestone (₹50); API env LOYALTY_CREDIT_PAISE overrides. */
export const LOYALTY_CREDIT_PAISE = 5_000;

/** True when the Nth delivered meal is a loyalty milestone (10th, 20th, …). */
export function isLoyaltyMilestone(deliveredCount: number, every = LOYALTY_EVERY_DELIVERED): boolean {
  return every > 0 && deliveredCount > 0 && deliveredCount % every === 0;
}

/** Unambiguous referral alphabet (no 0/O, 1/I/L). */
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function referralCodeFromBytes(bytes: Uint8Array, length = 8): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i % bytes.length] % CODE_ALPHABET.length];
  }
  return out;
}

export function normalizeReferralCode(raw: string): string | null {
  const code = raw.trim().toUpperCase().replace(/[\s-]/g, "");
  return /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6,16}$/.test(code) ? code : null;
}

/** Weekdays must be 0 (Sun) … 6 (Sat), unique, at least one. */
export function normalizePlanDays(days: number[]): number[] {
  const clean = [...new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(
    (a, b) => a - b,
  );
  if (!clean.length) throw new Error("Choose at least one day for your plan");
  return clean;
}

/**
 * Service dates for the next plan week: the 7 days starting tomorrow whose weekday is in the plan,
 * skipping dates before `pausedUntil`.
 */
export function nextPlanServiceDates(
  daysOfWeek: number[],
  todayISO: string,
  pausedUntil?: string | null,
): string[] {
  const out: string[] = [];
  for (let i = 1; i <= 7; i += 1) {
    const iso = addDaysISO(todayISO, i);
    if (pausedUntil && iso < pausedUntil) continue;
    if (daysOfWeek.includes(dayOfWeekForServiceDate(iso))) out.push(iso);
  }
  return out;
}
