import { and, eq, inArray, sql } from "drizzle-orm";
import {
  adminActionLog,
  cookLedger,
  cookProfiles,
  orders,
  payments,
  settlements,
  supportTickets,
  type Db,
} from "@localmeals/db";
import { enqueueOutbox } from "./outboxEnqueue.js";
import {
  assertTransition,
  cookPayoutAfterRefund,
  DomainError,
  isFeatureEnabled,
  isLikelyUpiVpa,
  refundAmountPaise,
  refundLiabilityChoosable,
  ticketOwnerFor,
  type OrderState,
  type RefundLiability,
  type TicketOwner,
} from "@localmeals/domain";
import {
  getPaymentProvider,
  getWhatsAppProvider,
  isMockPaymentRef,
  isMockPayments,
} from "@localmeals/adapters";
import { pauseCook } from "./cookOps.js";
import { currentRequestActor } from "../http/requestActor.js";
import { getFeatureFlags } from "./featureFlags.js";

export async function listTickets(db: Db) {
  const rows = await db.query.supportTickets.findMany({
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  });
  const orderIds = [...new Set(rows.map((r) => r.orderId).filter((id): id is number => id != null))];
  const statusRows = orderIds.length
    ? await db.select({ id: orders.id, status: orders.status }).from(orders).where(inArray(orders.id, orderIds))
    : [];
  const statusById = new Map(statusRows.map((o) => [o.id, o.status]));
  const now = Date.now();
  // OPEN tickets past SLA first, then newest.
  return rows.map((r) => ({
    ...r,
    orderStatus: r.orderId != null ? (statusById.get(r.orderId) ?? null) : null,
  })).sort((a, b) => {
    const aBreached =
      a.status === "OPEN" && a.slaDueAt != null && a.slaDueAt.getTime() < now ? 1 : 0;
    const bBreached =
      b.status === "OPEN" && b.slaDueAt != null && b.slaDueAt.getTime() < now ? 1 : 0;
    if (aBreached !== bBreached) return bBreached - aBreached;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });
}

export async function getTicket(db: Db, id: number) {
  const ticket = await db.query.supportTickets.findFirst({
    where: (t, { eq: e }) => e(t.id, id),
  });
  if (!ticket) return null;
  const order = ticket.orderId
    ? await db.query.orders.findFirst({
        where: (t, { eq: e }) => e(t.id, ticket.orderId!),
      })
    : null;
  const cook = ticket.cookId
    ? await db.query.cookProfiles.findFirst({
        where: (t, { eq: e }) => e(t.id, ticket.cookId!),
        columns: {
          id: true,
          kitchenName: true,
          slugHandle: true,
          mobileNumber: true,
          isActive: true,
          onboardingStatus: true,
        },
      })
    : null;
  return { ...ticket, order, cook };
}

/** Persist an admin/ops audit row (actor from ALS, or explicit job caller). */
export async function logAdmin(
  db: Db,
  action: string,
  entityType: string,
  entityId: string,
  reason?: string,
  payload?: object,
  actor?: string,
) {
  const who = (actor ?? currentRequestActor() ?? "owner").slice(0, 40);
  await db.insert(adminActionLog).values({
    actor: who,
    action,
    entityType,
    entityId,
    reason,
    payload,
  });
}

/** Public wrapper for route-level admin audit rows (EOD, outbox retry, …). */
export async function logAdminAction(
  db: Db,
  action: string,
  entityType: string,
  entityId: string,
  reason?: string,
  payload?: object,
  actor?: string,
) {
  return logAdmin(db, action, entityType, entityId, reason, payload, actor);
}

export async function holdSettlement(db: Db, orderId: number, reason: string) {
  const [updated] = await db
    .update(orders)
    .set({ settlementHold: true, updatedAt: new Date() })
    .where(eq(orders.id, orderId))
    .returning();
  await logAdmin(db, "HOLD_SETTLEMENT", "order", String(orderId), reason);
  return updated;
}

/** Week cart: CHARGE often sits on the first day-line; siblings share gatewayTxnId. */
async function resolveChargePayment(db: Db, order: typeof orders.$inferSelect) {
  const onOrder = await db.query.payments.findFirst({
    where: (t, { eq: e, and: a }) => a(e(t.orderId, order.id), e(t.kind, "CHARGE")),
  });
  if (onOrder) return onOrder;

  if (order.gatewayTxnId) {
    const byTxn = await db.query.payments.findFirst({
      where: (t, { eq: e, and: a }) =>
        a(e(t.gatewayTxnId, order.gatewayTxnId!), e(t.kind, "CHARGE")),
    });
    if (byTxn) return byTxn;
  }

  if (order.checkoutId) {
    const siblings = await db.query.orders.findMany({
      where: (t, { eq: e }) => e(t.checkoutId, order.checkoutId!),
      columns: { id: true },
    });
    for (const sib of siblings) {
      const row = await db.query.payments.findFirst({
        where: (t, { eq: e, and: a }) => a(e(t.orderId, sib.id), e(t.kind, "CHARGE")),
      });
      if (row) return row;
    }
  }
  return null;
}

