import {
  boolean,
  bigint,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uuid,
  varchar,
  date,
  uniqueIndex,
  primaryKey,
  bigserial,
  index,
} from "drizzle-orm/pg-core";

export const userSegmentEnum = pgEnum("user_segment", ["SENIOR", "BACHELOR", "CHILD_PAYER"]);
export const logisticsModeEnum = pgEnum("logistics_mode", ["SELF", "PARTNER"]);
export const mealPeriodEnum = pgEnum("meal_period", ["BREAKFAST", "LUNCH", "DINNER"]);
export const inventoryCategoryEnum = pgEnum("inventory_category", ["HOT_MEAL", "DRY_PANTRY"]);
export const orderStateEnum = pgEnum("order_state", [
  "DRAFT",
  "PENDING_APPROVAL",
  "AWAITING_PAYMENT",
  "CONFIRMING_PAYMENT",
  "PAID",
  "CANCEL_REQUESTED",
  "COOKING",
  "PACKED",
  "ASSIGNING_RIDER",
  "DISPATCHED",
  "DELAYED",
  "DELIVERED",
  "RETURNED_TO_KITCHEN",
  "LOGISTICS_EXCEPTION",
  "CANCELLED",
  "REFUNDED",
  "FAILED",
]);
export const platformChannelEnum = pgEnum("platform_channel", [
  "VOICE_IVR",
  "WHATSAPP_BOT",
  "WEB_STOREFRONT",
  "SYSTEM_CRON",
  "ADMIN",
]);
export const adCampaignTypeEnum = pgEnum("ad_campaign_type", [
  "KITCHEN_BOOST",
  "EXTERNAL",
]);
export const adCampaignStatusEnum = pgEnum("ad_campaign_status", [
  "DRAFT",
  "ACTIVE",
  "PAUSED",
  "ENDED",
]);
export const onboardingStatusEnum = pgEnum("onboarding_status", [
  "DRAFT",
  "DOCS_SUBMITTED",
  "GATEWAY_KYC_PENDING",
  "LIVE",
  "REJECTED",
]);
export const spiceLevelEnum = pgEnum("spice_level", ["NORMAL", "LESS"]);
export const ticketStatusEnum = pgEnum("ticket_status", ["OPEN", "RESOLVED", "CLOSED"]);
export const ticketOwnerEnum = pgEnum("ticket_owner", ["COOK", "PLATFORM"]);
export const ticketCategoryEnum = pgEnum("ticket_category", [
  "MISSING_DELIVERY",
  "QUALITY",
  "WRONG_ITEM",
  "PAYMENT",
  "FOODBORNE",
  "COOK_OPS",
  "DELAY",
  "DOOR_NO_ANSWER",
  "OTHER",
]);
export const addressLabelEnum = pgEnum("address_label", ["HOME", "OFFICE", "OTHER"]);
export const paymentKindEnum = pgEnum("payment_kind", ["CHARGE", "REFUND"]);
export const familyLinkStatusEnum = pgEnum("family_link_status", [
  "PENDING",
  "ACTIVE",
  "REVOKED",
]);

