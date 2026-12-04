/**
 * Support ticket ownership — who should act first.
 * Admin still sees every ticket; WhatsApp / cook desk follow this owner.
 */

export type TicketOwner = "COOK" | "PLATFORM";

export type TicketRoutingCategory =
  | "MISSING_DELIVERY"
  | "QUALITY"
  | "WRONG_ITEM"
  | "PAYMENT"
  | "FOODBORNE"
  | "COOK_OPS"
  | "DELAY"
  | "DOOR_NO_ANSWER"
  | "OTHER"
  | string;

/**
 * Map category (+ logistics) → primary owner.
 * - Kitchen food issues → cook
 * - Money / ops / partner logistics / cook-raised → platform
 * - FOODBORNE → platform lead (severe); notifications also ping the cook
 */
export function ticketOwnerFor(input: {
  category: TicketRoutingCategory;
  logisticsMode?: string | null;
  /** COOK source = cook reporting to platform */
  source?: string | null;
}): TicketOwner {
  if ((input.source ?? "").toUpperCase() === "COOK") return "PLATFORM";

  const cat = String(input.category ?? "OTHER").toUpperCase();
  switch (cat) {
    case "QUALITY":
    case "WRONG_ITEM":
      return "COOK";
    case "MISSING_DELIVERY":
    case "DELAY":
      return input.logisticsMode === "PARTNER" ? "PLATFORM" : "COOK";
    case "FOODBORNE":
    case "PAYMENT":
    case "COOK_OPS":
    case "DOOR_NO_ANSWER":
    case "OTHER":
    default:
      return "PLATFORM";
  }
}

/** Severe hygiene — always CC platform even if kitchen is involved. */
export function ticketNotifyPlatform(owner: TicketOwner, category: TicketRoutingCategory): boolean {
  if (owner === "PLATFORM") return true;
  return String(category).toUpperCase() === "FOODBORNE";
}

/** Kitchen heads-up / action queue. */
export function ticketNotifyCook(owner: TicketOwner, category: TicketRoutingCategory): boolean {
  if (owner === "COOK") return true;
  return String(category).toUpperCase() === "FOODBORNE";
}