export async function refundOrderByPublicId(
  db: Db,
  publicId: string,
  input: {
    mode: "FULL" | "FOOD_ONLY";
    reason: string;
    ticketId?: number;
    liability?: RefundLiability;
  },
) {
  const order = await db.query.orders.findFirst({
    where: (t, { eq: e }) => e(t.publicId, publicId),
  });
  if (!order) throw new Error("Order not found");
  return refundOrder(db, { orderId: order.id, ...input });
}

/** A PENDING refund claim older than this is assumed orphaned (crash mid-refund) and re-claimable.
 * Keep in sync with `REFUND_CLAIM_STALE_MS` in orders.ts (paid-after-terminal auto-refund). */
const REFUND_CLAIM_STALE_MS = 10 * 60 * 1000;

function isAlreadyRefundedGatewayError(message: string) {
  return /fully refunded|already been refunded|refunded already/i.test(message);
}

export async function refundOrder(
  db: Db,
  input: {
    orderId: number;
    mode: "FULL" | "FOOD_ONLY";
    reason: string;
    ticketId?: number;
    /**
     * Customer-initiated cancel of one week-cart day: move the platform fee to a remaining day and
     * claw back the week discount if the cart drops below minDays. Runs inside the claim txn,
     * only on the first claim, so retries can't apply it twice. Not used for admin/quality refunds.
     */
    rebalanceCheckout?: boolean;
    /** CREDIT = instant LocalMeals credit (no gateway call/fee). Credit-paid parts always return as credit. */
    refundTo?: "SOURCE" | "CREDIT";
    /**
     * Only for refunds of DELIVERED lines (rejected otherwise):
     * COOK (default): the cook loses the refunded part of their payout (clawed back if already settled).
     * PLATFORM: goodwill / platform or rider fault — the cook keeps what they earned for the delivered food.
     */
    liability?: RefundLiability;
    /** Customer chose to cancel: the gateway convenience fee is non-refundable. */
    customerInitiated?: boolean;
  },
) {
  const liability: RefundLiability = input.liability ?? "COOK";
  const pay = getPaymentProvider();
  const receipt = `lm_${input.orderId}_${input.mode}`;

  // Lock + claim first so concurrent admin/webhook refunds cannot double-refund.
  const claimed = await db.transaction(async (tx) => {
    await tx.execute(sql`select id from orders where id = ${input.orderId} for update`);
    let order = await tx.query.orders.findFirst({
      where: (t, { eq: e }) => e(t.id, input.orderId),
    });
    if (!order) throw new Error("Order not found");
    if (order.status === "REFUNDED") {
      return { kind: "already" as const, order };
    }
    assertTransition(order.status as OrderState, "REFUNDED");
    const fromStatus = order.status;
    if (liability === "PLATFORM" && !refundLiabilityChoosable(fromStatus)) {
      throw new DomainError(
        "Platform fault can only be chosen when refunding a delivered order",
        409,
        "refund_liability_not_delivered",
      );
    }

    const existingRefund = await tx.query.payments.findFirst({
      where: (t, { eq: e, and: a }) =>
        a(e(t.orderId, order!.id), e(t.kind, "REFUND"), e(t.idempotencyKey, receipt)),
    });

    if (!existingRefund && input.rebalanceCheckout) {
      const { rebalanceCheckoutForLineCancel } = await import("./orders.js");
      await rebalanceCheckoutForLineCancel(tx, order.id);
      order = (await tx.query.orders.findFirst({
        where: (t, { eq: e }) => e(t.id, input.orderId),
      }))!;
    }

    const amountPaise = refundAmountPaise(order, {
      mode: input.mode,
      customerInitiated: input.customerInitiated,
    });
    const cookPayoutPaise = cookPayoutAfterRefund(order, { fromStatus, mode: input.mode, liability });
    const toCredit =
      input.refundTo === "CREDIT"
        ? amountPaise
        : Math.min(amountPaise, order.creditAppliedPaise ?? 0);

    if (existingRefund) {
      const stalePending =
        existingRefund.status === "PENDING" &&
        Date.now() - new Date(existingRefund.createdAt).getTime() > REFUND_CLAIM_STALE_MS;
      if (existingRefund.status === "FAILED" || stalePending) {
        await tx
          .update(payments)
          .set({
            status: "PENDING",
            amountPaise,
            createdAt: new Date(),
            rawPayload: { mode: input.mode, reason: input.reason, retry: true, toCreditPaise: toCredit },
          })
          .where(eq(payments.id, existingRefund.id));
        return { kind: "claimed" as const, order, amountPaise, toCredit, cookPayoutPaise };
      }
      // REFUNDED (finalize pending) or a fresh in-flight claim — don't call the gateway again.
      return { kind: "already" as const, order };
    }

    await tx.insert(payments).values({
      orderId: order.id,
      kind: "REFUND",
      amountPaise,
      status: "PENDING",
      gatewayTxnId: `pending_refund_${order.id}_${input.mode}`,
      rawPayload: { mode: input.mode, reason: input.reason, toCreditPaise: toCredit, liability },
      idempotencyKey: receipt,
    });

    return { kind: "claimed" as const, order, amountPaise, toCredit, cookPayoutPaise };
  });

  if (claimed.kind === "already") return claimed.order;

  const { order, amountPaise, toCredit, cookPayoutPaise } = claimed;
  const gatewayPaise = amountPaise - toCredit;
  const charge = await resolveChargePayment(db, order);
  const chargePayload = (charge?.rawPayload ?? {}) as { razorpayPaymentId?: string };
  const paymentRef =
    chargePayload.razorpayPaymentId ||
    charge?.gatewayTxnId ||
    order.gatewayTxnId ||
    order.publicId;

  let gatewayRefund: Awaited<ReturnType<typeof pay.refundPayment>> | null = null;
  let alreadyRefundedAtGateway = false;
  const mockCharge = isMockPaymentRef(paymentRef, charge?.rawPayload) ||
    isMockPaymentRef(charge?.gatewayTxnId) ||
    isMockPaymentRef(order.gatewayTxnId);
  try {
    if (gatewayPaise > 0) {
      if (mockCharge && !isMockPayments()) {
        // Paid while MOCK_PAYMENTS was on — bookkeeping-only refund (no live Razorpay call).
        gatewayRefund = {
          refundId: `mock_rfnd_${String(paymentRef).replace(/[^A-Za-z0-9_]/g, "").slice(0, 24)}`,
          paymentId: String(paymentRef),
          amountPaise: gatewayPaise,
          status: "processed",
          provider: "mock",
        };
      } else {
        gatewayRefund = await pay.refundPayment({
          paymentId: paymentRef,
          amountPaise: gatewayPaise,
          receipt,
          notes: {
            orderPublicId: order.publicId,
            mode: input.mode,
            reason: input.reason.slice(0, 100),
            ...(order.traceId ? { traceId: order.traceId.slice(0, 40) } : {}),
          },
        });
      }
    }
  } catch (e) {
    const message = (e as Error).message;
    // A re-claimed (stale) refund whose first gateway call actually succeeded — finalize, don't fail.
    if (isAlreadyRefundedGatewayError(message)) {
      alreadyRefundedAtGateway = true;
    } else if (!isMockPayments()) {
      await db
        .update(payments)
        .set({
          status: "FAILED",
          rawPayload: {
            mode: input.mode,
            reason: input.reason,
            paymentRef,
            error: message,
          },
        })
        .where(and(eq(payments.orderId, order.id), eq(payments.idempotencyKey, receipt)));
      throw new DomainError(
        "Refund failed at the payment gateway — try again in a minute, or ask admin if it keeps failing",
        502,
        "refund_gateway_failed",
      );
    }
  }

  const gatewayStatus = alreadyRefundedAtGateway || gatewayPaise === 0
    ? "processed"
    : (gatewayRefund?.status ?? (gatewayRefund ? "unknown" : "PENDING"));
  const paymentStatus =
    gatewayStatus === "processed" || gatewayStatus === "completed"
      ? "REFUNDED"
      : gatewayRefund
        ? "PENDING"
        : "PENDING";

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(orders)
      .set({
        status: "REFUNDED",
        // A line that still owes the cook stays settleable (unless already held for review).
        settlementHold: cookPayoutPaise > 0 ? order.settlementHold : true,
        refundLiability: liability,
        cookPayoutPaise,
        updatedAt: new Date(),
      })
      .where(and(eq(orders.id, order.id), sql`${orders.status} <> 'REFUNDED'`))
      .returning();

    await tx
      .update(payments)
      .set({
        status: paymentStatus,
        gatewayTxnId: gatewayRefund?.refundId ?? `refund_${order.gatewayTxnId ?? order.publicId}`,
        rawPayload: {
          mode: input.mode,
          reason: input.reason,
          gateway: gatewayRefund,
          paymentRef,
          gatewayStatus,
          toCreditPaise: toCredit,
          gatewayPaise,
          liability,
          cookPayoutPaise,
        },
      })
      .where(and(eq(payments.orderId, order.id), eq(payments.idempotencyKey, receipt)));

    if (toCredit > 0) {
      const { addCredit } = await import("./credits.js");
      await addCredit(tx, {
        mobile: order.customerMobile,
        amountPaise: toCredit,
        reason: input.refundTo === "CREDIT" ? "REFUND_TO_CREDIT" : "REFUND_CREDIT_PART",
        orderId: order.id,
        key: `refund_${receipt}`,
      });
    }

    if (input.ticketId) {
      await tx
        .update(supportTickets)
        .set({
          status: "RESOLVED",
          decision: input.mode === "FULL" ? "FULL_REFUND" : "PARTIAL_REFUND",
          resolvedAt: new Date(),
        })
        .where(eq(supportTickets.id, input.ticketId));
    }

    await enqueueOutbox(tx, "OrderRefunded", {
      orderId: order.id,
      publicId: order.publicId,
      customerMobile: order.customerMobile,
      mode: input.mode,
      refundId: gatewayRefund?.refundId ?? null,
      source: "admin",
      reason: input.reason,
      amountPaise,
      creditPaise: toCredit,
    });

    return row ?? order;
  });

  if (
    order.logisticsMode === "PARTNER" &&
    ["ASSIGNING_RIDER", "DISPATCHED", "DELAYED", "LOGISTICS_EXCEPTION"].includes(order.status)
  ) {
    const { cancelPartnerShipment } = await import("./partnerLogistics.js");
    await cancelPartnerShipment(db, order, "order_refunded");
  }

  await logAdmin(db, `REFUND_${input.mode}`, "order", String(order.id), input.reason, {
    ticketId: input.ticketId,
    liability,
    amountPaise,
    cookPayoutPaise,
  });

  const { recordOrderActivity } = await import("./orderActivity.js");
  await recordOrderActivity(db, {
    orderId: order.id,
    customerMobile: order.customerMobile,
    cookId: order.cookId,
    channel: input.ticketId != null || /admin/i.test(input.reason) ? "ADMIN" : "SYSTEM_CRON",
    eventName: "ORDER_REFUNDED",
    payload: {
      mode: input.mode,
      reason: input.reason,
      amountPaise,
      refundId: gatewayRefund?.refundId ?? null,
      paymentRef,
      ticketId: input.ticketId ?? null,
      fromStatus: order.status,
      gatewayStatus,
      liability,
      cookPayoutPaise,
    },
  });

  const { enqueueCookClawback } = await import("./cookClawback.js");
  const clawback = await enqueueCookClawback(db, {
    order: updated,
    reason: input.reason,
    ticketId: input.ticketId,
  });

  return { ...updated, clawback };
}

