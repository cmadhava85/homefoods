export type OnboardingStatus =
  | "DRAFT"
  | "DOCS_SUBMITTED"
  | "GATEWAY_KYC_PENDING"
  | "LIVE"
  | "REJECTED";

export type CookGateInput = {
  onboardingStatus: OnboardingStatus;
  fssaiNumber: string | null;
  isActive: boolean;
  /** Preferred while Razorpay Route is blocked (RBI). */
  payoutUpiId?: string | null;
  /** Bank / IFSC / payee note for manual NEFT. */
  payoutAccountNote?: string | null;
  /** Optional Route linked account (`acc_…`) when available. */
  payoutBeneficiaryRef?: string | null;
};

/** At least one payout path: UPI, bank note, or Route. */
export function hasCookPayoutDetails(cook: CookGateInput): boolean {
  return Boolean(
    cook.payoutUpiId?.trim() ||
      cook.payoutAccountNote?.trim() ||
      cook.payoutBeneficiaryRef?.trim(),
  );
}

/**
 * Soft VPA shape check (name@handle). Does **not** prove the UPI exists —
 * live verification needs a PSP penny-drop / RazorpayX, which we skip at enroll.
 */
export function isLikelyUpiVpa(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  if (!v || v.length > 80) return false;
  // NPCI-ish: local-part @ handle (letters); allow . _ - in local.
  return /^[a-z0-9][a-z0-9._-]{0,255}@[a-z][a-z0-9]{1,63}$/.test(v);
}

export function canAcceptPaidOrders(cook: CookGateInput): boolean {
  return (
    cook.onboardingStatus === "LIVE" &&
    Boolean(cook.fssaiNumber?.trim()) &&
    cook.isActive &&
    hasCookPayoutDetails(cook)
  );
}

export function assertCanAcceptPaidOrders(cook: CookGateInput): void {
  if (!canAcceptPaidOrders(cook)) {
    throw new Error(
      "This kitchen isn’t ready to take paid orders yet — it needs LIVE status, FSSAI, and payout details",
    );
  }
}

export type CookApplicationState = "MISSING_DOCS" | "IN_REVIEW" | "REJECTED" | "SUSPENDED" | "LIVE";
export type CookApplicationMissing = "FSSAI" | "PAYOUT";

/** Where an enrollment stands and what the cook still has to send (shown on WhatsApp / web). */
export function cookApplicationStatus(cook: {
  onboardingStatus: string;
  isActive: boolean;
  fssaiNumber?: string | null;
  payoutUpiId?: string | null;
  payoutAccountNote?: string | null;
  payoutBeneficiaryRef?: string | null;
}): { state: CookApplicationState; missing: CookApplicationMissing[] } {
  if (cook.onboardingStatus === "LIVE") return { state: cook.isActive ? "LIVE" : "SUSPENDED", missing: [] };
  if (cook.onboardingStatus === "REJECTED") return { state: "REJECTED", missing: [] };
  const missing: CookApplicationMissing[] = [];
  if (!cook.fssaiNumber?.trim()) missing.push("FSSAI");
  if (!cook.payoutUpiId?.trim() && !cook.payoutAccountNote?.trim() && !cook.payoutBeneficiaryRef?.trim()) {
    missing.push("PAYOUT");
  }
  return { state: missing.length ? "MISSING_DOCS" : "IN_REVIEW", missing };
}
