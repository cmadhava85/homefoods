import { and, eq, sql } from "drizzle-orm";
import {
  cookLedger,
  orders,
  paymentDisputes,
  payments,
  platformEventLedger,
  settlements,
  type Db,
  type DbOrTx,
} from "@localmeals/db";
import {
  LogEvent,
  bindTrace,
  createServiceLogger,
  orderTriageFields,
} from "@localmeals/observability";
import { enqueueOutbox } from "./outboxEnqueue.js";
import { assertTransition, lineTotalPaise, type OrderState } from "@localmeals/domain";
import type { GatewayWebhookEvent } from "@localmeals/adapters";
import { markOrderPaid, resolveCustomerPaymentUrl } from "./orders.js";
import { isCateringGatewayEvent, markCateringPaymentCaptured } from "./catering.js";

const payLog = createServiceLogger("localmeals-api");

function bindTraceFromEventOrOrders(
  event: GatewayWebhookEvent,
  rows: {
    traceId: string;
    publicId: string;
    checkoutId: string | null;
    customerMobile?: string;
    cookId?: string;
    id?: number;
    status?: string;
    mealType?: string;
    serviceDate?: string;
  }[],
) {
  const row = rows[0];
  const fromNotes = event.notes?.traceId?.trim();
  const base = {
    publicId: row?.publicId ?? event.orderPublicId,
    checkoutId: row?.checkoutId,
    customerMobile: row?.customerMobile,
    cookId: row?.cookId,
    orderId: row?.id,
    status: row?.status,
    mealType: row?.mealType,
    serviceDate: row?.serviceDate,
    amountPaise: event.amountPaise,
  };
  if (fromNotes) {
    bindTrace({ traceId: fromNotes, ...base });
    return;
  }
  if (row?.traceId) {
    bindTrace({ traceId: row.traceId, ...base });
  }
}

async function audit(
  db: DbOrTx,
  event: GatewayWebhookEvent,
  extra: { orderId?: number; cookId?: string; mobile?: string; traceId?: string } = {},
) {
  await db.insert(platformEventLedger).values({
    associatedMobile: extra.mobile ?? null,
    orderId: extra.orderId ?? null,
    cookId: extra.cookId ?? null,
    channel: "WEB_STOREFRONT",
    eventName: `GATEWAY_${event.kind}`,
    rawPayload: {
      event: event.event,
      gatewayTxnId: event.gatewayTxnId,
      paymentId: event.paymentId,
      refundId: event.refundId,
      transferId: event.transferId,
      payoutId: event.payoutId,
      settlementGatewayId: event.settlementGatewayId,
      accountId: event.accountId,
      status: event.status,
      amountPaise: event.amountPaise,
      utr: event.utr,
      notes: event.notes,
      razorpayEvent: event.event,
      traceId: extra.traceId ?? event.notes?.traceId ?? null,
      // Keep raw webhook for ops (Razorpay payloads are modest).
      raw: event.raw ?? null,
    },
  });
}

async function findOrdersForPayment(db: Db, event: GatewayWebhookEvent) {
  if (event.gatewayTxnId) {
    const byTxn = await db.query.orders.findMany({
      where: (t, { eq: e }) => e(t.gatewayTxnId, event.gatewayTxnId!),
    });
    if (byTxn.length) return byTxn;
  }
  if (event.orderPublicId) {
    const one = await db.query.orders.findFirst({
      where: (t, { eq: e }) => e(t.publicId, event.orderPublicId!),
    });
    if (one) return [one];
  }
  return [];
}