export async function adminPauseCook(db: Db, cookId: string, reason: string) {
  const updated = await pauseCook(db, cookId, reason);
  await logAdmin(db, "PAUSE_COOK", "cook", cookId, reason);
  return updated;
}

/** Ops cook list; optional filters by status, PIN (own or served) and name / slug / mobile text. */
export async function listCooks(db: Db, filters: { status?: string; pin?: string; q?: string } = {}) {
  const { listCooksForAdmin } = await import("./cookApply.js");
  const rows = await listCooksForAdmin(db);
  const q = filters.q?.trim().toLowerCase();
  return rows.filter(
    (c) =>
      (!filters.status ||
        (filters.status === "SUSPENDED" ? c.onboardingStatus === "LIVE" && !c.isActive : c.onboardingStatus === filters.status)) &&
      (!filters.pin || c.pinCode === filters.pin || (c.serviceAreas ?? []).some((a) => a.pinCode === filters.pin)) &&
      (!q || c.kitchenName.toLowerCase().includes(q) || c.slugHandle.includes(q) || c.mobileNumber.includes(q)),
  );
}

export async function adminApproveCook(
  db: Db,
  cookId: string,
  opts: { fssaiChecked?: boolean } = {},
) {
  const { adminApproveCookLive } = await import("./cookApply.js");
  const updated = await adminApproveCookLive(db, cookId, opts);
  await logAdmin(db, "APPROVE_COOK_LIVE", "cook", cookId, undefined, {
    fssaiChecked: opts.fssaiChecked === true,
    fssaiVerifiedAt: updated.fssaiVerifiedAt?.toISOString() ?? null,
  });
  return updated;
}

