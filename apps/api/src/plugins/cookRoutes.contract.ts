import {
  AREA_NAME_MAX,
  SERVICE_AREAS_INPUT_MAX,
  SERVICE_AREAS_MAX,
  COOK_REPLY_MAX,
  ITEM_NAME_MAX,
  MAX_DELIVERY_WINDOW_MINUTES,
  MENU_STOCK_MAX,
  MENU_STOCK_UNLIMITED,
  PLATE_PRICE_PAISE_MAX,
  PLATE_PRICE_PAISE_MIN,
  PLATE_PRICE_RUPEES_MAX,
  PLATE_PRICE_RUPEES_MIN,
  PORTION_NOTE_MAX,
  REVIEW_COMMENT_MAX,
  WEEK_DISCOUNT_PERCENT_MAX,
  MENU_TEMPLATE_MAX_ITEMS,
} from "@localmeals/domain";
import { z } from "zod";
import { defineOperations } from "../openapi/registry.js";
import {
  Count,
  FulfillmentMode,
  Id,
  IdParam,
  IsoDate,
  IsoDateTime,
  MealType,
  OrderPublicId,
  OrderStatus,
  Paise,
  ScalarRecord,
  Slug,
  Spice,
  Text,
  Url,
  Uuid,
} from "../openapi/shared.js";
import { TicketCategory, TicketStatus } from "./adminShared.contract.js";

const TAGS = ["Cook desk"];

/* ───────────── Request building blocks ───────────── */

const Hour = z.number().int().min(0).max(23);
const Minute = z.number().int().min(0).max(59);
const DayOfWeek = z.number().int().min(0).max(6).describe("0=Sun … 6=Sat");
const PriceRupees = z
  .number()
  .min(PLATE_PRICE_RUPEES_MIN)
  .max(PLATE_PRICE_RUPEES_MAX)
  .describe("Price in rupees (converted to paise)");
const PricePaiseIn = z
  .number()
  .int()
  .min(PLATE_PRICE_PAISE_MIN)
  .max(PLATE_PRICE_PAISE_MAX)
  .describe("Price in paise");
const ItemName = z.string().min(1).max(ITEM_NAME_MAX);
const ItemNameTa = z.string().max(ITEM_NAME_MAX).nullable().optional().describe("Tamil plate name");
const PortionNoteIn = z
  .string()
  .max(PORTION_NOTE_MAX)
  .nullable()
  .optional()
  .describe("Plate contents / portion size, e.g. 500ml rice + poriyal");
const ImageUrlIn = Url.nullable().optional().describe("Uploaded photo URL (/uploads/…)");
/** YYYY-MM-DD, or null/"" for weekly templates (dayOfWeek). */
const ServiceDateIn = z
  .preprocess(
    (v) => (v === "" ? null : v),
    IsoDate.nullable().optional(),
  )
  .describe("YYYY-MM-DD; null with dayOfWeek = weekly");
const Allergens = z.array(z.string().max(100)).max(50);
const StockIn = z
  .number()
  .int()
  .min(MENU_STOCK_UNLIMITED)
  .max(MENU_STOCK_MAX)
  .describe("Plates available (-1 = unlimited)");
const Landmark = z.string().max(300).nullable().optional().describe("Pickup area landmark (not a full address)");

/** Meal period query/path value — case-insensitive; invalid values fall back to LUNCH in queries. */
const MealQuery = z
  .string()
  .max(20)
  .optional()
  .describe("BREAKFAST | LUNCH | DINNER (case-insensitive, default LUNCH)");

export const SlugParams = z.object({ slug: Slug });
export const SlugIdParams = z.object({ slug: Slug, id: IdParam });
export const ReviewReplyParams = z.object({ slug: Slug, reviewId: IdParam });
export const MealSettingsParams = z.object({
  slug: Slug,
  mealType: z
    .string()
    .min(5)
    .max(9)
    .regex(/^(breakfast|lunch|dinner)$/i)
    .describe("BREAKFAST | LUNCH | DINNER (case-insensitive)"),
});
export const OrderParams = z.object({ publicId: OrderPublicId });

export const ManifestQuery = z.object({ date: IsoDate.optional(), meal: MealQuery });
export const UpcomingOrdersQuery = z.object({
  days: z.coerce.number().int().min(1).max(14).optional().describe("Days ahead (default 7)"),
});
export const MenuQuery = z.object({
  date: IsoDate.optional(),
  view: z.enum(["day", "week"]).optional().describe("day | week (default day)"),
  meal: MealQuery,
});
export const MealQueryOnly = z.object({ meal: MealQuery });
export const DateQuery = z.object({ date: IsoDate.optional() });

export const ReviewReplyBody = z.object({
  reply: z.string().min(1).max(COOK_REPLY_MAX),
});
export const CookTicketBody = z
  .object({
    summary: z.string().min(10).max(2000),
    category: TicketCategory.optional(),
    orderPublicId: OrderPublicId.optional().nullable(),
  })
  .describe("Cook desk issue report");
