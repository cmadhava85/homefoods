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
  {
    key: "favorites_enabled",
    label: "Kitchen & dish favorites",
    description: "Customers can save kitchens and dishes on Account / kitchen page.",
    defaultEnabled: true,
  },
  {
    key: "cancel_after_cutoff_enabled",
    label: "Cancel after cut-off",
    description: "Customer cancel-request after cut-off; cook accept / decline on desk and WhatsApp.",
    defaultEnabled: true,
  },
  {
    key: "order_concerns_enabled",
    label: "Order concerns",
    description: "Customer raises a concern (with optional photo) → support ticket for Admin.",
    defaultEnabled: true,
  },
  {
    key: "order_address_change_enabled",
    label: "Change delivery address",
    description: "Customer may change drop address before cut-off while the order is still open.",
    defaultEnabled: true,
  },
  {
    key: "customer_arrange_enabled",
    label: "Customer-arrange fulfillment",
    description:
      "Checkout and cook offer for CUSTOMER_ARRANGE (customer’s own courier). Off by default for lunch-pin MVP.",
    defaultEnabled: false,
  },
  {
    key: "week_cart_enabled",
    label: "Week / multi-day cart",
    description:
      "Batch checkout across multiple service dates (still needs ordering_enabled). Off → one day at a time.",
    defaultEnabled: true,
  },
  {
    key: "account_deletion_enabled",
    label: "Account self-delete",
    description: "Customer DPDP erasure via Account → Delete. Ops can still delete manually if off.",
    defaultEnabled: true,
  },
  {
    key: "cook_apply_enabled",
    label: "Public cook enrollment",
    description:
      "POST /cooks/apply and /cook/onboard. Solo kitchen env still forces closed regardless of this flag.",
    defaultEnabled: true,
  },
  {
    key: "cook_intake_pause_enabled",
    label: "Cook intake pause / sold-out",
    description: "Cook desk sold-out toggle for today’s service date.",
    defaultEnabled: true,
  },
  {
    key: "menu_templates_enabled",
    label: "Menu templates & saved plates",
    description: "Cook desk saved plates and reusable menu templates.",
    defaultEnabled: true,
  },
  {
    key: "cook_identity_enabled",
    label: "Cook identity / bio / portrait",
    description: "Cook desk edits for bio, cuisine tags, and portrait photo.",
    defaultEnabled: true,
  },
  {
    key: "cook_wa_menu_enabled",
    label: "WhatsApp Add plate / My menu",
    description: "Cook WhatsApp commands to add/list plates and attach photos.",
    defaultEnabled: true,
  },
  {
    key: "cook_tickets_enabled",
    label: "Cook support tickets",
    description: "Cook desk “Report an issue” → support ticket (source COOK).",
    defaultEnabled: true,
  },
  // Dec 2026 upgrades — OFF until tested and launched one at a time (docs/RELEASE_TOGGLES.md).
  {
    key: "area_name_search_enabled",
    label: "Search by area name",
    description:
      "Customers type an area name (English or Tamil, e.g. Nanmangalam) instead of a PIN, with suggestions — home, Discover, address forms and WhatsApp “Area …”. Off = 6-digit PIN only. Load the area directory first (RUNBOOK).",
    defaultEnabled: false,
  },
  {
    key: "location_search_enabled",
    label: "Near-me search (current location)",
    description:
      "“Use my location” on home / Discover / address forms and WhatsApp shared location: kitchens within 5 km, distance on cards, nearest sort. Off = PIN / area search only.",
    defaultEnabled: false,
  },
  {
    key: "cook_service_areas_enabled",
    label: "Cook served areas",
    description:
      "Cooks list other areas they deliver to (comma-separated); customers there see the kitchen, served areas beyond 5 km pay the flat fee, kitchen page shows “also delivers to”.",
    defaultEnabled: false,
  },
  {
    key: "discover_meal_switch_enabled",
    label: "Breakfast / dinner on Discover",
    description:
      "Discover Breakfast / Lunch / Dinner switch lists kitchens per meal. Off = Discover lists lunch only.",
    defaultEnabled: false,
  },
  {
    key: "discover_filters_enabled",
    label: "Discover filters & sort",
    description:
      "Veg only, open now, pickup filters and sort by nearest / price / rating on Discover.",
    defaultEnabled: false,
  },
  {
    key: "delivery_note_enabled",
    label: "Delivery note at checkout",
    description:
      "Customer adds a landmark / gate / floor note; the cook sees it on the desk and print sheet.",
    defaultEnabled: false,
  },
  {
    key: "address_edit_enabled",
    label: "Edit / remove saved addresses",
    description:
      "Customers edit or delete saved addresses on Account (blocked while an active order uses one).",
    defaultEnabled: false,
  },
  {
    key: "pay_again_enabled",
    label: "Pay again after failed payment",
    description:
      "On a failed payment, “Retry” puts the same dish back in the cart for a fresh checkout. Off = Retry reopens the old payment page.",
    defaultEnabled: false,
  },
  {
    key: "cook_leave_enabled",
    label: "Cook leave / holidays",
    description:
      "Cook desk sets a date range with no new orders; customers see “on leave until …”.",
    defaultEnabled: false,
  },
  {
    key: "cook_capacity_plan_enabled",
    label: "Per-day plate limits",
    description:
      "Cook desk sets plate limits for the next 7 days, per day or per meal.",
    defaultEnabled: false,
  },
  {
    key: "cook_earnings_enabled",
    label: "Cook earnings statement",
    description:
      "Cook desk daily earnings (food, fees, clawbacks, paid, due) with CSV download.",
    defaultEnabled: false,
  },
  {
    key: "cook_payout_self_service_enabled",
    label: "Cook updates payout details",
    description:
      "Cook desk edits own UPI / bank account (audited, WhatsApp alert). Off = ops change payout details.",
    defaultEnabled: false,
  },
  {
    key: "cook_new_order_alerts_enabled",
    label: "Desk new-order alert",
    description:
      "Cook desk banner + soft chime + tab count when new orders arrive (checks every minute).",
    defaultEnabled: false,
  },
  {
    key: "cook_print_sheet_enabled",
    label: "Printable kitchen sheet",
    description:
      "Cook desk “Print list”: dish totals and one packing label per order.",
    defaultEnabled: false,
  },
  {
    key: "tamil_dish_suggest_enabled",
    label: "Tamil dish-name suggestions",
    description:
      "Suggest (and auto-fill for common dishes) the Tamil name when a cook posts a plate in English.",
    defaultEnabled: false,
  },
  {
    key: "wa_tamil_commands_enabled",
    label: "WhatsApp Tamil / Tanglish commands",
    description:
      "WhatsApp understands Tamil / Tanglish command words (ரத்து, நிலை, pack aachu …) as well as English.",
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
  // Unknown keys stay OFF — a typo must not silently enable a capability.
  return def?.defaultEnabled ?? false;
}