export const users = pgTable("users", {
  mobileNumber: varchar("mobile_number", { length: 15 }).primaryKey(),
  fullName: varchar("full_name", { length: 100 }).notNull(),
  preferredLanguage: varchar("preferred_language", { length: 5 }).default("ta").notNull(),
  segment: userSegmentEnum("segment").default("BACHELOR").notNull(),
  /** Denormalized convenience copy of default HOME address line. */
  primaryAddress: text("primary_address").notNull(),
  officeAddress: text("office_address"),
  pinCode: varchar("pin_code", { length: 6 }),
  /** Opt-ins + audit (e.g. leanWaStatus, menuWaAlerts, menuWaAlertsAt). */
  consents: jsonb("consents").$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const addresses = pgTable(
  "addresses",
  {
    id: serial("id").primaryKey(),
    userMobile: varchar("user_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    label: addressLabelEnum("label").default("HOME").notNull(),
    line1: text("line1").notNull(),
    line2: text("line2"),
    pinCode: varchar("pin_code", { length: 6 }).notNull(),
    lat: numeric("lat", { precision: 10, scale: 7 }),
    lng: numeric("lng", { precision: 10, scale: 7 }),
    isDefault: boolean("is_default").default(false).notNull(),
    /** Customer removed it; kept (hidden) because past orders still point at it. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("addresses_user_idx").on(t.userMobile),
    uniqueIndex("addresses_user_label_uidx").on(t.userMobile, t.label),
  ],
);

export const cookProfiles = pgTable("cook_profiles", {
  id: uuid("id").defaultRandom().primaryKey(),
  mobileNumber: varchar("mobile_number", { length: 15 }).notNull().unique(),
  kitchenName: varchar("kitchen_name", { length: 100 }).notNull(),
  slugHandle: varchar("slug_handle", { length: 50 }).notNull().unique(),
  lat: numeric("lat", { precision: 10, scale: 7 }),
  lng: numeric("lng", { precision: 10, scale: 7 }),
  pinCode: varchar("pin_code", { length: 6 }).notNull(),
  /** Neighbourhood the cook named at enrollment (e.g. Nanmangalam); becomes searchable when LIVE. */
  areaName: varchar("area_name", { length: 80 }),
  /** Extra areas the kitchen serves (customers in these PINs see it). Validated by the API. */
  serviceAreas: jsonb("service_areas")
    .$type<Array<{ name: string | null; pinCode: string }>>()
    .default([])
    .notNull(),
  deliveryType: logisticsModeEnum("delivery_type").default("SELF").notNull(),
  flatSelfDeliveryFee: numeric("flat_self_delivery_fee", { precision: 5, scale: 2 })
    .default("25.00")
    .notNull(),
  maxSelfDistanceKm: numeric("max_self_distance_km", { precision: 3, scale: 1 })
    .default("3.0")
    .notNull(),
  maxDailyCapacity: integer("max_daily_capacity").default(40).notNull(),
  /** Cook-desired lunch order lock (local wall clock). */
  lunchCutoffHour: integer("lunch_cutoff_hour").default(8).notNull(),
  lunchCutoffMinute: integer("lunch_cutoff_minute").default(0).notNull(),
  /** Promised SELF lunch delivery window (local wall clock), e.g. 12:00–13:00. */
  deliveryWindowStartHour: integer("delivery_window_start_hour").default(12).notNull(),
  deliveryWindowStartMinute: integer("delivery_window_start_minute").default(0).notNull(),
  deliveryWindowEndHour: integer("delivery_window_end_hour").default(13).notNull(),
  deliveryWindowEndMinute: integer("delivery_window_end_minute").default(0).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  onboardingStatus: onboardingStatusEnum("onboarding_status").default("DRAFT").notNull(),
  fssaiNumber: varchar("fssai_number", { length: 32 }),
  fssaiVerifiedAt: timestamp("fssai_verified_at", { withTimezone: true }),
  payoutBeneficiaryRef: varchar("payout_beneficiary_ref", { length: 80 }),
  /** Manual UPI / VPA for ops payout until Route linked account is live. */
  payoutUpiId: varchar("payout_upi_id", { length: 80 }),
  /** Free-text bank / IFSC / payee name for manual settlement. */
  payoutAccountNote: text("payout_account_note"),
  /** Week cart: % off food when cart has ≥ weekDiscountMinDays (0 = off). Soft max 15. */
  weekDiscountPercent: integer("week_discount_percent").default(0).notNull(),
  weekDiscountMinDays: integer("week_discount_min_days").default(3).notNull(),
  /** Area landmark for pickup (not full home address). Shown only after pay. */
  pickupLandmark: text("pickup_landmark"),
  /** Cook opts into pickup when platform `pickup_enabled` flag is on. */
  pickupEnabled: boolean("pickup_enabled").default(false).notNull(),
  /**
   * When set to a service date (YYYY-MM-DD), kitchen rejects new intake for that day only.
   * Clears automatically the next calendar day (no cron).
   */
  intakePausedDate: varchar("intake_paused_date", { length: 10 }),
  /** Planned leave (holidays): no intake for any service date in [leaveFrom, leaveTo]. */
  leaveFrom: varchar("leave_from", { length: 10 }),
  leaveTo: varchar("leave_to", { length: 10 }),
  /**
   * Cook opts into post–cut-off late asks (still gated by platform `late_orders_enabled`
   * and delivery−4h timing). Default on so existing kitchens keep prior behaviour.
   */
  lateOrdersEnabled: boolean("late_orders_enabled").default(true).notNull(),
  /** Cook / family delivers (SELF Maps). Default on. */
  offerCookDelivery: boolean("offer_cook_delivery").default(true).notNull(),
  /** Customer arranges their own auto / porter — ₹0 platform delivery. */
  offerCustomerArrange: boolean("offer_customer_arrange").default(false).notNull(),
  /** Per-cook commission override in basis points (null = platform default). */
  commissionBps: integer("commission_bps"),
  /** Public kitchen portrait (/uploads/cook-…). */
  photoUrl: text("photo_url"),
  /** Short cook / kitchen story shown on the kitchen page (max 400). */
  bio: varchar("bio", { length: 400 }),
  /** Cuisine tags e.g. South Indian, Millet — customer-facing. */
  cuisineTags: text("cuisine_tags").array().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Searchable area names → PIN + approximate centre. Loaded from the India Post
 * pincode directory (`npm run import:localities -w @localmeals/db`) and grown
 * automatically from LIVE cooks' area names (source COOK).
 */
export const localities = pgTable(
  "localities",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 80 }).notNull(),
    /** normalizeAreaName(name) — sound-alike [a-z0-9] key (Tamil script folds in) for LIKE search. */
    nameKey: varchar("name_key", { length: 80 }).notNull(),
    pinCode: varchar("pin_code", { length: 6 }).notNull(),
    district: varchar("district", { length: 80 }),
    state: varchar("state", { length: 60 }),
    lat: numeric("lat", { precision: 10, scale: 7 }),
    lng: numeric("lng", { precision: 10, scale: 7 }),
    /** INDIA_POST | COOK | ADMIN | SEED */
    source: varchar("source", { length: 20 }).default("INDIA_POST").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("localities_name_pin_uidx").on(t.nameKey, t.pinCode),
    index("localities_pin_idx").on(t.pinCode),
    index("localities_lat_idx").on(t.lat),
  ],
);

/**
 * Plate limit for one date: the whole day (scope DAY, replaces maxDailyCapacity that day) or
 * one meal (scope BREAKFAST | LUNCH | DINNER, on top of the day limit).
 */
export const cookCapacityOverrides = pgTable(
  "cook_capacity_overrides",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    serviceDate: date("service_date").notNull(),
    scope: varchar("scope", { length: 10 }).notNull(),
    maxPlates: integer("max_plates").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("cook_capacity_overrides_uidx").on(t.cookId, t.serviceDate, t.scope)],
);

/** Per-meal cut-off + delivery ETA (breakfast / lunch / dinner). */
export const cookMealSettings = pgTable(
  "cook_meal_settings",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    mealType: mealPeriodEnum("meal_type").notNull(),
    /** Lunch is always treated as enabled in product; B/D may be toggled off. */
    enabled: boolean("enabled").default(true).notNull(),
    cutoffHour: integer("cutoff_hour").notNull(),
    cutoffMinute: integer("cutoff_minute").default(0).notNull(),
    deliveryStartHour: integer("delivery_start_hour").notNull(),
    deliveryStartMinute: integer("delivery_start_minute").default(0).notNull(),
    deliveryEndHour: integer("delivery_end_hour").notNull(),
    deliveryEndMinute: integer("delivery_end_minute").default(0).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("cook_meal_settings_cook_meal_uidx").on(t.cookId, t.mealType)],
);

