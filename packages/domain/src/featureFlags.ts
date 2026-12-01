/** Known platform flags (Admin → Features). Defaults = customer + cook essentials only. */
export const FEATURE_FLAG_DEFS = [
  {
    key: "ordering_enabled",
    label: "Customer ordering",
    description: "Master switch — blocks new orders / week cart / late requests when off.",
    defaultEnabled: true,
  },
  {
    key: "late_orders_enabled",
    label: "Late orders",
    description: "Allow post–cut-off late requests (cook accept → pay).",
    defaultEnabled: true,
  },
  {
    key: "child_pays_enabled",
    label: "Child Pays / Family",
    description:
      "Family invite + bill a linked payer on week cart. Admin enables when family demand warrants.",
    defaultEnabled: false,
  },
  {
    key: "week_discount_enabled",
    label: "Week cart discounts",
    description:
      "Apply cook % off food when cart meets min days. MVP-2 — Admin enables when week carts are common.",
    defaultEnabled: false,
  },
  {
    key: "reviews_enabled",
    label: "Reviews",
    description:
      "Customers can rate after delivery; public stars on kitchens. MVP-2 — Admin enables when trust signals are needed.",
    defaultEnabled: false,
  },
  {
    key: "whatsapp_outbound_enabled",
    label: "WhatsApp outbound",
    description: "Worker sends WA (pay links, status, invites). Inbound webhook still works.",
    defaultEnabled: true,
  },
  {
    key: "kitchen_follow_enabled",
    label: "Kitchen follow alerts",
    description: "Customers can follow kitchens for menu WhatsApp alerts.",
    defaultEnabled: true,
  },
  {
    key: "eod_settlement_enabled",
    label: "EOD settlement job",
    description: "Scheduler / Run EOD creates cook settlement batches.",
    defaultEnabled: true,
  },
  {
    key: "pickup_enabled",
    label: "Kitchen pickup",
    description:
      "Customers can choose pickup (₹0 delivery) in a restricted window. Landmark after pay only. Admin enables when demand warrants.",
    defaultEnabled: false,
  },
  {
    key: "partner_delivery_enabled",
    label: "Partner delivery",
    description:
      "Rider assign on dispatch for cooks set to PARTNER (mock or real logistics). Launch = cook self-delivery — keep OFF until a pin is ready and Admin turns this on.",
    defaultEnabled: false,
  },
  {
    key: "lean_wa_status_enabled",
    label: "Lean WA status (opt-in)",
    description:
      "Customers who opt in get sparse Confirmed / Cooking / Ready WhatsApp pings. Admin enables when customers ask for more status.",
    defaultEnabled: false,
  },
  {
    key: "delivery_distance_limits_enabled",
    label: "Delivery distance limits",
    description:
      "Free cook delivery within 3 km, flat cook fee 3–5 km, block cook delivery beyond 5 km. Needs kitchen + address lat/lng. Admin enables when coords are reliable.",
    defaultEnabled: false,
  },
  {
    key: "self_delivery_fee_enabled",
    label: "Self delivery fee",
    description:
      "Charge cook flat_self_delivery_fee on DELIVERY checkouts (e.g. ₹25). Off = ₹0 delivery. Independent of platform fee. Admin enables after free-delivery launch.",
    defaultEnabled: false,
  },
  {
    key: "ads_enabled",
    label: "Ads & kitchen boosts",
    description:
      "Sponsored kitchen cards + external pin promotions. Admin enables when pin volume is healthy — does not take a % of food.",
    defaultEnabled: false,
  },
  {
    key: "wallet_credit_enabled",
    label: "Wallet credit",
    description:
      "Customers can take refunds as HomeSamayal credit (instant, no gateway fee) and credit is applied at checkout.",
    defaultEnabled: true,
  },
  {
    key: "convenience_fee_enabled",
    label: "Convenience fee",
    description:
      "Pass the payment gateway cost (2.36% link / 1.17% UPI QR) to customers, shown before pay. Admin enables after the policy text is reviewed.",
    defaultEnabled: false,
  },
  {
    key: "upi_qr_pickup_enabled",
    label: "UPI QR for pickup",
    description: "Pickup orders can pay by single-use Razorpay UPI QR (0.99%) instead of a payment link (2%).",
    defaultEnabled: true,
  },
  {
    key: "catering_enabled",
    label: "Party / bulk catering (MVP-3)",
    description:
      "Opted-in LIVE cooks sell party combos (MOQ, 48–72h cut-off, 50% advance + 50% balance UPI). Admin enables after the lunch pin is stable.",
    defaultEnabled: false,
  },
  {
    key: "repeat_plans_enabled",
    label: "Repeat meal plans",
    description:
      "Customers save weekdays for a kitchen; each week they review a pre-filled cart and pay. Never charges automatically. Admin enables when demand warrants.",
    defaultEnabled: false,
  },
  {
    key: "multi_kitchen_cart_enabled",
    label: "Multi-kitchen cart",
    description:
      "Keep carts from several kitchens and check each one out separately (own cut-off, payment, refunds and payout). Admin enables when multi-kitchen demand warrants.",
    defaultEnabled: false,
  },
  {
    key: "area_waitlist_enabled",
    label: "Service-area waitlist",
    description:
      "Customers in unsupported areas can ask to be told when delivery starts; Admin sees demand by area. Admin enables when expanding pins.",
    defaultEnabled: false,
  },
  {
    key: "recommendations_enabled",
    label: "Kitchen recommendations",
    description:
      "Discover shows nearby kitchens a customer may like, based on their orders and saved kitchens. Admin enables when enough order history exists.",
    defaultEnabled: false,
  },
  {
    key: "referrals_enabled",
    label: "Referral credit",
    description:
      "Invite codes: inviter and new customer both get HomeSamayal credit after the new customer's first delivered order. Needs wallet credit on. Admin enables when growth warrants.",
    defaultEnabled: false,
  },
  {
    key: "loyalty_enabled",
    label: "Loyalty credit",
    description:
      "HomeSamayal credit after every N delivered meals. Needs wallet credit on. Admin enables when retention warrants.",
    defaultEnabled: false,
  },
] as const;

export type FeatureFlagKey = (typeof FEATURE_FLAG_DEFS)[number]["key"];

export type FeatureFlagsMap = Record<FeatureFlagKey, boolean>;

export function defaultFeatureFlags(): FeatureFlagsMap {
  const out = {} as FeatureFlagsMap;
  for (const d of FEATURE_FLAG_DEFS) {
    out[d.key] = d.defaultEnabled;
  }
  return out;
}

export function isFeatureEnabled(
  flags: Partial<Record<string, boolean>> | null | undefined,
  key: FeatureFlagKey,
): boolean {
  if (flags && key in flags && typeof flags[key] === "boolean") {
    return flags[key] as boolean;
  }
  const def = FEATURE_FLAG_DEFS.find((d) => d.key === key);
  return def?.defaultEnabled ?? true;
}