export async function adminSetCookPayoutDetails(
  db: Db,
  cookId: string,
  input: {
    payoutUpiId?: string | null;
    payoutAccountNote?: string | null;
    payoutBeneficiaryRef?: string | null;
    pickupLandmark?: string | null;
    pickupEnabled?: boolean;
    deliveryType?: "SELF" | "PARTNER";
  },
) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.id, cookId),
  });
  if (!cook) throw new Error("Cook not found");

  const patch: {
    payoutUpiId?: string | null;
    payoutAccountNote?: string | null;
    payoutBeneficiaryRef?: string | null;
    pickupLandmark?: string | null;
    pickupEnabled?: boolean;
    deliveryType?: "SELF" | "PARTNER";
  } = {};

  if (input.payoutUpiId !== undefined) {
    const trimmed = input.payoutUpiId?.trim() || null;
    if (trimmed && !isLikelyUpiVpa(trimmed)) {
      throw DomainError.badRequest("UPI ID looks invalid — use name@handle (e.g. cook@oksbi)");
    }
    patch.payoutUpiId = trimmed;
  }
  if (input.payoutAccountNote !== undefined) {
    patch.payoutAccountNote = input.payoutAccountNote?.trim() || null;
  }
  if (input.payoutBeneficiaryRef !== undefined) {
    const trimmed = input.payoutBeneficiaryRef?.trim() || null;
    if (trimmed && !trimmed.startsWith("acc_") && !trimmed.startsWith("rzp_acc_")) {
      throw DomainError.badRequest("Payout account must be a Razorpay linked account id (acc_…)");
    }
    patch.payoutBeneficiaryRef = trimmed;
  }
  if (input.pickupLandmark !== undefined) {
    patch.pickupLandmark = input.pickupLandmark?.trim() || null;
  }
  if (input.pickupEnabled !== undefined) {
    patch.pickupEnabled = Boolean(input.pickupEnabled);
  }
  if (input.deliveryType !== undefined) {
    if (input.deliveryType === "PARTNER") {
      const flags = await getFeatureFlags(db);
      if (!isFeatureEnabled(flags, "partner_delivery_enabled")) {
        throw DomainError.badRequest(
          "Partner delivery is off — cooks self-deliver. Enable partner_delivery_enabled in Admin → Features first.",
        );
      }
    }
    patch.deliveryType = input.deliveryType;
  }

  const [updated] = await db
    .update(cookProfiles)
    .set(patch)
    .where(eq(cookProfiles.id, cookId))
    .returning();

  await logAdmin(db, "SET_PAYOUT_DETAILS", "cook", cookId, undefined, {
    ...patch,
    previous: {
      payoutUpiId: cook.payoutUpiId,
      payoutAccountNote: cook.payoutAccountNote,
      payoutBeneficiaryRef: cook.payoutBeneficiaryRef,
    },
  });

  return updated;
}