export const dailyMenus = pgTable(
  "daily_menus",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    itemName: varchar("item_name", { length: 100 }).notNull(),
    /** Tamil plate name — shown when customer locale is ta. */
    itemNameTa: varchar("item_name_ta", { length: 100 }),
    pricePaise: integer("price_paise").notNull(),
    itemType: inventoryCategoryEnum("item_type").default("HOT_MEAL").notNull(),
    isVeg: boolean("is_veg").default(true).notNull(),
    /** Plate contents / portion size shown to customers, e.g. "500ml rice + poriyal". */
    portionNote: varchar("portion_note", { length: 120 }),
    allergens: text("allergens").array().default([]).notNull(),
    /** 0=Sun … 6=Sat (JS Date.getDay). Used when serviceDate is null = weekly template. */
    dayOfWeek: integer("day_of_week"),
    serviceDate: date("service_date"),
    mealType: mealPeriodEnum("meal_type").default("LUNCH").notNull(),
    totalStockAvailable: integer("total_stock_available").default(-1).notNull(),
    isAvailable: boolean("is_available").default(true).notNull(),
    /** Public URL path e.g. /uploads/menu-….jpg */
    imageUrl: text("image_url"),
  },
  (t) => [
    index("daily_menus_cook_date_idx").on(t.cookId, t.serviceDate, t.mealType),
    index("daily_menus_cook_dow_idx").on(t.cookId, t.dayOfWeek),
  ],
);