export const AdsBoostBody = z.object({
  title: z.string().min(2).max(120).optional(),
  days: z.number().int().min(1).max(30).optional(),
});
export const MealSettingsPatchBody = z.object({
  enabled: z.boolean().optional(),
  cutoffHour: Hour.optional(),
  cutoffMinute: Minute.optional(),
  deliveryWindow: z
    .object({
      startHour: Hour,
      startMinute: Minute.default(0),
      endHour: Hour,
      endMinute: Minute.default(0),
    })
    .refine((w) => {
      const start = w.startHour * 60 + w.startMinute;
      const end = w.endHour * 60 + w.endMinute;
      return end > start && end - start <= MAX_DELIVERY_WINDOW_MINUTES;
    }, {
      message: `Delivery window must end after start and be ≤ ${MAX_DELIVERY_WINDOW_MINUTES / 60} hours`,
    })
    .optional(),
});
export const WeekDiscountBody = z.object({
  percent: z.number().int().min(0).max(WEEK_DISCOUNT_PERCENT_MAX),
  minDays: z.number().int().min(2).max(14).default(3),
});
export const CookIdentityBody = z
  .object({
    bio: Text(400).nullable().optional(),
    cuisineTags: z.array(Text(40)).max(5).optional(),
    photoUrl: Url.nullable().optional(),
  })
  .refine((b) => b.bio !== undefined || b.cuisineTags !== undefined || b.photoUrl !== undefined, {
    message: "bio, cuisineTags, or photoUrl required",
  });
export const CookLocationBody = z.object({
  lat: z.number().min(-90).max(90).nullable().optional().describe("Kitchen GPS latitude"),
  lng: z.number().min(-180).max(180).nullable().optional().describe("Kitchen GPS longitude"),
  areaName: Text(AREA_NAME_MAX).nullable().optional().describe("Neighbourhood customers search for"),
  serviceAreas: Text(SERVICE_AREAS_INPUT_MAX)
    .nullable()
    .optional()
    .describe("Other areas served, comma-separated names and/or PINs; empty clears"),
});
const CookLocation = z.object({
  pinCode: Text(6),
  areaName: Text(AREA_NAME_MAX).nullable(),
  hasLocation: z.boolean(),
  serviceAreas: z
    .array(z.object({ name: Text(AREA_NAME_MAX).nullable(), pinCode: Text(6) }))
    .max(SERVICE_AREAS_MAX),
});
export const PickupBody = z
  .object({
    pickupEnabled: z.boolean().optional(),
    pickupLandmark: Landmark,
  })
  .refine((b) => b.pickupEnabled !== undefined || b.pickupLandmark !== undefined, {
    message: "pickupEnabled or pickupLandmark required",
  });
export const IntakePauseBody = z.object({ paused: z.boolean() });
export const CookEarningsQuery = z.object({
  from: IsoDate.optional().describe("First business date (default 30 days before `to`)"),
  to: IsoDate.optional().describe("Last business date (default today)"),
});
const Money = z.number().int().min(-100_000_000).max(10_000_000_000);
const EarningsFigures = {
  orderCount: z.number().int().min(0).max(1_000_000),
  grossPaise: Money,
  feesPaise: Money,
  clawbackPaise: Money,
  netPaise: Money,
  paidPaise: Money,
  openPaise: Money,
};
export const CookPayoutBody = z
  .object({
    payoutUpiId: Text(80).nullable().optional().describe("UPI ID (name@bank); null clears"),
    payoutAccountNote: Text(500).nullable().optional().describe("Bank: name · account · IFSC; null clears"),
  })
  .describe("Cook's own payout rails");
const CookPayout = z.object({
  payoutUpiId: Text(80).nullable(),
  payoutAccountNote: Text(500).nullable(),
  linkedAccount: z.boolean().describe("Ops linked a gateway payout account"),
});
export const CookLeaveBody = z
  .object({
    from: IsoDate.nullable().describe("First day of leave (null with `to` null clears leave)"),
    to: IsoDate.nullable().describe("Last day of leave, inclusive"),
  })
  .describe("Planned leave / holidays");
export const LateOrdersBody = z.object({ enabled: z.boolean() });
export const CapacityTrimBody = z.object({ remaining: z.number().int().min(0).max(500) });
export const CapacityQuery = z.object({
  days: z.coerce.number().int().min(1).max(14).optional().describe("Days from today (default 7)"),
});
export const CapacitySetBody = z
  .object({
    serviceDate: IsoDate,
    scope: z.enum(["DAY", "BREAKFAST", "LUNCH", "DINNER"]).describe("Whole day, or one meal"),
    maxPlates: z.number().int().min(0).max(500).nullable().describe("null = back to the usual limit"),
  })
  .describe("Plate limit for one date");
const CapacityDays = z.object({
  defaultDailyCapacity: Count,
  days: z
    .array(
      z.object({
        serviceDate: IsoDate,
        used: Count,
        maxPlates: Count,
        dayOverridden: z.boolean(),
        meals: z
          .array(z.object({ mealType: MealType, used: Count, maxPlates: Count.nullable() }))
          .max(3),
      }),
    )
    .max(14),
});
export const FulfillmentBody = z
  .object({
    cookDelivery: z.boolean().optional(),
    customerArrange: z.boolean().optional(),
    pickupEnabled: z.boolean().optional(),
    pickupLandmark: Landmark,
  })
  .refine(
    (b) =>
      b.cookDelivery !== undefined ||
      b.customerArrange !== undefined ||
      b.pickupEnabled !== undefined ||
      b.pickupLandmark !== undefined,
    { message: "At least one fulfillment field required" },
  );
export const MenuItemCreateBody = z
  .object({
    itemName: ItemName,
    itemNameTa: ItemNameTa,
    priceRupees: PriceRupees.optional(),
    pricePaise: PricePaiseIn.optional(),
    isVeg: z.boolean().optional(),
    portionNote: PortionNoteIn,
    allergens: Allergens.optional(),
    totalStockAvailable: StockIn.optional(),
    /** Calendar day; omit for today. Pass null with dayOfWeek for weekly. */
    serviceDate: ServiceDateIn,
    dayOfWeek: DayOfWeek.nullable().optional(),
    weekly: z.boolean().optional(),
    imageUrl: ImageUrlIn,
    mealType: MealType.optional(),
    saveToLibrary: z.boolean().optional(),
  })
  .refine((b) => b.pricePaise != null || b.priceRupees != null, {
    message: "priceRupees or pricePaise required",
  });