/** Settlements for ops: open = needs manual (or failed) pay; all = history. */
export async function listSettlementsForAdmin(
  db: Db,
  opts: { filter?: "open" | "all"; limit?: number } = {},
) {
  const filter = opts.filter ?? "open";
  const limit = opts.limit ?? 80;
  // Filter "open" in SQL so an old unpaid day can't fall behind newer paid ones.
  const filtered = await db.query.settlements.findMany({
    ...(filter === "open" ? { where: (t) => sql`${t.netPaise} > ${t.paidPaise}` } : {}),
    orderBy: (t, { desc: d }) => [d(t.businessDate), d(t.id)],
    limit,
  });

  const cookIds = [...new Set(filtered.map((s) => s.cookId))];
  const cooks = cookIds.length
    ? await db.query.cookProfiles.findMany({
        where: (t, { inArray: ia }) => ia(t.id, cookIds),
      })
    : [];
  const byCook = new Map(cooks.map((c) => [c.id, c]));

  const { CLAWBACK_PENDING } = await import("./cookClawback.js");
  const pendingRows = cookIds.length
    ? await db.query.cookLedger.findMany({
        where: (t, { inArray: ia, and: a, eq: e }) =>
          a(ia(t.cookId, cookIds), e(t.entryType, CLAWBACK_PENDING)),
      })
    : [];
  const pendingByCook = new Map<string, number>();
  for (const row of pendingRows) {
    pendingByCook.set(row.cookId, (pendingByCook.get(row.cookId) ?? 0) + row.amountPaise);
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return filtered.map((s) => {
    const cook = byCook.get(s.cookId);
    const duePaise = Math.max(0, s.netPaise - s.paidPaise);
    // paidPaise counts Route + manual money, so anything still due (incl. bounced transfers) needs paying.
    const needsManualPay = duePaise > 0;
    const biz = new Date(`${s.businessDate}T00:00:00`);
    const ageDays = Math.max(
      0,
      Math.floor((today.getTime() - biz.getTime()) / (24 * 60 * 60 * 1000)),
    );
    return {
      id: s.id,
      businessDate: s.businessDate,
      cookId: s.cookId,
      kitchenName: cook?.kitchenName ?? "Kitchen",
      cookSlug: cook?.slugHandle ?? null,
      cookMobile: cook?.mobileNumber ?? null,
      payoutUpiId: cook?.payoutUpiId ?? null,
      payoutAccountNote: cook?.payoutAccountNote ?? null,
      payoutBeneficiaryRef: cook?.payoutBeneficiaryRef ?? null,
      grossPaise: s.grossPaise,
      feesPaise: s.feesPaise,
      clawbackPaise: s.clawbackPaise ?? 0,
      pendingClawbackPaise: pendingByCook.get(s.cookId) ?? 0,
      netPaise: s.netPaise,
      paidPaise: s.paidPaise,
      duePaise,
      orderCount: s.orderCount,
      status: s.status,
      gatewayBatchId: s.gatewayBatchId,
      manualPaidAt: s.manualPaidAt,
      manualUtr: s.manualUtr,
      manualNote: s.manualNote,
      needsManualPay,
      ageDays,
      overdue: needsManualPay && ageDays >= 1,
      createdAt: s.createdAt,
    };
  });
}

export async function adminMarkSettlementManualPaid(
  db: Db,
  settlementId: number,
  input: { utr: string; note?: string },
) {
  const utr = input.utr.trim();
  if (utr.length < 4) throw DomainError.badRequest("Enter UTR / UPI reference (min 4 characters)");
  const note = input.note?.trim() || null;

  // Row lock: a double click, two admin tabs, or an EOD catch-up landing mid-request must not
  // record the same money twice or mark an appended amount paid without paying it.
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select id from ${settlements} where id = ${settlementId} for update`);
    const settlement = await tx.query.settlements.findFirst({
      where: (t, { eq: e }) => e(t.id, settlementId),
    });
    if (!settlement) throw new Error("Settlement not found");
    const paidNowPaise = Math.max(0, settlement.netPaise - settlement.paidPaise);
    if (paidNowPaise <= 0 && settlement.status === "COMPLETED" && settlement.gatewayBatchId?.startsWith("trf_")) {
      throw DomainError.conflict("Already settled via Razorpay Route — no manual mark needed");
    }
    if (paidNowPaise <= 0) {
      return { settlement, paidNowPaise: 0 };
    }
    const [updated] = await tx
      .update(settlements)
      .set({
        status: "MANUAL_PAID",
        manualPaidAt: new Date(),
        manualUtr: utr.slice(0, 80),
        manualNote: note,
        paidPaise: settlement.netPaise,
        gatewayBatchId: settlement.gatewayBatchId || `manual_${utr.slice(0, 40)}`,
      })
      .where(eq(settlements.id, settlementId))
      .returning();

    if (paidNowPaise > 0) {
      await tx.insert(cookLedger).values({
        cookId: settlement.cookId,
        settlementId: settlement.id,
        entryType: "MANUAL_PAYOUT",
        amountPaise: paidNowPaise,
        note: [
          `Manual payout · ${settlement.businessDate}`,
          settlement.paidPaise > 0 ? "catch-up" : null,
          `UTR ${utr}`,
          note,
        ]
          .filter(Boolean)
          .join(" · "),
      });
    }
    return { settlement: updated, paidNowPaise };
  });

  const { settlement, paidNowPaise } = result;
  if (paidNowPaise <= 0) return settlement;

  await logAdmin(db, "MANUAL_SETTLEMENT_PAID", "settlement", String(settlementId), input.note, {
    utr,
    netPaise: settlement.netPaise,
    paidNowPaise,
    cookId: settlement.cookId,
    businessDate: settlement.businessDate,
  });

  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.id, settlement.cookId),
  });
  if (cook) {
    await getWhatsAppProvider().send({
      to: cook.mobileNumber,
      body: `Settlement paid · ${settlement.businessDate}: ₹${(paidNowPaise / 100).toFixed(2)} for ${settlement.orderCount} order(s). Ref ${utr}`,
    });
  }

  return settlement;
}

/** Same reference for several settlements (e.g. one bank bulk-upload batch). Per-row errors don't stop the rest. */
export async function adminMarkSettlementsManualPaidBulk(
  db: Db,
  input: { ids: number[]; utr: string; note?: string },
) {
  const results: Array<{ id: number; ok: boolean; error?: string }> = [];
  for (const id of [...new Set(input.ids)]) {
    try {
      await adminMarkSettlementManualPaid(db, id, { utr: input.utr, note: input.note });
      results.push({ id, ok: true });
    } catch (e) {
      results.push({ id, ok: false, error: (e as Error).message.slice(0, 200) });
    }
  }
  return { results, paidCount: results.filter((r) => r.ok).length };
}

const TICKET_CATEGORIES = [
  "MISSING_DELIVERY",
  "QUALITY",
  "WRONG_ITEM",
  "PAYMENT",
  "FOODBORNE",
  "COOK_OPS",
  "DELAY",
  "DOOR_NO_ANSWER",
  "OTHER",
] as const;

export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export async function createTicketFromHelp(
  db: Db,
  input: {
    customerMobile?: string | null;
    orderPublicId?: string;
    summary: string;
    category?: TicketCategory;
    source?: string;
    photoUrl?: string | null;
    /** When reporting without an order (e.g. cook desk). */
    cookId?: string | null;
    /** Override auto owner (admin reassign). */
    owner?: TicketOwner;
  },
) {
  let orderId: number | undefined;
  let cookId: string | undefined = input.cookId ?? undefined;
  let orderPublicId = input.orderPublicId;
  let logisticsMode: string | null = null;
  let cookMobile: string | null = null;
  if (input.orderPublicId) {
    const order = await db.query.orders.findFirst({
      where: (t, { eq: e }) => e(t.publicId, input.orderPublicId!),
    });
    orderId = order?.id;
    cookId = cookId ?? order?.cookId;
    orderPublicId = order?.publicId ?? orderPublicId;
    logisticsMode = order?.logisticsMode ?? null;
  }
  if (cookId) {
    const cook = await db.query.cookProfiles.findFirst({
      where: (t, { eq: e }) => e(t.id, cookId!),
      columns: { mobileNumber: true },
    });
    cookMobile = cook?.mobileNumber ?? null;
  }
  const category = input.category ?? "OTHER";
  const source = input.source ?? "WHATSAPP";
  const owner =
    input.owner ??
    ticketOwnerFor({ category, logisticsMode, source });
  const photoUrl =
    input.photoUrl && /^\/uploads\/concern-[a-zA-Z0-9._-]+$/.test(input.photoUrl)
      ? input.photoUrl
      : null;
  const [ticket] = await db
    .insert(supportTickets)
    .values({
      orderId,
      cookId,
      customerMobile: input.customerMobile ?? null,
      category,
      owner,
      summary: input.summary,
      source,
      photoUrl,
      slaDueAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
    })
    .returning();

  await enqueueOutbox(db, "TicketCreated", {
    ticketId: ticket.id,
    category: ticket.category,
    owner: ticket.owner,
    orderPublicId: orderPublicId ?? null,
    orderId: orderId ?? null,
    cookId: cookId ?? null,
    cookMobile,
    customerMobile: ticket.customerMobile,
    source: ticket.source,
    summary: ticket.summary.slice(0, 240),
    slaDueAt: ticket.slaDueAt?.toISOString() ?? null,
  });

  return ticket;
}

/**
 * Cook desk "Report an issue" → support ticket (source COOK).
 */
export async function createCookTicket(
  db: Db,
  input: {
    cookId: string;
    cookMobile: string;
    summary: string;
    category?: TicketCategory;
    orderPublicId?: string | null;
  },
) {
  const { assertFeatureEnabled } = await import("./featureFlags.js");
  await assertFeatureEnabled(
    db,
    "cook_tickets_enabled",
    "Cook support tickets are temporarily paused — WhatsApp Admin if urgent",
  );
  const summary = input.summary.trim();
  if (summary.length < 10) {
    throw DomainError.badRequest("Please describe the issue (at least a short sentence)");
  }
  if (summary.length > 2000) {
    throw DomainError.badRequest("Issue is too long");
  }
  const category = input.category ?? "COOK_OPS";
  if (!TICKET_CATEGORIES.includes(category)) {
    throw DomainError.badRequest("Invalid category");
  }

  const ticket = await createTicketFromHelp(db, {
    customerMobile: input.cookMobile,
    cookId: input.cookId,
    orderPublicId: input.orderPublicId ?? undefined,
    summary: `[COOK] ${summary}`,
    category,
    source: "COOK",
  });

  await logAdmin(db, "COOK_TICKET", "ticket", String(ticket.id), summary, {
    cookId: input.cookId,
    orderPublicId: input.orderPublicId ?? null,
    category,
  });

  return ticket;
}

/**
 * Food / cook / quality / missing delivery — only after the meal was delivered
 * (or a post-fulfillment exception). Before that, payment problems only.
 */
const FULL_CONCERN_STATUSES = new Set([
  "DELIVERED",
  "RETURNED_TO_KITCHEN",
  "LOGISTICS_EXCEPTION",
  "REFUNDED",
]);

/** Unpaid / pay-flow: payment problem only. */
const UNPAID_PAYMENT_CONCERN_STATUSES = new Set([
  "AWAITING_PAYMENT",
  "CONFIRMING_PAYMENT",
  "FAILED",
  "CANCELLED",
]);

/** Paid but not yet delivered — still payment-only (no food/cook tickets yet). */
const PRE_DELIVERY_PAYMENT_CONCERN_STATUSES = new Set([
  "PAID",
  "COOKING",
  "PACKED",
  "ASSIGNING_RIDER",
  "DISPATCHED",
  "DELAYED",
  "PENDING_APPROVAL",
  "CANCEL_REQUESTED",
]);

/**
 * Customer web concern on a specific order → support ticket for Admin.
 */
export async function createOrderConcern(
  db: Db,
  input: {
    customerMobile: string;
    orderPublicId: string;
    category: TicketCategory;
    summary: string;
    photoUrl?: string | null;
  },
) {
  const { assertFeatureEnabled } = await import("./featureFlags.js");
  await assertFeatureEnabled(
    db,
    "order_concerns_enabled",
    "Order concerns are temporarily paused — contact support if you need help",
  );
  const summary = input.summary.trim();
  if (summary.length < 10) {
    throw DomainError.badRequest("Please describe the issue (at least a short sentence)");
  }
  if (summary.length > 2000) {
    throw DomainError.badRequest("Concern is too long");
  }
  if (!TICKET_CATEGORIES.includes(input.category)) {
    throw DomainError.badRequest("Invalid concern category");
  }

  const order = await db.query.orders.findFirst({
    where: (t, { eq: e }) => e(t.publicId, input.orderPublicId),
  });
  if (!order) throw new Error("Order not found");
  if (order.customerMobile !== input.customerMobile) {
    throw new Error("Not your order");
  }
  const unpaidPaymentOnly = UNPAID_PAYMENT_CONCERN_STATUSES.has(order.status);
  const preDeliveryPaymentOnly = PRE_DELIVERY_PAYMENT_CONCERN_STATUSES.has(order.status);
  const paymentOnly = unpaidPaymentOnly || preDeliveryPaymentOnly;
  if (paymentOnly && input.category !== "PAYMENT") {
    throw new DomainError(
      unpaidPaymentOnly
        ? "For an unpaid order you can only report a payment problem"
        : "Food or cook concerns can be raised after the order is delivered — until then you can only report a payment problem",
      400,
      "payment_concern_only",
    );
  }
  if (!paymentOnly && !FULL_CONCERN_STATUSES.has(order.status)) {
    throw DomainError.badRequest("You can raise a concern after the order is paid");
  }

  const open = await db.query.supportTickets.findFirst({
    where: (t, { eq: e, and: a }) =>
      a(e(t.orderId, order.id), e(t.status, "OPEN"), e(t.customerMobile, input.customerMobile)),
  });
  if (open) {
    throw DomainError.conflict(`You already have open ticket #${open.id} for this order`);
  }

  const ticket = await createTicketFromHelp(db, {
    customerMobile: input.customerMobile,
    orderPublicId: order.publicId,
    summary: `[${input.category}] ${summary}`,
    category: input.category,
    source: "WEB",
    photoUrl: input.photoUrl,
  });

  await logAdmin(db, "CUSTOMER_CONCERN", "ticket", String(ticket.id), summary, {
    orderPublicId: order.publicId,
    category: input.category,
    owner: ticket.owner,
    customerMobile: input.customerMobile,
    photoUrl: ticket.photoUrl,
  });

  // WhatsApp routing is via TicketCreated outbox (cook vs platform by owner).

  return {
    ok: true as const,
    ticketId: ticket.id,
    category: ticket.category,
    owner: ticket.owner,
    status: ticket.status,
    photoUrl: ticket.photoUrl,
    message:
      ticket.owner === "COOK"
        ? `Ticket #${ticket.id} created — the kitchen will review first.`
        : `Ticket #${ticket.id} created. Our ops team will review.`,
  };
}

