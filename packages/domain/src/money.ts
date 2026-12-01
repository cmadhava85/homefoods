/**
 * Default customer platform fee (₹7) — once per checkout / payment, not per day.
 * The live value is admin-editable (Admin → Pricing); this is the seed / fallback.
 */
export const PLATFORM_FEE_PAISE = 700;
/** Guard rail for the admin-editable platform fee (₹50). */
export const MAX_PLATFORM_FEE_PAISE = 5_000;

/** Default cook commission: 5% of food (basis points). Admin-editable, per-cook override allowed. */
export const DEFAULT_COOK_COMMISSION_BPS = 500;
/** Guard rail for global and per-cook commission: 10% of food. */
export const MAX_COOK_COMMISSION_BPS = 1_000;

/**
 * Week cart stores one DB row per day under one payment.
 * Put the fee on the first day-line only so checkout total is correct.
 */
export function platformFeePaiseForCheckoutLine(
  lineIndex: number,
  feePaise: number = PLATFORM_FEE_PAISE,
): number {
  return lineIndex === 0 ? feePaise : 0;
}

/** Cook override wins over the platform default; both are clamped to the guard rail. */
export function effectiveCommissionBps(platformBps: number, cookOverrideBps?: number | null): number {
  const bps = cookOverrideBps ?? platformBps;
  return Math.min(MAX_COOK_COMMISSION_BPS, Math.max(0, Math.trunc(bps)));
}

/** Platform share of a line's food net. Rounded down so the cook never loses a fraction of a paisa. */
export function commissionPaise(foodNetPaise: number, bps: number): number {
  if (foodNetPaise <= 0 || bps <= 0) return 0;
  return Math.floor((foodNetPaise * bps) / 10_000);
}

export function orderTotalPaise(input: {
  foodPaise: number;
  deliveryPaise: number;
  platformFeePaise: number;
  qty: number;
  /** Absolute food discount already including qty (week cart). */
  foodDiscountPaise?: number;
  convenienceFeePaise?: number;
}): number {
  const discount = Math.max(0, input.foodDiscountPaise ?? 0);
  const food = Math.max(0, input.foodPaise * input.qty - discount);
  return food + input.deliveryPaise + input.platformFeePaise + (input.convenienceFeePaise ?? 0);
}

export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100);
}

/** Snapshot amounts stored on an order line. */
export type OrderLineAmounts = {
  foodPaise: number;
  qty: number;
  /** Absolute week discount for the line (already includes qty). */
  foodDiscountPaise?: number | null;
  deliveryPaise: number;
  platformFeePaise: number;
  convenienceFeePaise?: number | null;
  /** Wallet credit used on this line (part of lineTotal, not charged by the gateway). */
  creditAppliedPaise?: number | null;
};

/** Food after week discount — what the cook is settled on and what FOOD_ONLY refunds. */
export function lineFoodNetPaise(o: Pick<OrderLineAmounts, "foodPaise" | "qty" | "foodDiscountPaise">): number {
  return Math.max(0, o.foodPaise * o.qty - (o.foodDiscountPaise ?? 0));
}

/** What the customer paid for a stored line (food net + delivery + platform fee + convenience fee). */
export function lineTotalPaise(o: OrderLineAmounts): number {
  return lineFoodNetPaise(o) + o.deliveryPaise + o.platformFeePaise + (o.convenienceFeePaise ?? 0);
}

/** The part of a line paid through the gateway (total minus wallet credit). */
export function lineGatewayPaise(o: OrderLineAmounts): number {
  return Math.max(0, lineTotalPaise(o) - (o.creditAppliedPaise ?? 0));
}

/** Who bears a refund: COOK (payout lost / clawed back) or PLATFORM (cook keeps earned payout). */
export type RefundLiability = "COOK" | "PLATFORM";
export type RefundMode = "FULL" | "FOOD_ONLY";

export type CookPayoutLine = Pick<
  OrderLineAmounts,
  "foodPaise" | "qty" | "foodDiscountPaise" | "deliveryPaise"
> & {
  commissionBps?: number | null;
  fulfillmentMode?: string | null;
  logisticsMode?: string | null;
};

/** The cook delivered it themselves → the customer's delivery fee is the cook's (no commission). */
export function cookDeliveryPayoutPaise(
  o: Pick<CookPayoutLine, "deliveryPaise" | "fulfillmentMode" | "logisticsMode">,
): number {
  const fulfillment = o.fulfillmentMode ?? "DELIVERY";
  if (fulfillment !== "DELIVERY" || o.logisticsMode === "PARTNER") return 0;
  return Math.max(0, o.deliveryPaise);
}

/** Cook earnings for a delivered line: food net − commission + self-delivery fee. */
export function cookLinePayout(o: CookPayoutLine) {
  const foodNetPaise = lineFoodNetPaise(o);
  const commission = commissionPaise(foodNetPaise, o.commissionBps ?? 0);
  const deliveryPayoutPaise = cookDeliveryPayoutPaise(o);
  return {
    foodNetPaise,
    commissionPaise: commission,
    deliveryPayoutPaise,
    grossPaise: foodNetPaise + deliveryPayoutPaise,
    netPaise: foodNetPaise - commission + deliveryPayoutPaise,
  };
}

/** The fault choice (COOK vs PLATFORM) applies only to refunds of DELIVERED lines. */
export function refundLiabilityChoosable(fromStatus: string): boolean {
  return fromStatus === "DELIVERED";
}