export const SavedPlateCreateBody = z
  .object({
    itemName: ItemName.optional(),
    itemNameTa: ItemNameTa,
    priceRupees: PriceRupees.optional(),
    pricePaise: PricePaiseIn.optional(),
    isVeg: z.boolean().optional(),
    portionNote: PortionNoteIn,
    imageUrl: ImageUrlIn,
    mealType: MealType.optional(),
    fromMenuId: Id.optional().describe("Copy fields from this live menu row"),
  })
  .refine(
    (b) =>
      b.fromMenuId != null ||
      (Boolean(b.itemName?.trim()) && (b.pricePaise != null || b.priceRupees != null)),
    { message: "fromMenuId, or itemName with priceRupees/pricePaise, is required" },
  );
export const PostPlatesBody = z.object({
  serviceDate: ServiceDateIn,
  weekly: z.boolean().optional(),
  dayOfWeek: DayOfWeek.nullable().optional(),
});
export const MenuTemplateCreateBody = z.object({
  name: z.string().min(2).max(80),
  mealType: MealType.optional(),
  fromServiceDate: ServiceDateIn.describe("Snapshot this day's menu into the template"),
  items: z
    .array(
      z.object({
        itemName: ItemName,
        itemNameTa: ItemNameTa,
        pricePaise: PricePaiseIn,
        isVeg: z.boolean().optional(),
        imageUrl: ImageUrlIn,
      }),
    )
    .max(12)
    .optional()
    .describe("Plates (max 12)"),
});
export const MenuItemPatchBody = z
  .object({
    itemName: ItemName.optional(),
    itemNameTa: ItemNameTa,
    priceRupees: PriceRupees.optional(),
    pricePaise: PricePaiseIn.optional(),
    isVeg: z.boolean().optional(),
    portionNote: PortionNoteIn,
    allergens: Allergens.optional(),
    totalStockAvailable: StockIn.optional(),
    isAvailable: z.boolean().optional(),
    imageUrl: ImageUrlIn,
    dayOfWeek: DayOfWeek.nullable().optional(),
    serviceDate: ServiceDateIn,
  })
  .refine(
    (b) =>
      b.itemName !== undefined ||
      b.itemNameTa !== undefined ||
      b.priceRupees !== undefined ||
      b.pricePaise !== undefined ||
      b.isVeg !== undefined ||
      b.portionNote !== undefined ||
      b.allergens !== undefined ||
      b.totalStockAvailable !== undefined ||
      b.isAvailable !== undefined ||
      b.imageUrl !== undefined ||
      b.dayOfWeek !== undefined ||
      b.serviceDate !== undefined,
    { message: "At least one menu field required" },
  );
export const KitchenBatchBody = z.object({
  mealType: MealType.optional(),
  serviceDate: IsoDate.optional().describe("Default: today"),
});
const PhotoUploadBody = z.object({ file: z.string().max(10_000_000).describe("binary image") });
const NoBody = z.object({}).describe("No body fields");

/* ───────────── Response building blocks ───────────── */

const Ts = IsoDateTime;
const MobileOut = z.string().max(15);
const LogisticsMode = z.enum(["SELF", "PARTNER"]);
const Channel = z.enum(["VOICE_IVR", "WHATSAPP_BOT", "WEB_STOREFRONT", "SYSTEM_CRON", "ADMIN"]);
const SignedPaise = z.number().int().min(-100_000_000).max(100_000_000);
const Label = Text(200);

const KitchenRef = z.object({ id: Uuid, kitchenName: Text(100), slugHandle: Slug });

const OrderRow = z
  .object({
    id: Id,
    publicId: z.string().max(20),
    customerMobile: MobileOut,
    payerMobile: MobileOut.nullable(),
    cookId: Uuid,
    menuItemId: Id.nullable(),
    addressId: Id.nullable(),
    mealType: MealType,
    serviceDate: IsoDate,
    itemName: Text(100),
    itemNameTa: Text(100).nullable(),
    qty: Count,
    spice: Spice,
    foodPaise: Paise,
    foodDiscountPaise: Paise,
    weekDiscountPercent: z.number().int().min(0).max(WEEK_DISCOUNT_PERCENT_MAX).nullable(),
    deliveryPaise: Paise,
    platformFeePaise: Paise,
    commissionBps: z.number().int().min(0).max(10_000).describe("Commission snapshot (basis points of food)"),
    convenienceFeePaise: Paise,
    creditAppliedPaise: Paise,
    paymentMethod: z.enum(["LINK", "UPI_QR", "CREDIT"]),
    status: OrderStatus,
    settlementHold: z.boolean(),
    settlementId: Id.nullable(),
    fulfillmentMode: FulfillmentMode,
    logisticsMode: LogisticsMode,
    partnerShipmentId: Text(100).nullable(),
    partnerTrackingUrl: Url.nullable(),
    deliveryTargetAddress: Text(2000),
    deliveryNote: Text(200).nullable().describe("Customer handoff instructions"),
    channel: Channel,
    checkoutId: z.string().max(20).nullable(),
    traceId: z.string().max(40),
    gatewayTxnId: Text(100).nullable(),
    idempotencyKey: Text(160).nullable(),
    routeMapsUrl: Url.nullable(),
    createdAt: Ts,
    updatedAt: Ts,
  })
  .describe("Order row");