async function markPaymentFailed(db: Db, event: GatewayWebhookEvent) {
  const rows = await findOrdersForPayment(db, event);
  bindTraceFromEventOrOrders(event, rows);
  if (!rows.length) {
    await audit(db, event);
    return { ok: true, kind: event.kind, matched: 0 };
  }

  return db.transaction(async (tx) => {
    const updated = [];
    for (const order of rows) {
      if (order.status !== "AWAITING_PAYMENT" && order.status !== "CONFIRMING_PAYMENT") {
        continue;
      }
      assertTransition(order.status as OrderState, "FAILED");
      const [row] = await tx
        .update(orders)
        .set({ status: "FAILED", updatedAt: new Date() })
        .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
        .returning();
      if (!row) continue;
      await tx
        .update(payments)
        .set({ status: "FAILED", rawPayload: event.raw as object })
        .where(and(eq(payments.orderId, order.id), eq(payments.kind, "CHARGE")));
      const paymentUrl = await resolveCustomerPaymentUrl(tx as never, {
        orderId: order.id,
        publicId: order.publicId,
        gatewayTxnId: order.gatewayTxnId,
        checkoutId: order.checkoutId,
      });
      await enqueueOutbox(tx, "OrderPaymentFailed", {
        orderId: order.id,
        publicId: order.publicId,
        checkoutId: order.checkoutId,
        customerMobile: order.customerMobile,
        paymentUrl: paymentUrl ?? null,
        reason: event.event,
      });
      updated.push(row);
      await audit(tx, event, {
        orderId: order.id,
        cookId: order.cookId,
        mobile: order.customerMobile,
        traceId: order.traceId,
      });
      payLog.warn(
        {
          event: LogEvent.PAYMENT_FAILED,
          kind: event.kind,
          ...orderTriageFields({
            traceId: order.traceId,
            publicId: order.publicId,
            checkoutId: order.checkoutId,
            orderId: order.id,
            customerMobile: order.customerMobile,
            cookId: order.cookId,
            status: "FAILED",
            amountPaise: event.amountPaise,
            mealType: order.mealType,
            serviceDate: order.serviceDate,
            itemName: order.itemName,
          }),
          gatewayTxnId: event.gatewayTxnId,
        },
        "payment failed",
      );
    }
    return { ok: true, kind: event.kind, matched: updated.length, orders: updated };
  });
}

async function markPaymentAuthorized(db: Db, event: GatewayWebhookEvent) {
  const rows = await findOrdersForPayment(db, event);
  bindTraceFromEventOrOrders(event, rows);
  return db.transaction(async (tx) => {
    const updated = [];
    for (const order of rows) {
      if (order.status !== "AWAITING_PAYMENT") continue;
      assertTransition(order.status as OrderState, "CONFIRMING_PAYMENT");
      const [row] = await tx
        .update(orders)
        .set({ status: "CONFIRMING_PAYMENT", updatedAt: new Date() })
        .where(and(eq(orders.id, order.id), eq(orders.status, "AWAITING_PAYMENT")))
        .returning();
      if (!row) continue;
      updated.push(row);
      await audit(tx, event, {
        orderId: order.id,
        cookId: order.cookId,
        mobile: order.customerMobile,
      });
      payLog.info(
        {
          event: LogEvent.PAYMENT_CONFIRMING,
          kind: event.kind,
          ...orderTriageFields({
            traceId: order.traceId,
            publicId: order.publicId,
            checkoutId: order.checkoutId,
            orderId: order.id,
            customerMobile: order.customerMobile,
            cookId: order.cookId,
            status: "CONFIRMING_PAYMENT",
            amountPaise: event.amountPaise,
            mealType: order.mealType,
            serviceDate: order.serviceDate,
            itemName: order.itemName,
          }),
          gatewayTxnId: event.gatewayTxnId,
        },
        "payment confirming",
      );
    }
    if (!updated.length) await audit(tx, event);
    return { ok: true, kind: event.kind, matched: updated.length, orders: updated };
  });
}

const REFUNDABLE_BY_WEBHOOK = [
  "PAID",
  "COOKING",
  "PACKED",
  "ASSIGNING_RIDER",
  "DISPATCHED",
  "DELAYED",
  "RETURNED_TO_KITCHEN",
  "LOGISTICS_EXCEPTION",
  "CANCEL_REQUESTED",
];

/** refund.created may still be pending at the bank; everything else in this kind means the money left. */
function isRefundSettled(event: GatewayWebhookEvent) {
  if (event.event !== "refund.created") return true;
  return (event.status ?? "").toLowerCase() === "processed";
}

async function opsPaymentAlert(db: DbOrTx, reason: string, payload: Record<string, unknown>) {
  await enqueueOutbox(db, "PaymentOpsAlert", { reason, ...payload });
  payLog.warn({ event: LogEvent.PAYMENT_FAILED, reason, ...payload }, "payment ops alert");
}

