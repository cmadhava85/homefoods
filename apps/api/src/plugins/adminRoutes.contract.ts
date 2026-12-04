import { z } from "zod";
import {
  FEATURE_FLAG_DEFS,
  MAX_COOK_COMMISSION_BPS,
  MAX_PLATFORM_FEE_PAISE,
} from "@localmeals/domain";
import { defineOperations } from "../openapi/registry.js";
import {
  Count,
  Id,
  IdParam,
  IsoDate,
  MealType,
  Mobile,
  OrderPublicId,
  OrderStatus,
  Paise,
  PinCode,
  Slug,
  Spice,
  Text,
  Url,
  Uuid,
} from "../openapi/shared.js";
import {
  AdCampaign,
  AdStatus,
  Bps,
  AdType,
  BigId,
  ChannelEnum,
  CookProfileRow,
  JsonObject,
  OnboardingStatus,
  OrderRow,
  PaiseTotal,
  SettlementRow,
  StoredMobile,
  SupportTicketRow,
  TicketCategory,
  TicketStatus,
  Timestamp,
} from "./adminShared.contract.js";

// ---- Requests ----

export const AdminOrdersQuery = z.object({
  mobile: Mobile.optional().describe("Customer or payer mobile"),
  cookSlug: Slug.optional().describe("Kitchen slug"),
  serviceDate: IsoDate.optional().describe("YYYY-MM-DD"),
  status: OrderStatus.optional().describe("Order status"),
  limit: z.coerce.number().int().min(1).max(100).optional().describe("Max rows (default 40)"),
  beforeId: z.coerce.number().int().min(1).max(2_147_483_647).optional().describe("Cursor from nextBeforeId"),
});
export const AdminCooksQuery = z.object({
  status: z
    .enum(["DRAFT", "DOCS_SUBMITTED", "GATEWAY_KYC_PENDING", "LIVE", "REJECTED", "SUSPENDED"])
    .optional()
    .describe("Onboarding status (SUSPENDED = LIVE but paused)"),
  pin: z.string().length(6).regex(/^\d{6}$/).optional().describe("Kitchen or served-area PIN"),
  q: z.string().max(80).optional().describe("Kitchen name, slug or mobile contains"),
});
export const AdminAuditQuery = z.object({
  entityType: z.string().max(40).optional(),
  entityId: z.string().max(80).optional(),
  actor: z.string().max(80).optional(),
  action: z.string().max(80).optional(),
  beforeId: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export const AdminOutboxQuery = z.object({
  staleMinutes: z.coerce.number().int().min(1).max(1440).optional().describe("Unsent for at least this long (default 10)"),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export const AdminAreaBody = z
  .object({
    name: z.string().trim().min(2).max(80).describe("Neighbourhood name customers type, e.g. Nanmangalam"),
    pinCode: PinCode,
  })
  .describe("Add a neighbourhood name missing from the India Post directory");
export const AdminAttentionQuery = z.object({
  limit: z.coerce.number().int().min(1).max(80).optional().describe("Max rows (default 40)"),
});
export const AdminOrderKeyParams = z.object({
  publicId: z
    .string()
    .min(1)
    .max(160)
    .describe("Order publicId (LM-…), checkoutId (CHK-…), traceId (trc_…) or gateway txn id"),
});
export const AdminIdParams = z.object({ id: IdParam });
export const AdminCookIdParams = z.object({ id: Uuid.describe("Cook id") });
export const AdminOrderPublicIdParams = z.object({ publicId: OrderPublicId });
const OpsReason = z.string().trim().min(3).max(300).describe("Why (kept in the audit log)");
export const AdminOrderDeliveryBody = z
  .object({
    deliveryTargetAddress: z.string().max(300).optional().describe("Corrected address text (same area)"),
    deliveryNote: z.string().max(200).nullable().optional(),
    reason: OpsReason,
  })
  .describe("Fix an open order's delivery text / note; fees and area are unchanged");
export const AdminMenuAvailabilityBody = z
  .object({ available: z.boolean(), reason: OpsReason })
  .describe("Take a plate off sale or put it back");
export const AdminApproveCookBody = z
  .object({
    fssaiChecked: z
      .boolean()
      .optional()
      .describe("Admin confirms the FSSAI registration was checked (required unless already recorded)"),
  })
  .describe("Approval confirmation");
const AdminReason = z.string().min(5).max(500).describe("Why — recorded in the admin log");
export const AdminCookStatusBody = z
  .object({
    action: z
      .enum(["REJECT", "SUSPEND", "REINSTATE", "REOPEN"])
      .describe("REJECT application · SUSPEND / REINSTATE a LIVE kitchen · REOPEN a rejected application"),
    reason: AdminReason.describe("Shared with the cook on WhatsApp and recorded in the admin log"),
  })
  .describe("Change a kitchen's status");
export const AdminCookProfileBody = z
  .object({
    kitchenName: z.string().min(3).max(100).optional(),
    mobileNumber: z
      .string()
      .min(10)
      .max(16)
      .optional()
      .describe("New kitchen WhatsApp / login number (old number is signed out)"),
    pinCode: z.string().length(6).regex(/^\d{6}$/).optional().describe("Kitchen PIN"),
    areaName: z.string().max(80).nullable().optional().describe("Neighbourhood customers search for"),
    serviceAreas: z
      .string()
      .max(600)
      .nullable()
      .optional()
      .describe("Other areas served, comma-separated names and/or PINs; empty clears"),
    clearLocation: z.boolean().optional().describe("Remove the kitchen GPS so the cook re-saves it"),
    reason: AdminReason,
  })
  .describe("Correct a kitchen's enrollment details");
export const AdminTicketPatchBody = z
  .object({
    category: TicketCategory.optional(),
    status: TicketStatus.optional(),
    owner: z.enum(["COOK", "PLATFORM"]).optional(),
  })
  .describe("Fields to change (at least one)");
export const AdminPayoutDetailsBody = z
  .object({
    payoutUpiId: z.string().max(80).nullable().optional().describe("UPI VPA"),
    payoutAccountNote: z.string().max(2000).nullable().optional().describe("Bank / IFSC / payee note"),
    payoutBeneficiaryRef: z.string().max(80).nullable().optional().describe("Razorpay Route account (acc_…)"),
    pickupLandmark: z.string().max(2000).nullable().optional().describe("Pickup area landmark"),
    pickupEnabled: z.boolean().optional(),
    deliveryType: z.enum(["SELF", "PARTNER"]).optional(),
  })
  .describe("Cook payout / pickup details");
export const AdminSettlementsQuery = z.object({
  filter: z.enum(["open", "all"]).optional().describe("open (default) | all"),
});
export const AdminManualPayBody = z
  .object({
    utr: z.string().min(4).max(80).describe("UTR / UPI reference"),
    note: z.string().max(2000).optional(),
  })
  .describe("Mark a settlement paid outside Route");
export const AdminManualPayBulkBody = z
  .object({
    ids: z.array(Id).min(1).max(100).describe("Settlement ids paid in this batch"),
    utr: z.string().min(4).max(80).describe("Shared UTR / bank batch reference"),
    note: z.string().max(2000).optional(),
  })
  .describe("Mark several settlements paid with one reference");
export const AdminManualPayBulkResult = z
  .object({
    results: z
      .array(
        z.object({
          id: Id,
          ok: z.boolean(),
          error: z.string().max(200).optional(),
        }),
      )
      .max(100),
    paidCount: Count,
  })
  .describe("Per-settlement outcome of a bulk mark-paid");
export const AdminTurnoverQuery = z.object({
  period: z.enum(["week", "month", "year", "custom"]).default("month"),
  from: IsoDate.optional().describe("custom period start"),
  to: IsoDate.optional().describe("custom period end"),
  cookId: Uuid.optional(),
});
const FeatureFlagKeyEnum = z.enum(
  FEATURE_FLAG_DEFS.map((d) => d.key) as [
    (typeof FEATURE_FLAG_DEFS)[number]["key"],
    ...(typeof FEATURE_FLAG_DEFS)[number]["key"][],
  ],
);
export const AdminFeatureKeyParams = z.object({
  key: FeatureFlagKeyEnum.describe("Feature flag key"),
});
export const AdminFeatureBody = z.object({ enabled: z.boolean() }).describe("Toggle a feature flag");
export const AdminPricingBody = z
  .object({
    platformFeePaise: z.number().int().min(0).max(MAX_PLATFORM_FEE_PAISE).optional().describe("Customer fee per checkout"),
    cookCommissionBps: z
      .number()
      .int()
      .min(0)
      .max(MAX_COOK_COMMISSION_BPS)
      .optional()
      .describe("Default cook commission on food (basis points)"),
  })
  .refine((b) => b.platformFeePaise !== undefined || b.cookCommissionBps !== undefined, {
    message: "platformFeePaise or cookCommissionBps required",
  })
  .describe("Platform pricing (at least one field)");
export const AdminSessionPolicyBody = z
  .object({
    customerHours: z.number().int().min(1).max(168).optional().describe("Customer JWT / cookie lifetime in hours"),
    cookHours: z.number().int().min(1).max(168).optional().describe("Cook desk JWT / cookie lifetime in hours"),
    adminHours: z.number().int().min(1).max(168).optional().describe("Admin JWT / cookie lifetime in hours"),
  })
  .refine(
    (b) => b.customerHours !== undefined || b.cookHours !== undefined || b.adminHours !== undefined,
    { message: "customerHours, cookHours, or adminHours required" },
  )
  .describe("Session lifetimes by role (at least one field)");
export const AdminCookCommissionBody = z
  .object({
    commissionBps: z
      .number()
      .int()
      .min(0)
      .max(MAX_COOK_COMMISSION_BPS)
      .nullable()
      .describe("Override in basis points; null = use platform default"),
  })
  .describe("Per-cook commission override");
export const AdminAdsQuery = z.object({
  pin: PinCode.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export const AdminAdUpsertBody = z
  .object({
    id: Id.optional().describe("Existing campaign id (update)"),
    type: AdType,
    status: AdStatus,
    pinCode: PinCode,
    cookId: Uuid.nullable().optional(),
    title: z.string().trim().min(2).max(120),
    body: z.string().max(500).nullable().optional(),
    ctaUrl: Url.nullable().optional(),
    imageUrl: Url.nullable().optional(),
    priority: z.number().int().min(0).max(100).optional(),
    startsAt: z.string().max(40).datetime().nullable().optional(),
    endsAt: z.string().max(40).datetime().nullable().optional(),
  })
  .refine(
    (campaign) =>
      campaign.startsAt == null ||
      campaign.endsAt == null ||
      new Date(campaign.endsAt).getTime() > new Date(campaign.startsAt).getTime(),
    { message: "endsAt must be after startsAt" },
  )
  .describe("Create or update an ad campaign");
export const AdminAdStatusBody = z.object({ status: AdStatus }).describe("New campaign status");

// ---- Responses ----

const OrderListRow = z.object({
  id: Id,
  publicId: Text(20),
  checkoutId: Text(20).nullable(),
  status: OrderStatus,
  customerMobile: StoredMobile,
  payerMobile: StoredMobile.nullable(),
  serviceDate: IsoDate,
  mealType: MealType,
  itemName: Text(100),
  qty: Count,
  totalPaise: Paise,
  settlementHold: z.boolean(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  kitchenName: Text(100).nullable(),
  cookSlug: Text(50).nullable(),
});

const TicketCook = z.object({
  id: Uuid,
  kitchenName: Text(100),
  slugHandle: Text(50),
  mobileNumber: StoredMobile,
  isActive: z.boolean(),
  onboardingStatus: OnboardingStatus,
});

const OutboxSummary = z.object({
  id: BigId,
  eventName: Text(100),
  attempts: Count,
  lastError: Text(4000).nullable(),
  processedAt: Timestamp.nullable(),
  createdAt: Timestamp,
  status: z.enum(["pending", "failed", "ok"]),
  publicId: Text(40).nullable(),
  checkoutId: Text(20).nullable(),
  traceId: Text(40).nullable(),
});

const SupportBundle = z
  .object({
    matchedBy: z.enum(["publicId", "checkoutId", "traceId", "gatewayTxnId"]),
    order: z.object({
      id: Id,
      publicId: Text(20),
      checkoutId: Text(20).nullable(),
      traceId: Text(40),
      status: OrderStatus,
      customerMobile: StoredMobile,
      payerMobile: StoredMobile.nullable(),
      mealType: MealType,
      serviceDate: IsoDate,
      itemName: Text(100),
      qty: Count,
      spice: Spice,
      foodPaise: Paise,
      foodDiscountPaise: Paise,
      deliveryPaise: Paise,
      platformFeePaise: Paise,
      totalPaise: Paise,
      gatewayTxnId: Text(100).nullable(),
      channel: ChannelEnum,
      fulfillmentMode: Text(16),
      deliveryTargetAddress: Text(2000),
      settlementHold: z.boolean(),
      createdAt: Timestamp,
      updatedAt: Timestamp,
    }),
    cook: z
      .object({ id: Uuid, kitchenName: Text(100), slugHandle: Text(50), mobileNumber: StoredMobile })
      .nullable(),
    checkout: z
      .object({
        checkoutId: Text(20),
        lines: z
          .array(
            z.object({
              id: Id,
              publicId: Text(20),
              status: OrderStatus,
              serviceDate: IsoDate,
              mealType: MealType,
              itemName: Text(100),
              qty: Count,
              totalPaise: Paise,
              traceId: Text(40),
            }),
          )
          .max(31),
      })
      .nullable(),
    payments: z
      .array(
        z.object({
          id: Id,
          orderId: Id,
          kind: z.enum(["CHARGE", "REFUND"]),
          status: Text(32),
          amountPaise: Paise,
          gatewayTxnId: Text(100).nullable(),
          createdAt: Timestamp,
        }),
      )
      .max(500),
    outbox: z.array(OutboxSummary).max(40),
    cloudLogging: z.object({
      byTraceId: Text(200),
      byPublicId: Text(200),
      byCheckoutId: Text(200).nullable(),
    }),
    activity: z
      .array(
        z.object({
          source: z.enum(["ledger", "payment", "admin", "outbox"]),
          id: Text(40),
          at: Timestamp,
          orderId: Id.nullable(),
          eventName: Text(200),
          channel: Text(40),
          actor: Text(80).nullable(),
          payload: JsonObject.nullable(),
        }),
      )
      .max(5000),
  })
  .describe("Ops support bundle");

const AdminSettlementRow = z.object({
  id: Id,
  businessDate: IsoDate,
  cookId: Uuid,
  kitchenName: Text(100),
  cookSlug: Text(50).nullable(),
  cookMobile: StoredMobile.nullable(),
  payoutUpiId: Text(80).nullable(),
  payoutAccountNote: Text(2000).nullable(),
  payoutBeneficiaryRef: Text(80).nullable(),
  grossPaise: PaiseTotal,
  feesPaise: PaiseTotal,
  clawbackPaise: PaiseTotal,
  pendingClawbackPaise: PaiseTotal,
  netPaise: PaiseTotal,
  paidPaise: PaiseTotal.describe("Already paid outside Route"),
  duePaise: PaiseTotal.describe("Still owed: netPaise − paidPaise"),
  orderCount: Count,
  status: Text(32),
  gatewayBatchId: Text(100).nullable(),
  manualPaidAt: Timestamp.nullable(),
  manualUtr: Text(80).nullable(),
  manualNote: Text(2000).nullable(),
  needsManualPay: z.boolean(),
  ageDays: Count,
  overdue: z.boolean(),
  createdAt: Timestamp,
});

/** runEodSettlement result (also returned by POST /internal/settlements/eod). */
export const EodSettlementResult = z
  .object({
    businessDate: IsoDate,
    batches: z.array(SettlementRow).max(5000),
    skipped: z
      .array(
        z.object({
          cookId: Uuid,
          businessDate: IsoDate.optional(),
          settlementId: Id.optional(),
          reason: z.enum(["zero_net", "already_claimed", "missing_manual_payout_details", "transfer_failed"]),
          error: Text(2000).optional(),
        }),
      )
      .max(5000),
    orderCount: Count,
  })
  .describe("EOD settlement run");

const TurnoverCount = z.number().int().min(0).max(100_000_000);
const TurnoverReport = z
  .object({
    range: z.object({
      from: IsoDate,
      to: IsoDate,
      period: z.enum(["week", "month", "year", "custom"]),
      label: Text(100),
    }),
    purpose: Text(500),
    definitions: z.object({
      foodGmvPaise: Text(300),
      platformFeePaise: Text(300),
      settledNetPaise: Text(300),
      commissionPaise: Text(300),
      gmvStatuses: z.array(OrderStatus).max(20),
    }),
    platform: z.object({
      foodGmvPaise: PaiseTotal,
      deliveryPaise: PaiseTotal,
      platformFeePaise: PaiseTotal,
      customerChargePaise: PaiseTotal,
      plates: TurnoverCount,
      orderCount: TurnoverCount,
      refundedFoodPaise: PaiseTotal,
      settledNetPaise: PaiseTotal,
      commissionPaise: PaiseTotal,
      cookCountWithVolume: TurnoverCount,
    }),
    liveCookCount: TurnoverCount,
    cooks: z
      .array(
        z.object({
          cookId: Uuid,
          kitchenName: Text(100),
          slugHandle: Text(50),
          onboardingStatus: Text(32),
          isActive: z.boolean(),
          pinCode: Text(6).nullable(),
          payoutBeneficiaryRef: Text(80).nullable(),
          payoutUpiId: Text(80).nullable(),
          foodGmvPaise: PaiseTotal,
          deliveryPaise: PaiseTotal,
          platformFeePaise: PaiseTotal,
          customerChargePaise: PaiseTotal,
          plates: TurnoverCount,
          orderCount: TurnoverCount,
          deliveredOrderCount: TurnoverCount,
          heldOrderCount: TurnoverCount,
          refundedFoodPaise: PaiseTotal,
          refundedOrderCount: TurnoverCount,
          settledNetPaise: PaiseTotal,
          commissionPaise: PaiseTotal,
          settledOrderCount: TurnoverCount,
          manualPaidPaise: PaiseTotal,
          transferCompletedPaise: PaiseTotal,
        }),
      )
      .max(10_000),
  })
  .describe("Turnover report");

const FeatureFlags = z
  .object({
    flags: z
      .array(
        z.object({
          key: Text(64),
          label: Text(120),
          description: Text(2000),
          enabled: z.boolean(),
          updatedAt: Timestamp.nullable(),
          updatedBy: Text(80).nullable(),
        }),
      )
      .max(100),
  })
  .describe("Feature flags (admin view)");

const Pricing = z
  .object({
    platformFeePaise: Paise,
    cookCommissionBps: Bps,
    maxPlatformFeePaise: Paise,
    maxCookCommissionBps: Bps,
    updatedAt: Timestamp.nullable(),
    updatedBy: Text(80).nullable(),
  })
  .describe("Platform fee + default cook commission");

const SessionPolicy = z
  .object({
    customerHours: z.number().int().min(1).max(168),
    cookHours: z.number().int().min(1).max(168),
    adminHours: z.number().int().min(1).max(168),
    minHours: z.number().int().min(1).max(168),
    maxHours: z.number().int().min(1).max(168),
    updatedAt: Timestamp.nullable(),
    updatedBy: Text(80).nullable(),
  })
  .describe("JWT / lm_session lifetimes by role (hours)");

const Tags = ["Admin"];

export const adminOperations = defineOperations([
  {
    method: "get",
    path: "/admin/tickets",
    operationId: "adminListTickets",
    summary: "List support tickets (newest first)",
    tags: Tags,
    access: "admin",
    response: z
      .array(
        SupportTicketRow.extend({
          orderStatus: OrderStatus.nullable().describe("Linked order status (fault choice only when DELIVERED)"),
        }),
      )
      .max(100_000),
  },
  {
    method: "get",
    path: "/admin/orders",
    operationId: "adminSearchOrders",
    summary: "Browse / filter orders by mobile, kitchen, service date, status",
    tags: Tags,
    access: "admin",
    query: AdminOrdersQuery,
    response: z.object({
      count: Count,
      orders: z.array(OrderListRow).max(100),
      nextBeforeId: z.number().int().min(1).max(2_147_483_647).nullable().describe("Pass as beforeId for the next page"),
    }),
    errors: { 404: "Kitchen not found" },
  },
  {
    method: "get",
    path: "/admin/orders-attention",
    operationId: "adminListAttentionOrders",
    summary: "Ops queue: cancel asks, stuck payments, logistics exceptions",
    tags: Tags,
    access: "admin",
    query: AdminAttentionQuery,
    response: z.object({
      count: Count,
      orders: z.array(OrderListRow.extend({ reason: Text(60) })).max(80),
    }),
  },
  {
    method: "get",
    path: "/admin/orders/:publicId",
    operationId: "adminGetOrderSupportBundle",
    summary: "Order + payments + outbox + activity timeline (key: publicId, checkoutId, traceId or gateway txn id)",
    tags: Tags,
    access: "admin",
    params: AdminOrderKeyParams,
    response: SupportBundle,
  },
  {
    method: "post",
    path: "/admin/orders/:publicId/reconcile-payment",
    operationId: "adminReconcilePayment",
    summary:
      "Pull Payment Link / UPI QR status from Razorpay and mark paid if captured (missed webhook recovery)",
    tags: Tags,
    access: "admin",
    params: AdminOrderKeyParams,
    body: z.object({}).describe("No body fields"),
    response: z
      .object({
        ok: z.boolean(),
        pending: z.boolean().optional(),
        status: Text(40).optional(),
        linkStatus: Text(40).nullable().optional(),
        checkoutId: Text(20).nullable().optional(),
        publicId: Text(40).optional(),
        error: Text(200).optional(),
        message: Text(500).optional(),
      })
      .describe("Gateway confirm result"),
    errors: {
      404: "Order not found",
      409: "Amount mismatch / missing",
      503: "Verification unavailable",
    },
  },
  {
    method: "get",
    path: "/admin/tickets/:id",
    operationId: "adminGetTicket",
    summary: "Support ticket with its order and kitchen",
    tags: Tags,
    access: "admin",
    params: AdminIdParams,
    response: SupportTicketRow.extend({
      order: OrderRow.nullable(),
      cook: TicketCook.nullable(),
    }),
  },
  {
    method: "patch",
    path: "/admin/tickets/:id",
    operationId: "adminUpdateTicket",
    summary: "Change ticket category / status",
    tags: Tags,
    access: "admin",
    params: AdminIdParams,
    body: AdminTicketPatchBody,
    response: SupportTicketRow,
  },
  {
    method: "post",
    path: "/admin/cooks/:id/payout-details",
    operationId: "adminSetCookPayoutDetails",
    summary: "Set manual UPI / bank details, Route account, pickup options for a cook",
    tags: Tags,
    access: "admin",
    params: AdminCookIdParams,
    body: AdminPayoutDetailsBody,
    response: CookProfileRow,
  },
  {
    method: "get",
    path: "/admin/settlements",
    operationId: "adminListSettlements",
    summary: "Settlements needing manual pay (open) or full history (all)",
    tags: Tags,
    access: "admin",
    query: AdminSettlementsQuery,
    response: z.array(AdminSettlementRow).max(200),
  },
  {
    method: "post",
    path: "/admin/settlements/:id/manual-pay",
    operationId: "adminMarkSettlementPaid",
    summary: "Mark a settlement paid via UPI / bank (records UTR, notifies cook)",
    tags: Tags,
    access: "admin",
    params: AdminIdParams,
    body: AdminManualPayBody,
    response: SettlementRow,
  },
  {
    method: "post",
    path: "/admin/settlements/manual-pay-bulk",
    operationId: "adminMarkSettlementsPaidBulk",
    summary: "Mark several settlements paid with one UTR / bank batch reference",
    tags: Tags,
    access: "admin",
    body: AdminManualPayBulkBody,
    response: AdminManualPayBulkResult,
  },
  {
    method: "post",
    path: "/admin/settlements/run-eod",
    operationId: "adminRunEodSettlement",
    summary: "Run end-of-day settlement now (today's business date)",
    tags: Tags,
    access: "admin",
    body: z.object({}).describe("No body fields"),
    response: EodSettlementResult,
  },
  {
    method: "post",
    path: "/admin/outbox/:id/retry",
    operationId: "adminRetryOutbox",
    summary: "Re-queue a parked or flag-skipped outbox row and wake push workers",
    tags: Tags,
    access: "admin",
    params: AdminIdParams,
    body: z.object({}).describe("No body fields"),
    response: z.object({
      ok: z.literal(true),
      id: Id,
      eventName: Text(120),
    }),
    errors: { 400: "Invalid outbox id", 404: "Outbox row not found" },
  },
  {
    method: "get",
    path: "/admin/audit",
    operationId: "adminAuditLog",
    summary: "Admin action log (who changed what), newest first",
    tags: Tags,
    access: "admin",
    query: AdminAuditQuery,
    response: z.object({
      entries: z
        .array(
          z.object({
            id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
            actor: z.string().max(80),
            action: z.string().max(80),
            entityType: z.string().max(40),
            entityId: z.string().max(80),
            reason: z.string().max(5000).nullable(),
            payload: z.string().max(5000).nullable().describe("JSON text (before / after values)"),
            createdAt: z.string().max(40),
          }),
        )
        .max(200),
      nextBeforeId: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable(),
    }),
  },
  {
    method: "get",
    path: "/admin/outbox",
    operationId: "adminStuckOutbox",
    summary: "Notifications that failed or are stuck (retry with POST /admin/outbox/:id/retry)",
    tags: Tags,
    access: "admin",
    query: AdminOutboxQuery,
    response: z.object({
      items: z
        .array(
          z.object({
            id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
            eventName: z.string().max(100),
            attempts: z.number().int().min(0).max(1000),
            lastError: z.string().max(300).nullable(),
            publicId: z.string().max(40).nullable(),
            ageMinutes: z.number().int().min(0).max(10_000_000),
          }),
        )
        .max(200),
    }),
  },
  {
    method: "post",
    path: "/admin/areas",
    operationId: "adminAddArea",
    summary: "Add a neighbourhood name → PIN to the area search directory",
    tags: Tags,
    access: "admin",
    body: AdminAreaBody,
    response: z.object({
      name: z.string().max(80),
      pinCode: z.string().max(6),
      added: z.boolean().describe("False when the name already existed for that PIN"),
    }),
  },
  {
    method: "get",
    path: "/admin/me",
    operationId: "adminMe",
    summary: "Signed-in admin's ops role scopes (OWNER, SUPPORT, FINANCE, PLATFORM)",
    tags: Tags,
    access: "admin",
    response: z.object({
      mobile: z.string().max(16),
      scopes: z.array(z.enum(["OWNER", "SUPPORT", "FINANCE", "PLATFORM"])).max(4),
    }),
  },
  {
    method: "get",
    path: "/admin/cooks",
    operationId: "adminListCooks",
    summary: "Kitchens (pending applications first), optionally filtered",
    tags: Tags,
    access: "admin",
    query: AdminCooksQuery,
    response: z.array(CookProfileRow).max(100_000),
  },
  {
    method: "post",
    path: "/admin/cooks/:id/approve",
    operationId: "adminApproveCook",
    summary: "Approve a kitchen LIVE (requires FSSAI + payout details and a recorded FSSAI check); WhatsApps the cook",
    tags: Tags,
    access: "admin",
    params: AdminCookIdParams,
    body: AdminApproveCookBody,
    response: CookProfileRow,
  },
  {
    method: "post",
    path: "/admin/cooks/:id/status",
    operationId: "adminSetCookStatus",
    summary: "Reject, suspend, reinstate or reopen a kitchen (reason required; WhatsApps the cook)",
    tags: Tags,
    access: "admin",
    params: AdminCookIdParams,
    body: AdminCookStatusBody,
    response: CookProfileRow,
    errors: { 404: "Cook not found", 409: "Action not allowed in the current status" },
  },
  {
    method: "patch",
    path: "/admin/cooks/:id",
    operationId: "adminUpdateCookProfile",
    summary: "Correct kitchen name, PIN, area name, served areas or clear GPS (audited)",
    tags: Tags,
    access: "admin",
    params: AdminCookIdParams,
    body: AdminCookProfileBody,
    response: CookProfileRow,
    errors: { 404: "Cook not found" },
  },
  {
    method: "patch",
    path: "/admin/orders/:publicId/delivery",
    operationId: "adminCorrectOrderDelivery",
    summary: "Correct an open order's delivery address text or note (audited; cook alerted)",
    tags: Tags,
    access: "admin",
    params: AdminOrderPublicIdParams,
    body: AdminOrderDeliveryBody,
    response: z.object({
      publicId: z.string().max(40),
      deliveryTargetAddress: Text(2000),
      deliveryNote: Text(200).nullable(),
      changed: z.boolean(),
    }),
    errors: { 404: "Order not found", 409: "Order already finished" },
  },
  {
    method: "get",
    path: "/admin/cooks/:id/menus",
    operationId: "adminListCookMenus",
    summary: "A kitchen's current and weekly plates, including ones taken off sale",
    tags: Tags,
    access: "admin",
    params: AdminCookIdParams,
    response: z.object({
      menus: z
        .array(
          z.object({
            id: Id,
            itemName: Text(100),
            serviceDate: IsoDate.nullable(),
            dayOfWeek: z.number().int().min(0).max(6).nullable(),
            mealType: MealType,
            pricePaise: Paise,
            isAvailable: z.boolean(),
          }),
        )
        .max(200),
    }),
  },
  {
    method: "post",
    path: "/admin/menus/:id/availability",
    operationId: "adminSetMenuAvailability",
    summary: "Take a plate off sale (or restore it); cook is told on WhatsApp",
    tags: Tags,
    access: "admin",
    params: AdminIdParams,
    body: AdminMenuAvailabilityBody,
    response: z.object({ id: Id, itemName: Text(100), isAvailable: z.boolean() }),
    errors: { 404: "Plate not found" },
  },
  {
    method: "get",
    path: "/admin/analytics/turnover",
    operationId: "adminGetTurnoverReport",
    summary: "Route / RBI turnover report for week, month, year or custom range",
    tags: Tags,
    access: "admin",
    query: AdminTurnoverQuery,
    response: TurnoverReport,
  },
  {
    method: "get",
    path: "/admin/features",
    operationId: "adminListFeatureFlags",
    summary: "Platform feature flags with labels and audit info",
    tags: Tags,
    access: "admin",
    response: FeatureFlags,
  },
  {
    method: "patch",
    path: "/admin/features/:key",
    operationId: "adminSetFeatureFlag",
    summary: "Turn a platform feature flag on or off",
    tags: Tags,
    access: "admin",
    params: AdminFeatureKeyParams,
    body: AdminFeatureBody,
    response: FeatureFlags,
  },
  {
    method: "get",
    path: "/admin/pricing",
    operationId: "adminGetPricing",
    summary: "Platform fee and default cook commission",
    tags: Tags,
    access: "admin",
    response: Pricing,
  },
  {
    method: "patch",
    path: "/admin/pricing",
    operationId: "adminSetPricing",
    summary: "Change platform fee and/or default cook commission (applies to new orders only)",
    tags: Tags,
    access: "admin",
    body: AdminPricingBody,
    response: Pricing,
  },
  {
    method: "get",
    path: "/admin/session-policy",
    operationId: "adminGetSessionPolicy",
    summary: "JWT / cookie lifetimes for customer, cook, and admin sessions",
    tags: Tags,
    access: "admin",
    response: SessionPolicy,
  },
  {
    method: "patch",
    path: "/admin/session-policy",
    operationId: "adminSetSessionPolicy",
    summary: "Change session lifetimes by role (applies to newly issued tokens only)",
    tags: Tags,
    access: "admin",
    body: AdminSessionPolicyBody,
    response: SessionPolicy,
  },
  {
    method: "post",
    path: "/admin/cooks/:id/commission",
    operationId: "adminSetCookCommission",
    summary: "Set or clear a per-cook commission override (applies to new orders only)",
    tags: Tags,
    access: "admin",
    params: AdminCookIdParams,
    body: AdminCookCommissionBody,
    response: CookProfileRow,
    errors: { 404: "Cook not found" },
  },
  {
    method: "get",
    path: "/admin/ads",
    operationId: "adminListAdCampaigns",
    summary: "Ad campaigns (optionally for one area code)",
    tags: Tags,
    access: "admin",
    query: AdminAdsQuery,
    response: z.object({ adsEnabled: z.boolean(), campaigns: z.array(AdCampaign).max(100) }),
  },
  {
    method: "post",
    path: "/admin/ads",
    operationId: "adminUpsertAdCampaign",
    summary: "Create or update an ad campaign",
    tags: Tags,
    access: "admin",
    body: AdminAdUpsertBody,
    response: z.object({ campaign: AdCampaign }),
    errors: { 404: "Campaign not found" },
  },
  {
    method: "patch",
    path: "/admin/ads/:id/status",
    operationId: "adminSetAdCampaignStatus",
    summary: "Change an ad campaign's status",
    tags: Tags,
    access: "admin",
    params: AdminIdParams,
    body: AdminAdStatusBody,
    response: z.object({ campaign: AdCampaign }),
  },
]);