const MenuItemRow = z
  .object({
    id: Id,
    cookId: Uuid,
    itemName: Text(100),
    itemNameTa: Text(100).nullable(),
    pricePaise: Paise,
    itemType: z.enum(["HOT_MEAL", "DRY_PANTRY"]),
    isVeg: z.boolean(),
    portionNote: Text(120).nullable(),
    allergens: Allergens,
    dayOfWeek: DayOfWeek.nullable(),
    serviceDate: IsoDate.nullable(),
    mealType: MealType,
    totalStockAvailable: z.number().int().min(-1).max(1_000_000),
    isAvailable: z.boolean(),
    imageUrl: Url.nullable(),
  })
  .describe("Menu item (dated plate or weekly template)");
const MenuItems = z.array(MenuItemRow).max(1000);

const SavedPlateRow = z
  .object({
    id: Id,
    cookId: Uuid,
    itemName: Text(100),
    itemNameTa: Text(100).nullable(),
    pricePaise: Paise,
    isVeg: z.boolean(),
    portionNote: Text(120).nullable(),
    imageUrl: Url.nullable(),
    mealType: MealType,
    createdAt: Ts,
    updatedAt: Ts,
  })
  .describe("Saved plate");

const TemplateItem = z.object({
  itemName: Text(100),
  itemNameTa: Text(100).nullable().optional(),
  pricePaise: Paise,
  isVeg: z.boolean(),
  imageUrl: Url.nullable().optional(),
});
const TemplateItems = z.array(TemplateItem).max(MENU_TEMPLATE_MAX_ITEMS);
const MenuTemplateRow = z
  .object({
    id: Id,
    cookId: Uuid,
    name: Text(80),
    mealType: MealType,
    items: TemplateItems,
    createdAt: Ts,
    updatedAt: Ts,
  })
  .describe("Menu template");

const DeletedResponse = z.object({ ok: z.literal(true), id: Id });

const AdCampaign = z.object({
  id: Id,
  type: z.enum(["KITCHEN_BOOST", "EXTERNAL"]),
  status: z.enum(["DRAFT", "ACTIVE", "PAUSED", "ENDED"]),
  pinCode: z.string().max(6),
  cookId: Uuid.nullable(),
  cookSlug: Slug.nullable(),
  kitchenName: Text(100).nullable(),
  title: Text(120),
  body: Text(2000).nullable(),
  ctaUrl: Text(500).nullable(),
  imageUrl: Text(500).nullable(),
  priority: z.number().int().min(-1_000_000).max(1_000_000),
  startsAt: Ts.nullable(),
  endsAt: Ts.nullable(),
  createdBy: Text(80).nullable(),
  createdAt: Ts,
});

const Review = z.object({
  id: Id,
  rating: z.number().int().min(1).max(5),
  comment: Text(REVIEW_COMMENT_MAX).nullable(),
  cookReply: Text(COOK_REPLY_MAX).nullable(),
  cookRepliedAt: Ts.nullable(),
  createdAt: Ts,
  customerLabel: Text(20).describe("Masked mobile (last 4 digits)"),
});

const DeliveryWindowParts = z.object({
  startHour: Hour,
  startMinute: Minute,
  endHour: Hour,
  endMinute: Minute,
});
const FulfillmentOffers = z.object({
  cookDelivery: z.boolean(),
  pickup: z.boolean(),
  customerArrange: z.boolean(),
});

const MealSettingsResponse = z.object({
  cook: KitchenRef,
  weekDiscount: z.object({
    percent: z.number().int().min(0).max(100),
    minDays: z.number().int().min(0).max(31),
    label: Label.nullable(),
    platformEnabled: z.boolean(),
  }),
  pickup: z.object({
    enabled: z.boolean(),
    landmark: Text(2000).nullable(),
    platformEnabled: z.boolean(),
  }),
  intake: z.object({
    paused: z.boolean(),
    pausedDate: z.string().max(10).nullable(),
    serviceDate: IsoDate,
  }),
  lateOrders: z.object({ enabled: z.boolean(), platformEnabled: z.boolean() }),
  fulfillmentOffers: FulfillmentOffers,
  delivery: z.object({
    type: LogisticsMode,
    platformPartnerEnabled: z.boolean(),
    partnerActive: z.boolean(),
  }),
  meals: z
    .array(
      z.object({
        mealType: MealType,
        mealLabel: Text(20),
        enabled: z.boolean(),
        cutoffHour: Hour,
        cutoffMinute: Minute,
        cutoff: Text(10).describe("HH:MM"),
        deliveryWindow: DeliveryWindowParts,
        deliveryWindowLabel: Text(20),
      }),
    )
    .max(3),
});

const CutoffLock = z.object({
  id: Id,
  cookId: Uuid,
  mealType: MealType,
  serviceDate: IsoDate,
  lockedAt: Ts,
  headcount: Count,
  routeMapsUrl: Url.nullable(),
});