/**
 * refund.created / refund.processed.
 * Our own refunds already have a REFUND row (receipt = lm_<orderId>_<mode>, gatewayTxnId = rfnd_…) — only flip it.
 * Dashboard refunds may only touch one line: a week cart shares one payment, so matching by payment
 * would refund every sibling day. Ambiguous partial refunds go to ops instead of guessing.
 */
async function syncRefundProcessed(db: Db, event: GatewayWebhookEvent) {
  const settled = isRefundSettled(event);
  const own = await db.query.payments.findFirst({
    where: (t, { eq: e, and: a, or: o }) =>
      a(
        e(t.kind, "REFUND"),
        o(
          ...(event.refundId ? [e(t.gatewayTxnId, event.refundId), e(t.idempotencyKey, `rzp_refund_${event.refundId}`)] : []),
          ...(event.refundReceipt ? [e(t.idempotencyKey, event.refundReceipt)] : []),
          sql`false`,
        ),
      ),
  });
  if (own) {
    if (settled && own.status !== "REFUNDED") {
      await db
        .update(payments)
        .set({ status: "REFUNDED", ...(event.refundId ? { gatewayTxnId: event.refundId } : {}) })
        .where(eq(payments.id, own.id));
    }
    await audit(db, event, { orderId: own.orderId });
    return { ok: true, kind: event.kind, matched: 1, source: "own_refund" };
  }

  if (!settled) {
    // refund.created for a dashboard refund — wait for refund.processed before touching orders.
    await audit(db, event);
    return { ok: true, kind: event.kind, matched: 0, pending: true };
  }

  const candidates = await findOrdersForPayment(db, event);
  bindTraceFromEventOrOrders(event, candidates);
  const pinned = event.orderPublicId
    ? candidates.filter((o) => o.publicId === event.orderPublicId)
    : [];
  const open = candidates.filter((o) => o.status !== "REFUNDED");
  const openTotal = open.reduce((n, o) => n + lineTotalPaise(o), 0);
  let targets = pinned.length === 1 ? pinned : candidates.length === 1 ? candidates : [];
  if (!targets.length && open.length && event.amountPaise != null && event.amountPaise >= openTotal) {
    targets = open; // full refund of the shared payment
  }
  if (!targets.length) {
    await audit(db, event);
    if (candidates.length) {
      await opsPaymentAlert(db, "refund_unmatched_line", {
        refundId: event.refundId,
        paymentId: event.paymentId,
        amountPaise: event.amountPaise,
        orderIds: candidates.map((o) => o.id),
      });
    }
    return { ok: true, kind: event.kind, matched: 0, ambiguous: candidates.length > 0 };
  }

  const updated = await db.transaction(async (tx) => {
    const out = [];
    const share = targets.length === 1 ? event.amountPaise : undefined;
    for (const order of targets) {
      const amount = share ?? lineTotalPaise(order);
      if (order.status === "REFUNDED") {
        await tx
          .insert(payments)
          .values({
            orderId: order.id,
            kind: "REFUND",
            amountPaise: amount,
            status: "REFUNDED",
            gatewayTxnId: event.refundId ?? `refund_${order.gatewayTxnId}`,
            rawPayload: event.raw as object,
            idempotencyKey: event.refundId ? `rzp_refund_${event.refundId}` : undefined,
          })
          .onConflictDoNothing();
        await audit(tx, event, { orderId: order.id, cookId: order.cookId, mobile: order.customerMobile });
        continue;
      }
      if (!REFUNDABLE_BY_WEBHOOK.includes(order.status)) {
        // e.g. DELIVERED — money left the platform but the cook may already be settled; admin decides.
        await audit(tx, event, { orderId: order.id, cookId: order.cookId });
        await opsPaymentAlert(tx, "refund_on_non_refundable_status", {
          refundId: event.refundId,
          orderId: order.id,
          publicId: order.publicId,
          status: order.status,
          amountPaise: amount,
        });
        continue;
      }
      assertTransition(order.status as OrderState, "REFUNDED");
      const [row] = await tx
        .update(orders)
        .set({
          status: "REFUNDED",
          settlementHold: true,
          refundLiability: "COOK",
          cookPayoutPaise: 0,
          updatedAt: new Date(),
        })
        .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
        .returning();
      if (!row) continue;
      await tx
        .insert(payments)
        .values({
          orderId: order.id,
          kind: "REFUND",
          amountPaise: amount,
          status: "REFUNDED",
          gatewayTxnId: event.refundId ?? `refund_${order.gatewayTxnId}`,
          rawPayload: event.raw as object,
          idempotencyKey: event.refundId
            ? `rzp_refund_${event.refundId}${targets.length > 1 ? `_${order.id}` : ""}`
            : undefined,
        })
        .onConflictDoNothing();
      await enqueueOutbox(tx, "OrderRefunded", {
        orderId: order.id,
        publicId: order.publicId,
        customerMobile: order.customerMobile,
        source: "gateway_webhook",
        refundId: event.refundId,
      });
      out.push(row);
      await audit(tx, event, { orderId: order.id, cookId: order.cookId, mobile: order.customerMobile });
    }
    return out;
  });
  return { ok: true, kind: event.kind, matched: updated.length, orders: updated };
}

