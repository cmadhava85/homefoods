import { DomainError } from "./errors.js";
/** Customer checkout fulfillment modes (order.fulfillment_mode). */
export type FulfillmentMode = "DELIVERY" | "PICKUP" | "CUSTOMER_ARRANGE";

export type CookFulfillmentOffers = {
  /** Cook / family / local auto delivers (SELF Maps). */
  cookDelivery: boolean;
  /** Kitchen pickup (also needs platform pickup_enabled + landmark). */
  pickup: boolean;
  /** Customer arranges their own auto / porter; ₹0 platform delivery. */
  customerArrange: boolean;
};

export function normalizeFulfillmentMode(
  mode: string | null | undefined,
): FulfillmentMode {
  if (mode === "PICKUP") return "PICKUP";
  if (mode === "CUSTOMER_ARRANGE") return "CUSTOMER_ARRANGE";
  return "DELIVERY";
}

export function isZeroDeliveryFulfillment(mode: string | null | undefined): boolean {
  const m = normalizeFulfillmentMode(mode);
  return m === "PICKUP" || m === "CUSTOMER_ARRANGE";
}

/** Delivery and customer-arrange need a saved address; pickup uses landmark after pay. */
export function needsCheckoutAddress(mode: string | null | undefined): boolean {
  const m = normalizeFulfillmentMode(mode);
  return m === "DELIVERY" || m === "CUSTOMER_ARRANGE";
}

export function cookFulfillmentOffersFromRow(cook: {
  offerCookDelivery?: boolean | null;
  pickupEnabled?: boolean | null;
  offerCustomerArrange?: boolean | null;
}): CookFulfillmentOffers {
  return {
    cookDelivery: cook.offerCookDelivery !== false,
    pickup: Boolean(cook.pickupEnabled),
    customerArrange: Boolean(cook.offerCustomerArrange),
  };
}

/** At least one customer-facing path must stay on. */
export function assertFulfillmentOffersValid(offers: CookFulfillmentOffers): void {
  if (!offers.cookDelivery && !offers.pickup && !offers.customerArrange) {
    throw new Error("Turn on at least one: cook delivery, pickup, or customer arranges");
  }
}

export function assertFulfillmentAllowed(
  mode: FulfillmentMode,
  offers: CookFulfillmentOffers,
  opts?: { pickupPlatformAvailable?: boolean },
): void {
  if (mode === "DELIVERY") {
    if (!offers.cookDelivery) {
      throw new Error("This kitchen is not offering cook delivery right now");
    }
    return;
  }
  if (mode === "PICKUP") {
    if (!offers.pickup || opts?.pickupPlatformAvailable === false) {
      throw new Error("This kitchen is not offering pickup right now");
    }
    return;
  }
  if (!offers.customerArrange) {
    throw new Error("This kitchen is not offering customer-arranged delivery right now");
  }
}

/** A one-day pause date, or the cook row (one-day pause + leave range). */
export type IntakeClosure =
  | string
  | null
  | undefined
  | { intakePausedDate?: string | null; leaveFrom?: string | null; leaveTo?: string | null };

/** Cook leave: inclusive YYYY-MM-DD range. */
export function isOnLeave(
  cook: { leaveFrom?: string | null; leaveTo?: string | null } | null | undefined,
  serviceDate: string,
): boolean {
  return Boolean(cook?.leaveFrom && cook.leaveTo && cook.leaveFrom <= serviceDate && serviceDate <= cook.leaveTo);
}

/** Closed for intake on this service date: one-day pause, or within the cook's leave range. */
export function isIntakePausedForDate(closure: IntakeClosure, serviceDate: string): boolean {
  if (closure == null || typeof closure === "string") return Boolean(closure && closure === serviceDate);
  return closure.intakePausedDate === serviceDate || isOnLeave(closure, serviceDate);
}

export function assertIntakeOpen(closure: IntakeClosure, serviceDate: string): void {
  if (closure && typeof closure === "object" && isOnLeave(closure, serviceDate)) {
    throw DomainError.badRequest(`Kitchen is on leave until ${closure.leaveTo} — pick a later date or another kitchen`);
  }
  if (isIntakePausedForDate(closure, serviceDate)) {
    throw DomainError.badRequest("Kitchen paused intake for today — try another kitchen or tomorrow");
  }
}

/** Max days ahead a cook can schedule leave. */
export const LEAVE_MAX_DAYS_AHEAD = 90;