const ManifestResponse = z.object({
  cook: KitchenRef.extend({ mobileNumber: MobileOut, deliveryType: LogisticsMode }),
  delivery: z.object({
    type: LogisticsMode,
    platformPartnerEnabled: z.boolean(),
    partnerActive: z.boolean(),
  }),
  mealType: MealType,
  mealLabel: Text(20),
  mealEnabled: z.boolean(),
  lock: CutoffLock.optional().describe("Present once the meal's cut-off has locked"),
  orders: z.array(OrderRow).max(2000),
  lunchCutoff: Text(10),
  cutoff: Text(10),
  deliveryWindow: Text(20),
  deliveryWindowParts: DeliveryWindowParts,
  earnings: z.object({
    serviceDate: IsoDate,
    note: Label,
    commissionBps: z.number().int().min(0).max(10_000).describe("Current commission for new orders (basis points)"),
    meal: z.object({ mealType: MealType, plates: Count, foodPaise: Paise }),
    day: z.object({
      plates: Count,
      foodPaise: Paise,
      deliveredPlates: Count,
      deliveredFoodPaise: Paise,
      deliveredDeliveryPaise: Paise.describe("Self-delivery fees earned on delivered plates (paid in full, no commission)"),
      heldPlates: Count,
      commissionPaise: Paise.describe("Commission on today's plates (snapshot rates)"),
      pendingClawbackPaise: Paise,
      clawbackPaise: Paise,
    }),
    payout: z.object({
      status: z.enum(["NONE", "PAID", "PENDING", "OTHER"]),
      label: Label,
      detail: Label.nullable(),
      netPaise: SignedPaise.nullable(),
      feesPaise: Paise.describe("Commission deducted in this settlement"),
      orderCount: Count.nullable(),
      manualPaidAt: Ts.nullable(),
      manualUtr: Text(80).nullable(),
      settlementStatus: Text(32).nullable(),
      clawbackPaise: Paise,
    }),
  }),
  whatsapp: z.object({ cookMobile: MobileOut, note: Label }),
});

const UpcomingResponse = z.object({
  from: IsoDate,
  to: IsoDate,
  days: z
    .array(
      z.object({
        serviceDate: IsoDate,
        dayLabel: Text(10),
        mealType: MealType,
        totalPlates: Count,
        lines: z
          .array(
            z.object({
              itemName: Text(100),
              itemNameTa: Text(100).nullable(),
              qty: Count,
              orderCount: Count,
            }),
          )
          .max(500),
      }),
    )
    .max(42),
});

/** Outbox payloads are small JSON objects; bounded to two levels for the contract. */
const Scalar = z.union([z.string().max(2000), z.number().min(-1e15).max(1e15), z.boolean(), z.null()]);
const FeedPayload = z
  .record(z.string().max(100), z.union([Scalar, z.array(z.union([Scalar, ScalarRecord])).max(200), ScalarRecord]))
  .describe("Outbox event payload");

const WhatsAppFeedResponse = z.object({
  cookMobile: MobileOut,
  messages: z
    .array(
      z.object({
        id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        eventName: Text(100),
        preview: Text(1000),
        to: MobileOut,
        processedAt: Ts.nullable(),
        createdAt: Ts,
        payload: FeedPayload,
      }),
    )
    .max(20),
});

const KitchenStateLine = z.object({ publicIds: z.array(OrderPublicId).max(2000) });

/* ───────────── Operations ───────────── */