/**
 * payment.dispute.* — a chargeback can claw the whole payment back from the platform.
 * Freeze unsettled cook payouts for that payment until it is won/closed; on loss ops decides liability.
 */
async function handleDispute(db: Db, event: GatewayWebhookEvent) {
  const disputeId = event.disputeId;
  if (!disputeId) {
    await audit(db, event);
    return { ok: true, kind: event.kind, ignored: true, reason: "no_dispute_id" };
  }
  const status = (event.status ?? "created").toLowerCase();
  const lines = await findOrdersForPayment(db, event);
  bindTraceFromEventOrOrders(event, lines);

  return db.transaction(async (tx) => {
    const existing = await tx.query.paymentDisputes.findFirst({
      where: (t, { eq: e }) => e(t.gatewayDisputeId, disputeId),
    });
    const released = status === "won" || status === "closed";
    let heldOrderIds = existing?.heldOrderIds ?? [];
    if (!released && !existing) {
      const toHold = lines.filter((o) => !o.settlementId && !o.settlementHold).map((o) => o.id);
      for (const id of toHold) {
        await tx.update(orders).set({ settlementHold: true, updatedAt: new Date() }).where(eq(orders.id, id));
      }
      heldOrderIds = toHold;
    }
    if (released && existing?.status !== "won" && existing?.status !== "closed") {
      for (const id of heldOrderIds) {
        // Only release holds we placed; a refund/admin hold set since then stays.
        await tx
          .update(orders)
          .set({ settlementHold: false, updatedAt: new Date() })
          .where(and(eq(orders.id, id), sql`${orders.status} = 'DELIVERED'`));
      }
    }
    const values = {
      gatewayDisputeId: disputeId,
      paymentId: event.paymentId ?? null,
      amountPaise: event.amountPaise ?? 0,
      status,
      reason: event.notes?.reasonCode ?? null,
      orderIds: lines.map((o) => o.id),
      heldOrderIds,
      rawPayload: (event.raw ?? {}) as object,
      updatedAt: new Date(),
    };
    if (existing) {
      await tx.update(paymentDisputes).set(values).where(eq(paymentDisputes.id, existing.id));
    } else {
      await tx.insert(paymentDisputes).values(values);
    }
    await audit(tx, event, { orderId: lines[0]?.id, cookId: lines[0]?.cookId, mobile: lines[0]?.customerMobile });
    if (!released) {
      await opsPaymentAlert(tx, `dispute_${status}`, {
        disputeId,
        paymentId: event.paymentId,
        amountPaise: event.amountPaise,
        orderIds: lines.map((o) => o.id),
        heldOrderIds,
      });
    }
    return { ok: true, kind: event.kind, disputeId, status, held: heldOrderIds.length };
  });
}