export const subscriptions = pgTable(
  "subscriptions",
  {
    id: serial("id").primaryKey(),
    userMobile: varchar("user_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    mealType: mealPeriodEnum("meal_type").default("LUNCH").notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("subscriptions_user_cook_meal_uidx").on(t.userMobile, t.cookId, t.mealType)],
);

export const familyLinks = pgTable(
  "family_links",
  {
    id: serial("id").primaryKey(),
    seniorMobile: varchar("senior_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    payerMobile: varchar("payer_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    status: familyLinkStatusEnum("status").default("PENDING").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("family_links_senior_payer_uidx").on(t.seniorMobile, t.payerMobile)],
);

export const settlements = pgTable(
  "settlements",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id),
    businessDate: date("business_date").notNull(),
    grossPaise: integer("gross_paise").notNull(),
    feesPaise: integer("fees_paise").default(0).notNull(),
    /** Food amount clawed back from prior refunds (already paid to cook). */
    clawbackPaise: integer("clawback_paise").default(0).notNull(),
    netPaise: integer("net_paise").notNull(),
    orderCount: integer("order_count").notNull(),
    gatewayBatchId: varchar("gateway_batch_id", { length: 100 }),
    status: varchar("status", { length: 32 }).default("COMPLETED").notNull(),
    /** Ops marked paid outside Route (UPI/NEFT). */
    manualPaidAt: timestamp("manual_paid_at", { withTimezone: true }),
    manualUtr: varchar("manual_utr", { length: 80 }),
    manualNote: text("manual_note"),
    /** Paid so far (Route transfers + manual UPI / bank). Open amount = netPaise − paidPaise. */
    paidPaise: integer("paid_paise").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("settlements_cook_date_uidx").on(t.cookId, t.businessDate)],
);

export const orders = pgTable(
  "orders",
  {
    id: serial("id").primaryKey(),
    publicId: varchar("public_id", { length: 20 }).notNull().unique(),
    customerMobile: varchar("customer_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber),
    /** Child-Pays: mobile that must complete UPI when status is PENDING_APPROVAL. */
    payerMobile: varchar("payer_mobile", { length: 15 }).references(() => users.mobileNumber),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id),
    menuItemId: integer("menu_item_id").references(() => dailyMenus.id),
    addressId: integer("address_id").references(() => addresses.id),
    mealType: mealPeriodEnum("meal_type").notNull(),
    serviceDate: date("service_date").notNull(),
    itemName: varchar("item_name", { length: 100 }).notNull(),
    /** Snapshot of Tamil name at order time (nullable). */
    itemNameTa: varchar("item_name_ta", { length: 100 }),
    qty: integer("qty").default(1).notNull(),
    spice: spiceLevelEnum("spice").default("NORMAL").notNull(),
    foodPaise: integer("food_paise").notNull(),
    /** Absolute food discount for this line (already includes qty). Week cart only. */
    foodDiscountPaise: integer("food_discount_paise").default(0).notNull(),
    /** Snapshot of cook week % when discount applied (null = none). */
    weekDiscountPercent: integer("week_discount_percent"),
    deliveryPaise: integer("delivery_paise").default(0).notNull(),
    platformFeePaise: integer("platform_fee_paise").default(700).notNull(),
    /** Cook commission snapshot (bps of food net) taken at EOD settlement. */
    commissionBps: integer("commission_bps").default(0).notNull(),
    /** Gateway cost passed to the customer for this line (0 when the fee flag is off). */
    convenienceFeePaise: integer("convenience_fee_paise").default(0).notNull(),
    /** Wallet credit used for this line; the gateway charges lineTotal − credit. */
    creditAppliedPaise: integer("credit_applied_paise").default(0).notNull(),
    /** LINK (Razorpay payment link) | UPI_QR (pickup QR) | CREDIT (fully credit-paid). */
    paymentMethod: varchar("payment_method", { length: 16 }).default("LINK").notNull(),
    status: orderStateEnum("status").default("DRAFT").notNull(),
    settlementHold: boolean("settlement_hold").default(false).notNull(),
    settlementId: integer("settlement_id").references(() => settlements.id),
    /** Set on refund: COOK (payout lost / clawed back) or PLATFORM (cook keeps earned payout). */
    refundLiability: varchar("refund_liability", { length: 16 }),
    /** Cook payout (net of commission) still owed on a REFUNDED line; EOD settles it when > 0. */
    cookPayoutPaise: integer("cook_payout_paise"),
    /** Exact amount this line added to its settlement — ceiling for a later clawback. */
    settledPayoutPaise: integer("settled_payout_paise"),
    /** DELIVERY (default) or PICKUP — landmark stored in deliveryTargetAddress for pickup. */
    fulfillmentMode: varchar("fulfillment_mode", { length: 16 }).default("DELIVERY").notNull(),
    /** Snapshot at dispatch: SELF (cook) or PARTNER (Shadowfax/etc.). */
    logisticsMode: logisticsModeEnum("logistics_mode").default("SELF").notNull(),
    /** Partner shipment id when logisticsMode=PARTNER. */
    partnerShipmentId: varchar("partner_shipment_id", { length: 100 }),
    /** Vendor tracking URL snapshot at create / last webhook. */
    partnerTrackingUrl: text("partner_tracking_url"),
    /** Last provider status reconciliation attempt. */
    partnerShipmentCheckedAt: timestamp("partner_shipment_checked_at", { withTimezone: true }),
    deliveryTargetAddress: text("delivery_target_address").notNull(),
    /** Customer's handoff instructions (gate code, call on arrival, landmark). */
    deliveryNote: varchar("delivery_note", { length: 200 }),
    channel: platformChannelEnum("channel").default("WEB_STOREFRONT").notNull(),
    /** Shared id when several day-lines are paid in one checkout (CHK-xxxx). */
    checkoutId: varchar("checkout_id", { length: 20 }),
    /**
     * Durable journey id (trc_…) — same across create, Razorpay webhooks, outbox, worker.
     * Prefer this over requestId when debugging payments.
     */
    traceId: varchar("trace_id", { length: 40 }).notNull(),
    gatewayTxnId: varchar("gateway_txn_id", { length: 100 }),
    idempotencyKey: varchar("idempotency_key", { length: 160 }).unique(),
    idempotencyFingerprint: varchar("idempotency_fingerprint", { length: 64 }),
    routeMapsUrl: text("route_maps_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("orders_idempotency_uidx").on(t.idempotencyKey),
    index("orders_cook_service_idx").on(t.cookId, t.serviceDate, t.status),
    index("orders_customer_idx").on(t.customerMobile),
    index("orders_checkout_idx").on(t.checkoutId),
    index("orders_gateway_txn_idx").on(t.gatewayTxnId),
    index("orders_trace_id_idx").on(t.traceId),
  ],
);

export const payments = pgTable(
  "payments",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id),
    kind: paymentKindEnum("kind").default("CHARGE").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    status: varchar("status", { length: 32 }).notNull(),
    gatewayTxnId: varchar("gateway_txn_id", { length: 100 }),
    idempotencyKey: varchar("idempotency_key", { length: 160 }).unique(),
    rawPayload: jsonb("raw_payload"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("payments_order_idx").on(t.orderId)],
);

/** Razorpay chargebacks: holds unsettled cook payouts while a dispute is open. */
export const paymentDisputes = pgTable(
  "payment_disputes",
  {
    id: serial("id").primaryKey(),
    gatewayDisputeId: varchar("gateway_dispute_id", { length: 100 }).notNull(),
    paymentId: varchar("payment_id", { length: 100 }),
    amountPaise: integer("amount_paise").default(0).notNull(),
    status: varchar("status", { length: 32 }).notNull(),
    reason: text("reason"),
    orderIds: integer("order_ids").array().default([]).notNull(),
    /** Lines this dispute put on settlement hold (released only these when the dispute is won). */
    heldOrderIds: integer("held_order_ids").array().default([]).notNull(),
    rawPayload: jsonb("raw_payload"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("payment_disputes_gateway_uidx").on(t.gatewayDisputeId)],
);

export const cookLedger = pgTable(
  "cook_ledger",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id),
    orderId: integer("order_id").references(() => orders.id),
    settlementId: integer("settlement_id").references(() => settlements.id),
    entryType: varchar("entry_type", { length: 40 }).notNull(),
    amountPaise: integer("amount_paise").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("cook_ledger_cook_idx").on(t.cookId)],
);