export const cookOperations = defineOperations([
  {
    method: "get",
    path: "/cooks/:slug/reviews",
    operationId: "listCookDeskReviews",
    summary: "Reviews for the kitchen (cook desk view, masked customers)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    response: z.object({
      cook: KitchenRef,
      summary: z.object({
        count: Count,
        average: z.number().min(0).max(5).nullable(),
        public: z.boolean(),
      }),
      reviews: z
        .array(
          Review.extend({
            orderPublicId: z.string().max(20),
            itemName: Text(100),
            serviceDate: IsoDate,
          }),
        )
        .max(100),
      softLaunchMin: Count.describe("Reviews needed before the rating goes public"),
    }),
  },
  {
    method: "post",
    path: "/cooks/:slug/reviews/:reviewId/reply",
    operationId: "replyToCookReview",
    summary: "Post the cook's public reply to a review",
    tags: TAGS,
    access: "cook",
    params: ReviewReplyParams,
    body: ReviewReplyBody,
    response: Review,
  },
  {
    method: "get",
    path: "/cooks/:slug/manifest",
    operationId: "getCookManifest",
    summary: "Meal manifest: paid orders, cut-off lock, earnings and payout",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    query: ManifestQuery,
    response: ManifestResponse,
  },
  {
    method: "get",
    path: "/cooks/:slug/upcoming-orders",
    operationId: "listCookUpcomingOrders",
    summary: "Paid plates for upcoming service days (prep / shopping forecast)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    query: UpcomingOrdersQuery,
    response: UpcomingResponse,
  },
  {
    method: "get",
    path: "/cooks/:slug/ads",
    operationId: "listCookBoosts",
    summary: "Kitchen boost campaigns for this cook",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    response: z.object({ adsEnabled: z.boolean(), campaigns: z.array(AdCampaign).max(20) }),
  },
  {
    method: "post",
    path: "/cooks/:slug/ads/boost",
    operationId: "requestCookBoost",
    summary: "Request a pin-code kitchen boost (draft for admin approval)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: AdsBoostBody,
    response: z.object({ campaign: AdCampaign, note: Label }),
  },
  {
    method: "get",
    path: "/cooks/:slug/whatsapp-feed",
    operationId: "getCookWhatsAppFeed",
    summary: "Recent cook-facing WhatsApp events",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    response: WhatsAppFeedResponse,
  },
  {
    method: "get",
    path: "/cooks/:slug/meal-settings",
    operationId: "getCookMealSettings",
    summary: "Per-meal cut-offs, delivery windows and kitchen toggles",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    response: MealSettingsResponse,
  },
  {
    method: "patch",
    path: "/cooks/:slug/meal-settings/:mealType",
    operationId: "updateCookMealSettings",
    summary: "Update one meal's enabled flag, cut-off or delivery window",
    tags: TAGS,
    access: "cook",
    params: MealSettingsParams,
    body: MealSettingsPatchBody,
    response: MealSettingsResponse,
  },
  {
    method: "patch",
    path: "/cooks/:slug/week-discount",
    operationId: "setCookWeekDiscount",
    summary: "Set the week-cart food discount",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: WeekDiscountBody,
    response: z.object({
      weekDiscountPercent: z.number().int().min(0).max(WEEK_DISCOUNT_PERCENT_MAX),
      weekDiscountMinDays: z.number().int().min(0).max(14),
      label: Label.nullable(),
    }),
  },
  {
    method: "patch",
    path: "/cooks/:slug/pickup",
    operationId: "setCookPickup",
    summary: "Enable kitchen pickup and set the pickup landmark",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: PickupBody,
    response: z.object({
      pickupEnabled: z.boolean(),
      pickupLandmark: Text(2000).nullable(),
      platformEnabled: z.boolean(),
      availableToCustomers: z.boolean(),
      fulfillmentOffers: FulfillmentOffers,
    }),
  },
  {
    method: "get",
    path: "/cooks/:slug/earnings",
    operationId: "getCookEarnings",
    summary: "Earnings statement by day: gross, platform fees, clawbacks, net, paid, open",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    query: CookEarningsQuery,
    response: z.object({
      from: IsoDate,
      to: IsoDate,
      days: z
        .array(
          z.object({
            businessDate: IsoDate,
            ...EarningsFigures,
            status: Text(32),
            reference: Text(100).nullable().describe("UTR / payout batch"),
          }),
        )
        .max(400),
      totals: z.object(EarningsFigures),
    }),
  },
  {
    method: "get",
    path: "/cooks/:slug/payout-details",
    operationId: "getCookPayoutDetails",
    summary: "Cook's own UPI / bank note",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    response: CookPayout,
  },
  {
    method: "put",
    path: "/cooks/:slug/payout-details",
    operationId: "updateCookPayoutDetails",
    summary: "Update own UPI / bank note (audited; WhatsApp alert to the kitchen mobile)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: CookPayoutBody,
    response: CookPayout,
  },
  {
    method: "put",
    path: "/cooks/:slug/leave",
    operationId: "setCookLeave",
    summary: "Plan leave: no new orders for a date range (null dates clear it)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: CookLeaveBody,
    response: z.object({
      leaveFrom: IsoDate.nullable(),
      leaveTo: IsoDate.nullable(),
      ordersInLeave: z
        .array(z.object({ publicId: OrderPublicId, serviceDate: IsoDate, status: OrderStatus }))
        .max(200)
        .describe("Orders already placed for those days — still to be fulfilled or cancelled with ops"),
    }),
  },
  {
    method: "patch",
    path: "/cooks/:slug/intake-pause",
    operationId: "setCookIntakePause",
    summary: "Pause or resume new orders for today",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: IntakePauseBody,
    response: z.object({
      paused: z.boolean(),
      pausedDate: IsoDate.nullable(),
      serviceDate: IsoDate,
    }),
  },
  {
    method: "patch",
    path: "/cooks/:slug/late-orders",
    operationId: "setCookLateOrders",
    summary: "Opt in/out of post–cut-off late order requests",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: LateOrdersBody,
    response: z.object({ enabled: z.boolean(), platformEnabled: z.boolean() }),
  },
  {
    method: "get",
    path: "/cooks/:slug/capacity-today",
    operationId: "getCookCapacityToday",
    summary: "Plates used vs capacity for today",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    response: z.object({
      serviceDate: IsoDate,
      used: Count,
      maxDailyCapacity: Count,
      remaining: Count,
      paused: z.boolean(),
    }),
  },
  {
    method: "patch",
    path: "/cooks/:slug/capacity-today",
    operationId: "trimCookCapacityToday",
    summary: "Set how many plates can still be sold today (0 pauses intake)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: CapacityTrimBody,
    response: z.object({
      serviceDate: IsoDate,
      used: Count,
      remaining: Count,
      maxDailyCapacity: Count,
      paused: z.boolean(),
    }),
  },
  {
    method: "get",
    path: "/cooks/:slug/capacity",
    operationId: "listCookCapacity",
    summary: "Plate limits and bookings for the coming days (per day and per meal)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    query: CapacityQuery,
    response: CapacityDays,
  },
  {
    method: "put",
    path: "/cooks/:slug/capacity",
    operationId: "setCookCapacity",
    summary: "Set or clear the plate limit for a date (whole day or one meal)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: CapacitySetBody,
    response: CapacityDays,
  },
  {
    method: "patch",
    path: "/cooks/:slug/fulfillment",
    operationId: "setCookFulfillment",
    summary: "Toggle cook delivery, pickup and customer-arranged delivery",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: FulfillmentBody,
    response: z.object({
      fulfillmentOffers: FulfillmentOffers,
      pickupEnabled: z.boolean(),
      pickupLandmark: Text(2000).nullable(),
      pickupPlatformEnabled: z.boolean(),
    }),
  },
  {
    method: "get",
    path: "/cooks/:slug/menu",
    operationId: "listCookMenu",
    summary: "Kitchen menu for a day (dated + weekly) or the weekly template view",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    query: MenuQuery,
    response: z.union([
      z
        .object({
          cook: KitchenRef,
          serviceDate: IsoDate,
          mealType: MealType,
          mealLabel: Text(20),
          dayOfWeek: DayOfWeek,
          view: z.literal("day"),
          menus: MenuItems,
          weeklyForDay: MenuItems,
        })
        .describe("view=day"),
      z
        .object({
          cook: KitchenRef,
          serviceDate: IsoDate,
          mealType: MealType,
          mealLabel: Text(20),
          view: z.literal("week"),
          menus: MenuItems,
          byDay: z
            .object({
              "0": MenuItems,
              "1": MenuItems,
              "2": MenuItems,
              "3": MenuItems,
              "4": MenuItems,
              "5": MenuItems,
              "6": MenuItems,
            })
            .describe("Weekly plates keyed by day of week (0=Sun)"),
        })
        .describe("view=week"),
    ]),
  },
  {
    method: "post",
    path: "/cooks/:slug/menu",
    operationId: "addCookMenuItem",
    summary: "Publish a plate for a date or as a weekly template",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: MenuItemCreateBody,
    successStatus: 201,
    response: MenuItemRow,
  },
  {
    method: "get",
    path: "/cooks/:slug/saved-plates",
    operationId: "listCookSavedPlates",
    summary: "Saved plate library for a meal",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    query: MealQueryOnly,
    response: z.object({
      cookSlug: Slug,
      mealType: MealType,
      plates: z
        .array(SavedPlateRow.omit({ cookId: true, createdAt: true }))
        .max(1000),
    }),
  },
  {
    method: "post",
    path: "/cooks/:slug/saved-plates",
    operationId: "saveCookSavedPlate",
    summary: "Save (upsert) a plate to the library, optionally from a menu item",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: SavedPlateCreateBody,
    successStatus: 201,
    response: SavedPlateRow,
  },
  {
    method: "delete",
    path: "/cooks/:slug/saved-plates/:id",
    operationId: "deleteCookSavedPlate",
    summary: "Delete a saved plate",
    tags: TAGS,
    access: "cook",
    params: SlugIdParams,
    response: DeletedResponse,
  },
  {
    method: "post",
    path: "/cooks/:slug/saved-plates/:id/post",
    operationId: "postCookSavedPlate",
    summary: "Post a saved plate to a date or weekly day",
    tags: TAGS,
    access: "cook",
    params: SlugIdParams,
    body: PostPlatesBody,
    successStatus: 201,
    response: MenuItemRow,
  },
  {
    method: "get",
    path: "/cooks/:slug/menu-templates",
    operationId: "listCookMenuTemplates",
    summary: "Named multi-plate menu templates for a meal",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    query: MealQueryOnly,
    response: z.object({
      templates: z
        .array(
          z.object({
            id: Id,
            name: Text(80),
            mealType: MealType,
            items: TemplateItems,
            itemCount: Count,
            updatedAt: Ts,
          }),
        )
        .max(500),
    }),
  },
  {
    method: "post",
    path: "/cooks/:slug/menu-templates",
    operationId: "saveCookMenuTemplate",
    summary: "Save (upsert by name) a menu template from plates or a day's menu",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: MenuTemplateCreateBody,
    successStatus: 201,
    response: MenuTemplateRow,
  },
  {
    method: "delete",
    path: "/cooks/:slug/menu-templates/:id",
    operationId: "deleteCookMenuTemplate",
    summary: "Delete a menu template",
    tags: TAGS,
    access: "cook",
    params: SlugIdParams,
    response: DeletedResponse,
  },
  {
    method: "post",
    path: "/cooks/:slug/menu-templates/:id/post",
    operationId: "postCookMenuTemplate",
    summary: "Post every plate in a template to a date or weekly day",
    tags: TAGS,
    access: "cook",
    params: SlugIdParams,
    body: PostPlatesBody,
    successStatus: 201,
    response: z.object({
      ok: z.literal(true),
      count: Count,
      skipped: Count.optional(),
      items: z.array(MenuItemRow).max(50),
    }),
  },
  {
    method: "post",
    path: "/cooks/:slug/menu/photo",
    operationId: "uploadCookMenuPhoto",
    summary: "Upload a plate photo; returns its public URL",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: PhotoUploadBody,
    bodyContentType: "multipart/form-data",
    response: z.object({ url: Url }),
  },
  {
    method: "get",
    path: "/cooks/:slug/location",
    operationId: "getCookLocation",
    summary: "Kitchen area name and whether a GPS location is on file",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    response: CookLocation,
  },
  {
    method: "put",
    path: "/cooks/:slug/location",
    operationId: "updateCookLocation",
    summary: "Set kitchen GPS location, area name and other served areas",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: CookLocationBody,
    response: CookLocation,
  },
  {
    method: "get",
    path: "/cooks/:slug/identity",
    operationId: "getCookIdentity",
    summary: "Cook portrait, bio and cuisine tags",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    response: z.object({
      cook: z.object({
        id: Uuid,
        kitchenName: Text(100),
        slugHandle: Slug,
        photoUrl: Url.nullable(),
        bio: Text(400).nullable(),
        cuisineTags: z.array(Text(40)).max(5),
      }),
      photoUrl: Url.nullable(),
      bio: Text(400).nullable(),
      cuisineTags: z.array(Text(40)).max(5),
    }),
  },
  {
    method: "patch",
    path: "/cooks/:slug/identity",
    operationId: "updateCookIdentity",
    summary: "Update kitchen story, cuisine tags and portrait URL",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: CookIdentityBody,
    response: z.object({
      cook: z.object({
        id: Uuid,
        kitchenName: Text(100),
        slugHandle: Slug,
        photoUrl: Url.nullable(),
        bio: Text(400).nullable(),
        cuisineTags: z.array(Text(40)).max(5),
      }),
    }),
  },
  {
    method: "post",
    path: "/cooks/:slug/identity/photo",
    operationId: "uploadCookPortrait",
    summary: "Upload a kitchen / cook portrait; returns its public URL",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: PhotoUploadBody,
    bodyContentType: "multipart/form-data",
    response: z.object({ url: Url }),
  },
  {
    method: "patch",
    path: "/cooks/:slug/menu/:id",
    operationId: "updateCookMenuItem",
    summary: "Edit a menu item (price, availability, photo, schedule…)",
    tags: TAGS,
    access: "cook",
    params: SlugIdParams,
    body: MenuItemPatchBody,
    response: MenuItemRow,
  },
  {
    method: "delete",
    path: "/cooks/:slug/menu/:id",
    operationId: "deleteCookMenuItem",
    summary: "Permanently remove a menu item",
    tags: TAGS,
    access: "cook",
    params: SlugIdParams,
    response: DeletedResponse,
  },
  {
    method: "get",
    path: "/cooks/:slug/late-pending",
    operationId: "listCookLatePending",
    summary: "Late order requests awaiting the cook's decision",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    query: DateQuery,
    response: z.object({ cook: KitchenRef, serviceDate: IsoDate, orders: z.array(OrderRow).max(2000) }),
  },
  {
    method: "get",
    path: "/cooks/:slug/cancel-pending",
    operationId: "listCookCancelPending",
    summary: "Customer cancel requests awaiting the cook's decision",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    query: DateQuery,
    response: z.object({
      cookSlug: Slug,
      serviceDate: IsoDate,
      orders: z
        .array(
          z.object({
            publicId: z.string().max(20),
            itemName: Text(100),
            qty: Count,
            customerMobile: MobileOut,
            status: OrderStatus,
            mealType: MealType,
            serviceDate: IsoDate,
            deliveryTargetAddress: Text(2000),
            deliveryNote: Text(200).nullable().optional(),
          }),
        )
        .max(2000),
    }),
  },
  {
    method: "post",
    path: "/cooks/:slug/cooking",
    operationId: "startCookingBatch",
    summary: "Move every PAID order for the meal to COOKING",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: KitchenBatchBody,
    response: KitchenStateLine.extend({ cooking: Count }),
  },
  {
    method: "post",
    path: "/cooks/:slug/pack",
    operationId: "packBatch",
    summary: "Move every COOKING order for the meal to PACKED",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: KitchenBatchBody,
    response: KitchenStateLine.extend({ packed: Count }),
  },
  {
    method: "post",
    path: "/cooks/:slug/dispatch",
    operationId: "dispatchBatch",
    summary: "Dispatch every PACKED delivery order for the meal (self or partner)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: KitchenBatchBody,
    response: KitchenStateLine.extend({
      dispatched: Count,
      partnerAssigned: Count,
      skippedPickup: Count,
    }),
  },
  {
    method: "get",
    path: "/cooks/:slug/tickets",
    operationId: "listCookTickets",
    summary: "Cook desk: customer concerns routed to this kitchen (owner=COOK)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    response: z.object({
      tickets: z
        .array(
          z.object({
            id: Id,
            category: TicketCategory,
            owner: z.literal("COOK"),
            status: TicketStatus,
            summary: Text(4000),
            source: Text(40),
            photoUrl: Url.nullable().optional(),
            createdAt: IsoDateTime,
            slaDueAt: IsoDateTime.nullable().optional(),
            order: z
              .object({
                id: Id,
                publicId: Text(20),
                status: OrderStatus,
                itemName: Text(100),
              })
              .nullable(),
          }),
        )
        .max(50),
    }),
  },
  {
    method: "post",
    path: "/cooks/:slug/tickets",
    operationId: "createCookTicket",
    summary: "Cook desk: report an issue (creates a support ticket, source COOK → platform)",
    tags: TAGS,
    access: "cook",
    params: SlugParams,
    body: CookTicketBody,
    response: z.object({
      ok: z.literal(true),
      ticketId: Id,
      status: TicketStatus,
      source: Text(40),
      owner: z.enum(["COOK", "PLATFORM"]),
    }),
  },
  {
    method: "post",
    path: "/orders/:publicId/cooking",
    operationId: "markOrderCooking",
    summary: "Move one order to COOKING",
    tags: TAGS,
    access: "cook",
    params: OrderParams,
    body: NoBody,
    response: OrderRow,
  },
  {
    method: "post",
    path: "/orders/:publicId/pack",
    operationId: "markOrderPacked",
    summary: "Move one order to PACKED",
    tags: TAGS,
    access: "cook",
    params: OrderParams,
    body: NoBody,
    response: OrderRow,
  },
  {
    method: "post",
    path: "/orders/:publicId/dispatch",
    operationId: "markOrderDispatched",
    summary: "Dispatch one order (self delivery or partner rider request)",
    tags: TAGS,
    access: "cook",
    params: OrderParams,
    body: NoBody,
    response: OrderRow,
  },
  {
    method: "post",
    path: "/orders/:publicId/cook-delivers",
    operationId: "cookDeliversAfterPartnerFailure",
    summary: "Partner delivery failed: cook delivers it instead (cancels the partner booking)",
    tags: TAGS,
    access: "cook",
    params: OrderParams,
    body: NoBody,
    response: OrderRow,
    errors: { 409: "Order is not in LOGISTICS_EXCEPTION" },
  },
  {
    method: "post",
    path: "/orders/:publicId/rider-assigned",
    operationId: "markOrderRiderAssigned",
    summary: "Legacy route; partner pickup state is controlled by carrier callbacks",
    tags: TAGS,
    access: "cook",
    params: OrderParams,
    body: NoBody,
    response: OrderRow,
    errors: { 409: "Partner pickup must be confirmed by the carrier" },
  },
  {
    method: "post",
    path: "/orders/:publicId/delivered",
    operationId: "markOrderDelivered",
    summary: "Mark one order delivered / picked up",
    tags: TAGS,
    access: "cook",
    params: OrderParams,
    body: NoBody,
    response: OrderRow,
  },
]);