/** Open + recent cook-owned tickets for the kitchen desk. */
export async function listCookTickets(db: Db, cookId: string) {
  const rows = await db.query.supportTickets.findMany({
    where: (t, { eq: e, and: a }) => a(e(t.cookId, cookId), e(t.owner, "COOK")),
    orderBy: (t, { desc }) => [desc(t.createdAt)],
    limit: 50,
  });
  const orderIds = [...new Set(rows.map((r) => r.orderId).filter((id): id is number => id != null))];
  const orderRows = orderIds.length
    ? await db
        .select({
          id: orders.id,
          publicId: orders.publicId,
          status: orders.status,
          itemName: orders.itemName,
        })
        .from(orders)
        .where(inArray(orders.id, orderIds))
    : [];
  const byId = new Map(orderRows.map((o) => [o.id, o]));
  return rows.map((r) => ({
    id: r.id,
    category: r.category,
    owner: r.owner,
    status: r.status,
    summary: r.summary,
    source: r.source,
    photoUrl: r.photoUrl,
    createdAt: r.createdAt,
    slaDueAt: r.slaDueAt,
    order: r.orderId != null ? (byId.get(r.orderId) ?? null) : null,
  }));
}

export async function adminUpdateTicket(
  db: Db,
  ticketId: number,
  input: {
    category?: TicketCategory;
    status?: "OPEN" | "RESOLVED" | "CLOSED";
    owner?: TicketOwner;
  },
) {
  const ticket = await db.query.supportTickets.findFirst({
    where: (t, { eq: e }) => e(t.id, ticketId),
  });
  if (!ticket) throw new Error("Ticket not found");

  const patch: {
    category?: TicketCategory;
    owner?: TicketOwner;
    status?: "OPEN" | "RESOLVED" | "CLOSED";
    resolvedAt?: Date | null;
  } = {};
  if (input.category) {
    if (!TICKET_CATEGORIES.includes(input.category)) {
      throw DomainError.badRequest("Invalid category");
    }
    patch.category = input.category;
    if (!input.owner) {
      let logisticsMode: string | null = null;
      if (ticket.orderId) {
        const order = await db.query.orders.findFirst({
          where: (t, { eq: e }) => e(t.id, ticket.orderId!),
          columns: { logisticsMode: true },
        });
        logisticsMode = order?.logisticsMode ?? null;
      }
      patch.owner = ticketOwnerFor({
        category: input.category,
        logisticsMode,
        source: ticket.source,
      });
    }
  }
  if (input.owner) {
    if (input.owner !== "COOK" && input.owner !== "PLATFORM") {
      throw DomainError.badRequest("Invalid owner");
    }
    patch.owner = input.owner;
  }
  if (input.status) {
    patch.status = input.status;
    patch.resolvedAt =
      input.status === "RESOLVED" || input.status === "CLOSED" ? new Date() : null;
  }
  if (!Object.keys(patch).length) throw new Error("Nothing to update");

  const [updated] = await db
    .update(supportTickets)
    .set(patch)
    .where(eq(supportTickets.id, ticketId))
    .returning();

  await logAdmin(db, "UPDATE_TICKET", "ticket", String(ticketId), undefined, {
    ...patch,
    previous: { category: ticket.category, owner: ticket.owner, status: ticket.status },
  });
  return updated;
}