async function updateSettlementStatus(
  db: Db,
  event: GatewayWebhookEvent,
  status: string,
) {
  const gatewayId = event.settlementGatewayId ?? event.payoutId ?? event.transferId;
  let settlement = gatewayId
    ? await db.query.settlements.findFirst({
        where: (t, { eq: e }) => e(t.gatewayBatchId, gatewayId),
      })
    : null;

  // Fallback: match notes.settlementId as our numeric id
  if (!settlement && event.notes?.settlementId && /^\d+$/.test(event.notes.settlementId)) {
    settlement = await db.query.settlements.findFirst({
      where: (t, { eq: e }) => e(t.id, Number(event.notes!.settlementId)),
    });
  }

  if (!settlement) {
    await audit(db, event);
    await enqueueOutbox(db, "CookPayoutWebhook", {
        kind: event.kind,
        event: event.event,
        gatewayId,
        status,
        utr: event.utr,
        amountPaise: event.amountPaise,
        accountId: event.accountId,
      });
    return { ok: true, kind: event.kind, matched: 0, status };
  }

  const entryType = `GATEWAY_${event.kind}`;
  const gatewayRef = event.transferId ?? event.payoutId ?? gatewayId ?? null;
  // Only a failed Route transfer leaves the money with the platform. payout.* events are the linked
  // account's own bank payout (Razorpay retries it) — reopening those would let Admin pay the cook twice.
  const reversed = status === "TRANSFER_FAILED";

  const updated = await db.transaction(async (tx) => {
    await tx.execute(sql`select id from settlements where id = ${settlement!.id} for update`);
    // Razorpay redelivers webhooks — apply each transfer/payout outcome once.
    const seen = gatewayRef
      ? await tx.query.cookLedger.findFirst({
          where: (t, { eq: e, and: a, like: l }) =>
            a(e(t.settlementId, settlement!.id), e(t.entryType, entryType), l(t.note, `%${gatewayRef}%`)),
        })
      : null;
    if (seen) {
      return tx.query.settlements.findFirst({ where: (t, { eq: e }) => e(t.id, settlement!.id) });
    }
    // Money that bounced is owed to the cook again: reopen it so Admin can pay it.
    const bouncedPaise = reversed
      ? Math.min(settlement!.paidPaise, Math.max(0, event.amountPaise ?? settlement!.paidPaise))
      : 0;
    const [row] = await tx
      .update(settlements)
      .set({
        status,
        ...(bouncedPaise > 0
          ? {
              paidPaise: sql`greatest(0, ${settlements.paidPaise} - ${bouncedPaise})`,
              manualPaidAt: null,
            }
          : {}),
      })
      .where(eq(settlements.id, settlement!.id))
      .returning();
    await tx.insert(cookLedger).values({
      cookId: settlement!.cookId,
      settlementId: settlement!.id,
      entryType,
      amountPaise: event.amountPaise ?? settlement!.netPaise,
      note: [
        event.event,
        event.utr ? `UTR ${event.utr}` : null,
        gatewayRef ? `ref ${gatewayRef}` : null,
        event.transferId ? `transfer ${event.transferId}` : null,
        event.payoutId ? `payout ${event.payoutId}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    });
    return row;
  });

  await enqueueOutbox(db, "CookPayoutWebhook", {
      kind: event.kind,
      settlementId: settlement.id,
      cookId: settlement.cookId,
      status,
      utr: event.utr,
      gatewayId,
    });

  await audit(db, event, { cookId: settlement.cookId });
  return { ok: true, kind: event.kind, matched: 1, settlement: updated };
}

async function handleRouteAccount(db: Db, event: GatewayWebhookEvent) {
  let cook = null;
  if (event.accountId) {
    cook = await db.query.cookProfiles.findFirst({
      where: (t, { eq: e }) => e(t.payoutBeneficiaryRef, event.accountId!),
    });
  }
  await audit(db, event, { cookId: cook?.id });
  await enqueueOutbox(db, "CookRouteAccountWebhook", {
      event: event.event,
      accountId: event.accountId,
      status: event.status,
      cookId: cook?.id ?? null,
      kitchenName: cook?.kitchenName ?? null,
    });
  return { ok: true, kind: event.kind, cookId: cook?.id ?? null, status: event.status };
}

/**
 * Single entry for POST /webhooks/payments — covers pay, fail, refund, Route transfer, payout, settlement.
 */
export async function handlePaymentWebhook(db: Db, event: GatewayWebhookEvent) {
  switch (event.kind) {
    case "PAYMENT_CAPTURED": {
      if (!event.gatewayTxnId && !event.orderPublicId) {
        await audit(db, event);
        return { ok: true, kind: event.kind, ignored: true, reason: "no_gateway_txn" };
      }
      if (event.notes?.traceId) {
        bindTrace({
          traceId: event.notes.traceId,
          publicId: event.orderPublicId,
        });
      }
      if (await isCateringGatewayEvent(db, event)) {
        const booking = event.gatewayTxnId
          ? await markCateringPaymentCaptured(db, {
              gatewayTxnId: event.gatewayTxnId,
              paymentId: event.paymentId,
              amountPaise: event.amountPaise,
              raw: event.raw,
            })
          : null;
        await audit(db, event, booking ? { cookId: booking.cookId, mobile: booking.customerMobile } : {});
        if (!booking) {
          return {
            ok: true,
            kind: event.kind,
            ignored: true,
            reason: "order_not_found",
            gatewayTxnId: event.gatewayTxnId,
            orderPublicId: event.orderPublicId,
          };
        }
        return { ok: true, kind: event.kind, status: booking.status, orderPublicId: booking.publicId };
      }
      try {
        const order = await markOrderPaid(db, {
          gatewayTxnId: event.gatewayTxnId,
          orderPublicId: event.orderPublicId,
          paymentId: event.paymentId,
          paidAmountPaise: event.amountPaise,
          rawPayload: event.raw,
        });
        await audit(db, event, {
          orderId: order.id,
          cookId: order.cookId,
          mobile: order.customerMobile,
          traceId: order.traceId,
        });
        return { ok: true, kind: event.kind, order, traceId: order.traceId };
      } catch (err) {
        // Razorpay retries 4xx forever. Unknown plink (test pay / other env) must 200-ack.
        const msg = err instanceof Error ? err.message : String(err);
        if (/payment amount does not match order/i.test(msg)) {
          // Captured money that doesn't match the order: ack (Razorpay retries 5xx forever), never mark PAID,
          // and give ops what they need to refund it.
          await audit(db, event);
          await opsPaymentAlert(db, "payment_amount_mismatch", {
            gatewayTxnId: event.gatewayTxnId,
            paymentId: event.paymentId,
            orderPublicId: event.orderPublicId,
            paidAmountPaise: event.amountPaise,
          });
          return { ok: true, kind: event.kind, ignored: true, reason: "amount_mismatch" };
        }
        if (/order not found for txn/i.test(msg)) {
          await audit(db, event);
          return {
            ok: true,
            kind: event.kind,
            ignored: true,
            reason: "order_not_found",
            gatewayTxnId: event.gatewayTxnId,
            orderPublicId: event.orderPublicId,
          };
        }
        throw err;
      }
    }
    case "PAYMENT_AUTHORIZED":
      return markPaymentAuthorized(db, event);
    case "PAYMENT_FAILED":
      return markPaymentFailed(db, event);
    case "REFUND_PROCESSED":
      return syncRefundProcessed(db, event);
    case "REFUND_FAILED":
      await audit(db, event);
      await enqueueOutbox(db, "OrderRefundFailed", {
          refundId: event.refundId,
          gatewayTxnId: event.gatewayTxnId,
          orderPublicId: event.orderPublicId,
          event: event.event,
        });
      return { ok: true, kind: event.kind };
    case "TRANSFER_PROCESSED":
      return updateSettlementStatus(db, event, "TRANSFER_PROCESSED");
    case "TRANSFER_FAILED":
      return updateSettlementStatus(db, event, "TRANSFER_FAILED");
    case "PAYOUT_PROCESSED":
      return updateSettlementStatus(db, event, "PAYOUT_PROCESSED");
    case "PAYOUT_FAILED":
      return updateSettlementStatus(db, event, "PAYOUT_FAILED");
    case "PAYOUT_REVERSED":
      return updateSettlementStatus(db, event, "PAYOUT_REVERSED");
    case "SETTLEMENT_PROCESSED":
      await audit(db, event);
      await enqueueOutbox(db, "PlatformSettlementProcessed", {
          settlementGatewayId: event.settlementGatewayId,
          amountPaise: event.amountPaise,
          utr: event.utr,
        });
      return { ok: true, kind: event.kind, utr: event.utr };
    case "ROUTE_ACCOUNT":
      return handleRouteAccount(db, event);
    case "DISPUTE":
      return handleDispute(db, event);
    case "IGNORED":
    default:
      await audit(db, event);
      return { ok: true, kind: "IGNORED", event: event.event };
  }
}