/**
 * What the cook still earns after a refund (net of commission).
 * - Not delivered → 0 (the fault choice only exists for delivered lines; PLATFORM is treated as COOK).
 * - DELIVERED, PLATFORM fault → food − commission + self-delivery fee (platform absorbs the refund).
 * - DELIVERED, COOK fault: FULL → 0; FOOD_ONLY → the self-delivery fee only.
 */
export function cookPayoutAfterRefund(
  o: CookPayoutLine,
  input: { fromStatus: string; mode: RefundMode; liability: RefundLiability },
): number {
  if (!refundLiabilityChoosable(input.fromStatus)) return 0;
  const p = cookLinePayout(o);
  if (input.liability === "PLATFORM") return p.foodNetPaise - p.commissionPaise + p.deliveryPayoutPaise;
  return input.mode === "FOOD_ONLY" ? p.deliveryPayoutPaise : 0;
}

/**
 * Amounts a line adds to an EOD settlement. DELIVERED → full payout; REFUNDED → only what the
 * refund left the cook (`cookPayoutPaise`), with commission only when the food was kept (PLATFORM).
 */
export function settlementLineAmounts(
  o: CookPayoutLine & {
    status: string;
    refundLiability?: string | null;
    cookPayoutPaise?: number | null;
  },
): { grossPaise: number; feesPaise: number; netPaise: number } {
  if (o.status === "DELIVERED") {
    const p = cookLinePayout(o);
    return { grossPaise: p.grossPaise, feesPaise: p.commissionPaise, netPaise: p.netPaise };
  }
  const kept = Math.max(0, o.cookPayoutPaise ?? 0);
  if (o.status !== "REFUNDED" || kept <= 0) return { grossPaise: 0, feesPaise: 0, netPaise: 0 };
  const fees = o.refundLiability === "PLATFORM" ? cookLinePayout(o).commissionPaise : 0;
  return { grossPaise: kept + fees, feesPaise: fees, netPaise: kept };
}

/**
 * Customer refund for a line. A customer-initiated cancel keeps the gateway convenience fee
 * (Razorpay does not return its fee); cook / platform-fault refunds return it.
 */
export function refundAmountPaise(
  o: OrderLineAmounts,
  input: { mode: RefundMode; customerInitiated?: boolean },
): number {
  if (input.mode === "FOOD_ONLY") return lineFoodNetPaise(o);
  const keepFee = input.customerInitiated ? (o.convenienceFeePaise ?? 0) : 0;
  return Math.max(0, lineTotalPaise(o) - keepFee);
}

export type PaymentMethod = "LINK" | "UPI_QR" | "CREDIT";

/**
 * Razorpay cost incl. 18% GST, in basis points: payment links 2% → 2.36%, UPI QR 0.99% → 1.17%.
 * (razorpay.com/pricing, May 2026.) Override with CONVENIENCE_FEE_BPS_LINK / _UPI_QR on the API.
 */
export const GATEWAY_FEE_BPS: Record<Exclude<PaymentMethod, "CREDIT">, number> = {
  LINK: 236,
  UPI_QR: 117,
};

/**
 * Fee that makes the merchant net exactly `gatewayBasePaise` after the gateway deducts `bps` from the
 * grossed-up charge: fee = ceil(base·bps / (10000 − bps)). 0 when nothing goes through the gateway.
 */
export function convenienceFeePaise(gatewayBasePaise: number, bps: number): number {
  if (gatewayBasePaise <= 0 || bps <= 0) return 0;
  return Math.ceil((gatewayBasePaise * bps) / (10_000 - bps));
}

/** Spend available credit across lines in order (earliest line first). */
export function allocateCredit(lineBasesPaise: number[], availablePaise: number): number[] {
  let left = Math.max(0, availablePaise);
  return lineBasesPaise.map((base) => {
    const use = Math.min(left, Math.max(0, base));
    left -= use;
    return use;
  });
}

/** Per-line credit + fee for a checkout. Fee is charged only on the gateway part of each line. */
export function priceCheckoutLines(
  lineBasesPaise: number[],
  opts: { creditAvailablePaise: number; feeBps: number },
): Array<{ creditAppliedPaise: number; convenienceFeePaise: number; gatewayPaise: number }> {
  const credit = allocateCredit(lineBasesPaise, opts.creditAvailablePaise);
  return lineBasesPaise.map((base, i) => {
    const gatewayBase = base - credit[i];
    const fee = convenienceFeePaise(gatewayBase, opts.feeBps);
    return { creditAppliedPaise: credit[i], convenienceFeePaise: fee, gatewayPaise: gatewayBase + fee };
  });
}

export function paiseToRupees(paise: number): number {
  return paise / 100;
}

export function buildIdempotencyKey(parts: {
  customerMobile: string;
  cookId: string;
  mealType: string;
  serviceDate: string;
  amountPaise: number;
  menuItemId?: number | string;
  spice?: string;
  late?: boolean;
  fulfillmentMode?: "DELIVERY" | "PICKUP" | "CUSTOMER_ARRANGE";
}): string {
  const fulfill =
    parts.fulfillmentMode === "PICKUP"
      ? "pickup"
      : parts.fulfillmentMode === "CUSTOMER_ARRANGE"
        ? "arrange"
        : "delivery";
  return [
    parts.late ? "late" : "std",
    parts.customerMobile,
    parts.cookId,
    parts.mealType,
    parts.serviceDate,
    String(parts.amountPaise),
    parts.menuItemId != null ? String(parts.menuItemId) : "",
    parts.spice ?? "",
    fulfill,
  ].join("|");
}