/** Wallet credit ledger: +refund-to-credit, −spent at payment. Balance also nets out unpaid holds. */
export const customerCredits = pgTable(
  "customer_credits",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    customerMobile: varchar("customer_mobile", { length: 15 }).notNull(),
    amountPaise: integer("amount_paise").notNull(),
    reason: varchar("reason", { length: 40 }).notNull(),
    orderId: integer("order_id").references(() => orders.id),
    idempotencyKey: varchar("idempotency_key", { length: 120 }).notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("customer_credits_mobile_idx").on(t.customerMobile)],
);

export const ratingsReviews = pgTable(
  "ratings_reviews",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id)
      .unique(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id),
    customerMobile: varchar("customer_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber),
    rating: integer("rating").notNull(),
    comment: text("comment"),
    /** Cook public reply — cannot delete/hide the customer review. */
    cookReply: text("cook_reply"),
    cookRepliedAt: timestamp("cook_replied_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("ratings_reviews_cook_idx").on(t.cookId)],
);

/** Customers who opt in to WhatsApp alerts when a kitchen posts menu. */
export const kitchenFollowers = pgTable(
  "kitchen_followers",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    customerMobile: varchar("customer_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("kitchen_followers_cook_mobile_uidx").on(t.cookId, t.customerMobile),
    index("kitchen_followers_cook_idx").on(t.cookId),
  ],
);

/** Saved kitchens for quick return (no WhatsApp consent — separate from Follow). */
export const customerFavoriteKitchens = pgTable(
  "customer_favorite_kitchens",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    customerMobile: varchar("customer_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("customer_favorite_kitchens_cook_mobile_uidx").on(t.cookId, t.customerMobile),
    index("customer_favorite_kitchens_mobile_idx").on(t.customerMobile),
  ],
);

/** Saved dishes by kitchen + item name (menus rotate by day). */
export const customerFavoriteDishes = pgTable(
  "customer_favorite_dishes",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    customerMobile: varchar("customer_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    itemName: varchar("item_name", { length: 100 }).notNull(),
    itemNameTa: varchar("item_name_ta", { length: 100 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("customer_favorite_dishes_cook_mobile_item_uidx").on(
      t.cookId,
      t.customerMobile,
      t.itemName,
    ),
    index("customer_favorite_dishes_mobile_idx").on(t.customerMobile),
  ],
);

/**
 * Repeat plan (flag `repeat_plans_enabled`): weekdays the customer usually orders from a kitchen.
 * Never charged automatically — each week the customer reviews the pre-filled cart and pays.
 */
export const repeatPlans = pgTable(
  "repeat_plans",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    customerMobile: varchar("customer_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    mealType: mealPeriodEnum("meal_type").default("LUNCH").notNull(),
    /** 0=Sun … 6=Sat. */
    daysOfWeek: integer("days_of_week").array().notNull(),
    qty: integer("qty").default(1).notNull(),
    spice: spiceLevelEnum("spice").default("NORMAL").notNull(),
    /** Reminders skip weeks before this date. */
    pausedUntil: date("paused_until"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("repeat_plans_cook_mobile_meal_uidx").on(t.cookId, t.customerMobile, t.mealType),
    index("repeat_plans_mobile_idx").on(t.customerMobile),
  ],
);

/** "Tell me when you deliver here" (flag `area_waitlist_enabled`). */
export const areaWaitlist = pgTable(
  "area_waitlist",
  {
    id: serial("id").primaryKey(),
    pinCode: varchar("pin_code", { length: 6 }).notNull(),
    customerMobile: varchar("customer_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("area_waitlist_pin_mobile_uidx").on(t.pinCode, t.customerMobile),
    index("area_waitlist_pin_idx").on(t.pinCode),
  ],
);

/** One shareable referral code per customer (flag `referrals_enabled`). */
export const referralCodes = pgTable("referral_codes", {
  customerMobile: varchar("customer_mobile", { length: 15 })
    .primaryKey()
    .references(() => users.mobileNumber, { onDelete: "cascade" }),
  code: varchar("code", { length: 16 }).notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** A new customer joined with a code; both get credit after the new customer's first delivery. */
export const referrals = pgTable(
  "referrals",
  {
    id: serial("id").primaryKey(),
    referrerMobile: varchar("referrer_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    refereeMobile: varchar("referee_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber, { onDelete: "cascade" }),
    rewardedAt: timestamp("rewarded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("referrals_referee_uidx").on(t.refereeMobile),
    index("referrals_referrer_idx").on(t.referrerMobile),
  ],
);

export const supportTickets = pgTable(
  "support_tickets",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id").references(() => orders.id),
    cookId: uuid("cook_id").references(() => cookProfiles.id),
    customerMobile: varchar("customer_mobile", { length: 15 }),
    category: ticketCategoryEnum("category").default("OTHER").notNull(),
    /** Who should act first — see @localmeals/domain ticketOwnerFor. */
    owner: ticketOwnerEnum("owner").default("PLATFORM").notNull(),
    status: ticketStatusEnum("status").default("OPEN").notNull(),
    source: varchar("source", { length: 40 }).default("WEB").notNull(),
    summary: text("summary").notNull(),
    /** Optional evidence photo from customer concern (/uploads/…). */
    photoUrl: text("photo_url"),
    decision: varchar("decision", { length: 40 }),
    slaDueAt: timestamp("sla_due_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [index("support_tickets_owner_status_idx").on(t.owner, t.status)],
);

export const adminActionLog = pgTable("admin_action_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  actor: varchar("actor", { length: 80 }).default("owner").notNull(),
  action: varchar("action", { length: 80 }).notNull(),
  entityType: varchar("entity_type", { length: 40 }).notNull(),
  entityId: varchar("entity_id", { length: 80 }).notNull(),
  reason: text("reason"),
  payload: jsonb("payload"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Platform kill switches — toggled from Admin → Features. */
export const platformFeatureFlags = pgTable("platform_feature_flags", {
  key: varchar("key", { length: 64 }).primaryKey(),
  enabled: boolean("enabled").default(true).notNull(),
  label: varchar("label", { length: 120 }).notNull(),
  description: text("description"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  updatedBy: varchar("updated_by", { length: 80 }),
});

/** Admin-editable numeric settings (fee, commission, session TTL hours) — Admin → Features. */
export const platformSettings = pgTable("platform_settings", {
  key: varchar("key", { length: 64 }).primaryKey(),
  intValue: integer("int_value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  updatedBy: varchar("updated_by", { length: 80 }),
});

export const platformEventLedger = pgTable("platform_event_ledger", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  associatedMobile: varchar("associated_mobile", { length: 15 }),
  orderId: integer("order_id"),
  cookId: uuid("cook_id"),
  channel: platformChannelEnum("channel").notNull(),
  eventName: varchar("event_name", { length: 100 }).notNull(),
  rawPayload: jsonb("raw_payload"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const outbox = pgTable(
  "outbox",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    eventName: varchar("event_name", { length: 100 }).notNull(),
    payload: jsonb("payload").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    lastError: text("last_error"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    /** Claim lease — a drain owns the row until this time; expired leases are re-claimable. */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("outbox_unprocessed_idx").on(t.processedAt)],
);

export const whatsappOutboundAttempts = pgTable(
  "whatsapp_outbound_attempts",
  {
    attemptKey: varchar("attempt_key", { length: 64 }).primaryKey(),
    outboxId: bigint("outbox_id", { mode: "number" })
      .notNull()
      .references(() => outbox.id, { onDelete: "cascade" }),
    status: varchar("status", { length: 16 }).notNull(),
    leaseToken: uuid("lease_token"),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    providerMessageId: varchar("provider_message_id", { length: 100 }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("whatsapp_outbound_attempts_outbox_idx").on(t.outboxId)],
);

export const cutoffLocks = pgTable(
  "cutoff_locks",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id),
    mealType: mealPeriodEnum("meal_type").notNull(),
    serviceDate: date("service_date").notNull(),
    lockedAt: timestamp("locked_at", { withTimezone: true }).defaultNow().notNull(),
    headcount: integer("headcount").default(0).notNull(),
    routeMapsUrl: text("route_maps_url"),
  },
  (t) => [uniqueIndex("cutoff_unique").on(t.cookId, t.mealType, t.serviceDate)],
);

/** Distributed rate-limit counters (shared across Cloud Run instances). */
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    bucketKey: varchar("bucket_key", { length: 255 }).primaryKey(),
    hits: integer("hits").default(0).notNull(),
    resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("rate_limit_buckets_reset_idx").on(t.resetAt)],
);

/** Meta WhatsApp inbound message ids — dedupe redeliveries. */
export const waInboundDedupe = pgTable(
  "wa_inbound_dedupe",
  {
    wamid: text("wamid").primaryKey(),
    fromMobile: varchar("from_mobile", { length: 15 }),
    /** Legacy writers omit this field; new leased claims explicitly set null. */
    processedAt: timestamp("processed_at", { withTimezone: true }).defaultNow(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    leaseToken: uuid("lease_token"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("wa_inbound_dedupe_created_idx").on(t.createdAt),
    index("wa_inbound_dedupe_from_created_idx").on(t.fromMobile, t.createdAt),
  ],
);

export const webhookInbox = pgTable(
  "webhook_inbox",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    provider: varchar("provider", { length: 20 })
      .$type<"razorpay" | "whatsapp" | "logistics">()
      .notNull(),
    eventKey: varchar("event_key", { length: 64 }).notNull(),
    rawBody: text("raw_body").notNull(),
    status: varchar("status", { length: 20 }).default("PENDING").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    leaseToken: uuid("lease_token"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    lastError: text("last_error"),
    result: jsonb("result").$type<object>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("webhook_inbox_event_uidx").on(t.provider, t.eventKey),
    index("webhook_inbox_retry_idx").on(t.status, t.nextAttemptAt),
  ],
);

export const whatsappDeliveryEvents = pgTable(
  "whatsapp_delivery_events",
  {
    eventKey: varchar("event_key", { length: 64 }).primaryKey(),
    messageId: text("message_id").notNull(),
    recipientMobile: varchar("recipient_mobile", { length: 20 }),
    status: varchar("status", { length: 20 }).notNull(),
    eventTimestamp: varchar("event_timestamp", { length: 40 }),
    errors: jsonb("errors").$type<unknown[]>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("whatsapp_delivery_message_idx").on(t.messageId)],
);

/** Logout / force-expire: tokens with iat <= revoked_before are rejected. */
export const authRevocations = pgTable(
  "auth_revocations",
  {
    mobileNumber: varchar("mobile_number", { length: 20 }).notNull(),
    role: varchar("role", { length: 20 }).notNull(),
    revokedBefore: timestamp("revoked_before", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.mobileNumber, t.role] })],
);

/** Phone OTP challenges (hashed); one active row per mobile+role. */
export const authOtps = pgTable(
  "auth_otps",
  {
    id: serial("id").primaryKey(),
    mobileNumber: varchar("mobile_number", { length: 20 }).notNull(),
    role: varchar("role", { length: 20 }).notNull(),
    codeHash: varchar("code_hash", { length: 64 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("auth_otps_mobile_role_uidx").on(t.mobileNumber, t.role),
    index("auth_otps_expires_idx").on(t.expiresAt),
  ],
);

/**
 * Cook dish library — reusable plates for one-tap post to a date / weekly template.
 * Separate from daily_menus (which are live offerings).
 */
export const cookSavedPlates = pgTable(
  "cook_saved_plates",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    itemName: varchar("item_name", { length: 100 }).notNull(),
    itemNameTa: varchar("item_name_ta", { length: 100 }),
    pricePaise: integer("price_paise").notNull(),
    isVeg: boolean("is_veg").default(true).notNull(),
    portionNote: varchar("portion_note", { length: 120 }),
    imageUrl: text("image_url"),
    mealType: mealPeriodEnum("meal_type").default("LUNCH").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("cook_saved_plates_cook_meal_name_uidx").on(t.cookId, t.mealType, t.itemName),
    index("cook_saved_plates_cook_idx").on(t.cookId),
  ],
);

export type CookMenuTemplateItem = {
  itemName: string;
  itemNameTa?: string | null;
  pricePaise: number;
  isVeg: boolean;
  imageUrl?: string | null;
};

/** Named multi-plate plans (e.g. “Weekday lunch”) posted in one tap. */
export const cookMenuTemplates = pgTable(
  "cook_menu_templates",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    mealType: mealPeriodEnum("meal_type").default("LUNCH").notNull(),
    items: jsonb("items").$type<CookMenuTemplateItem[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("cook_menu_templates_cook_meal_name_uidx").on(t.cookId, t.mealType, t.name),
    index("cook_menu_templates_cook_idx").on(t.cookId),
  ],
);

/** Pin promotions — kitchen boost or external (gated by ads_enabled). */
export const adCampaigns = pgTable(
  "ad_campaigns",
  {
    id: serial("id").primaryKey(),
    type: adCampaignTypeEnum("type").notNull(),
    status: adCampaignStatusEnum("status").default("DRAFT").notNull(),
    pinCode: varchar("pin_code", { length: 6 }).notNull(),
    cookId: uuid("cook_id"),
    title: varchar("title", { length: 120 }).notNull(),
    body: text("body"),
    ctaUrl: varchar("cta_url", { length: 500 }),
    imageUrl: varchar("image_url", { length: 500 }),
    priority: integer("priority").default(0).notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    createdBy: varchar("created_by", { length: 80 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("ad_campaigns_pin_status_idx").on(t.pinCode, t.status),
    index("ad_campaigns_cook_idx").on(t.cookId),
  ],
);

/** Short-lived WhatsApp guided checkout (pick kitchen / item / resume after address). */
export const waCheckoutSessions = pgTable("wa_checkout_sessions", {
  mobileNumber: varchar("mobile_number", { length: 15 }).primaryKey(),
  step: varchar("step", { length: 32 }).notNull(),
  payload: jsonb("payload")
    .$type<{
      kitchens?: Array<{ n: number; slug: string; name: string }>;
      cookSlug?: string;
      kitchenName?: string;
      items?: Array<{ n: number; menuItemId: number; name: string; pricePaise: number }>;
      itemIndex?: number;
      forceLate?: boolean;
    }>()
    .notNull()
    .default({}),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/* ───────────── MVP-3 party / bulk catering (flag catering_enabled, default OFF) ───────────── */

/** Per-cook catering opt-in + bounds. Kept off cook_profiles so lunch rows stay untouched. */
export const cookCateringSettings = pgTable("cook_catering_settings", {
  cookId: uuid("cook_id")
    .primaryKey()
    .references(() => cookProfiles.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").default(false).notNull(),
  /** Hours before event start when booking / self-cancel closes (48–72). */
  cutoffHours: integer("cutoff_hours").default(48).notNull(),
  /** Max party plates across all bookings on one event date. */
  dailyPlateCap: integer("daily_plate_cap").default(100).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Cook-defined party packs (e.g. Seemantham Feast) — per-plate price + MOQ. */
export const cateringCombos = pgTable(
  "catering_combos",
  {
    id: serial("id").primaryKey(),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 100 }).notNull(),
    nameTa: varchar("name_ta", { length: 100 }),
    /** Plate contents shown to customers. */
    contents: varchar("contents", { length: 500 }),
    pricePerPlatePaise: integer("price_per_plate_paise").notNull(),
    minPlates: integer("min_plates").notNull(),
    maxPlates: integer("max_plates").notNull(),
    isVeg: boolean("is_veg").default(true).notNull(),
    imageUrl: text("image_url"),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("catering_combos_cook_name_uidx").on(t.cookId, t.name)],
);

/** One party order: combo × plates for one event, paid as advance + balance. */
export const cateringBookings = pgTable(
  "catering_bookings",
  {
    id: serial("id").primaryKey(),
    publicId: varchar("public_id", { length: 20 }).notNull().unique(),
    customerMobile: varchar("customer_mobile", { length: 15 })
      .notNull()
      .references(() => users.mobileNumber),
    cookId: uuid("cook_id")
      .notNull()
      .references(() => cookProfiles.id),
    comboId: integer("combo_id")
      .notNull()
      .references(() => cateringCombos.id),
    comboName: varchar("combo_name", { length: 100 }).notNull(),
    comboContents: varchar("combo_contents", { length: 500 }),
    plates: integer("plates").notNull(),
    pricePerPlatePaise: integer("price_per_plate_paise").notNull(),
    foodPaise: integer("food_paise").notNull(),
    platformFeePaise: integer("platform_fee_paise").notNull(),
    /** Cook commission snapshot (bps of food) deducted from the manual cook payout. */
    commissionBps: integer("commission_bps").default(0).notNull(),
    advancePaise: integer("advance_paise").notNull(),
    balancePaise: integer("balance_paise").notNull(),
    eventDate: date("event_date").notNull(),
    /** HH:MM Asia/Kolkata. */
    eventTime: varchar("event_time", { length: 5 }).notNull(),
    cutoffAt: timestamp("cutoff_at", { withTimezone: true }).notNull(),
    fulfillmentMode: varchar("fulfillment_mode", { length: 16 }).default("DELIVERY").notNull(),
    addressId: integer("address_id").references(() => addresses.id, { onDelete: "set null" }),
    deliveryAddress: text("delivery_address").notNull(),
    note: varchar("note", { length: 500 }),
    /** AWAITING_ADVANCE | ADVANCE_PAID | PAID | COMPLETED | CANCELLED (see domain/catering.ts). */
    status: varchar("status", { length: 20 }).default("AWAITING_ADVANCE").notNull(),
    refundedPaise: integer("refunded_paise").default(0).notNull(),
    cancelledBy: varchar("cancelled_by", { length: 20 }),
    cancelReason: varchar("cancel_reason", { length: 300 }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    balanceRemindedAt: timestamp("balance_reminded_at", { withTimezone: true }),
    /** Manual cook payout (food share) — UPI/NEFT outside EOD lunch settlement. */
    cookPaidAt: timestamp("cook_paid_at", { withTimezone: true }),
    cookPaidUtr: varchar("cook_paid_utr", { length: 80 }),
    traceId: varchar("trace_id", { length: 40 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 160 }).unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("catering_bookings_cook_date_idx").on(t.cookId, t.eventDate, t.status),
    index("catering_bookings_customer_idx").on(t.customerMobile),
  ],
);

/** Advance / balance links and refunds for a booking (one row per gateway attempt). */
export const cateringPayments = pgTable(
  "catering_payments",
  {
    id: serial("id").primaryKey(),
    bookingId: integer("booking_id")
      .notNull()
      .references(() => cateringBookings.id),
    /** ADVANCE | BALANCE | REFUND */
    phase: varchar("phase", { length: 10 }).notNull(),
    amountPaise: integer("amount_paise").notNull(),
    /** CREATED | PAID | SUPERSEDED | REFUNDED | REFUND_FAILED */
    status: varchar("status", { length: 20 }).notNull(),
    /** LINK (Razorpay payment link) | MANUAL (admin-recorded cash/UPI). */
    method: varchar("method", { length: 16 }).default("LINK").notNull(),
    gatewayTxnId: varchar("gateway_txn_id", { length: 100 }),
    paymentId: varchar("payment_id", { length: 100 }),
    paymentUrl: text("payment_url"),
    idempotencyKey: varchar("idempotency_key", { length: 160 }).notNull().unique(),
    rawPayload: jsonb("raw_payload"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (t) => [
    index("catering_payments_booking_idx").on(t.bookingId),
    index("catering_payments_gateway_txn_idx").on(t.gatewayTxnId),
  ],
);
