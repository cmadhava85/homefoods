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
    currency: event.currency,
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
      refundReceipt: event.refundReceipt,
      disputeId: event.disputeId,
      transferId: event.transferId,
      payoutId: event.payoutId,
      settlementGatewayId: event.settlementGatewayId,
      accountId: event.accountId,
      status: event.status,
      amountPaise: event.amountPaise,
      currency: event.currency,
      utr: event.utr,
      notes: event.notes,
      razorpayEvent: event.event,
      traceId: extra.traceId ?? event.notes?.traceId ?? null,
      // Keep raw webhook for ops (Razorpay payloads are modest).
      raw: event.raw ?? null,
    },
  });
}

async function findOrdersForPayment(db: DbOrTx, event: GatewayWebhookEvent) {
  if (event.gatewayTxnId) {
    const byTxn = await db.query.orders.findMany({
      where: (t, { eq: e }) => e(t.gatewayTxnId, event.gatewayTxnId!),
    });
    if (byTxn.length) return byTxn;
  }
  if (event.paymentId) {
    const charges = await db.query.payments.findMany({
      where: (t, { and: a, eq: e }) =>
        a(e(t.kind, "CHARGE"), sql`${t.rawPayload}->>'razorpayPaymentId' = ${event.paymentId!}`),
    });
    if (charges.length) {
      const ids = charges.map((charge) => charge.orderId);
      const matched = await db.query.orders.findMany({
        where: (t, { inArray }) => inArray(t.id, ids),
      });
      const links = [...new Set(matched.flatMap((o) => o.gatewayTxnId ? [o.gatewayTxnId] : []))];
      return db.query.orders.findMany({
        where: (t, { inArray, or }) => or(inArray(t.id, ids), ...(links.length ? [inArray(t.gatewayTxnId, links)] : [])),
      });
    }
  }
  if (event.orderPublicId) {
    if (/^CHK-/i.test(event.orderPublicId)) {
      return db.query.orders.findMany({
        where: (t, { eq: e }) => e(t.checkoutId, event.orderPublicId!),
      });
    }
    const one = await db.query.orders.findFirst({
      where: (t, { eq: e }) => e(t.publicId, event.orderPublicId!),
    });
    if (one?.gatewayTxnId) {
      return db.query.orders.findMany({
        where: (t, { eq: e }) => e(t.gatewayTxnId, one.gatewayTxnId!),
      });
    }
    if (one) return [one];
  }
  return [];
}

async function markPaymentFailed(db: Db, event: GatewayWebhookEvent) {
  const rows = await findOrdersForPayment(db, event);
  bindTraceFromEventOrOrders(event, rows);
  if (!rows.length) {
    retryUnmatchedMoneyEvent(event, "order");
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
  if (!rows.length) {
    retryUnmatchedMoneyEvent(event, "order");
  }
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

function retryUnmatchedMoneyEvent(event: GatewayWebhookEvent, reference: string): never {
  payLog.warn({
    event: LogEvent.PAYMENT_FAILED,
    reason: "gateway_reference_pending",
    kind: event.kind,
    gatewayEvent: event.event,
    gatewayTxnId: event.gatewayTxnId,
    paymentId: event.paymentId,
    refundId: event.refundId,
    disputeId: event.disputeId,
    transferId: event.transferId,
    orderPublicId: event.orderPublicId,
    reference,
  }, "gateway event awaiting local reconciliation reference");
  // The fenced inbox retains the payload and retries, then alerts/deadletters.
  // A committed ignored receipt would permanently lose an order-creation race.
  throw Object.assign(new Error(`Payment webhook waiting for local ${reference}`), { statusCode: 503 });
}

/**
 * refund.created / refund.processed.
 * Our own refunds already have a REFUND row (receipt = lm_<orderId>_<mode>, gatewayTxnId = rfnd_…) — only flip it.
 * Dashboard refunds may only touch one line: a week cart shares one payment, so matching by payment
 * would refund every sibling day. Ambiguous partial refunds go to ops instead of guessing.
 */
async function syncRefundProcessed(db: Db, event: GatewayWebhookEvent) {
  return db.transaction(async (tx) => {
    // No schema-level refund uniqueness spans all shared-payment lines. Serialize the
    // lookup, cumulative amount calculation and writes, including concurrent redelivery.
    await tx.execute(sql`select pg_advisory_xact_lock(71324, 1)`);
    return syncRefundInTransaction(tx, event);
  });
}

async function matchingRefunds(db: DbOrTx, event: GatewayWebhookEvent) {
  return db.query.payments.findMany({
    where: (t, { eq: e, and: a, or: o }) =>
      a(e(t.kind, "REFUND"), o(
        ...(event.refundId ? [e(t.gatewayTxnId, event.refundId), e(t.idempotencyKey, `rzp_refund_${event.refundId}`)] : []),
        ...(event.refundReceipt ? [e(t.idempotencyKey, event.refundReceipt)] : []),
        sql`false`,
      )),
  });
}

async function syncRefundInTransaction(db: DbOrTx, event: GatewayWebhookEvent) {
  const settled = isRefundSettled(event);
  const known = await matchingRefunds(db, event);
  if (known.length) {
    for (const own of known) {
      if (settled && own.status !== "REFUNDED") {
        await db
          .update(payments)
          .set({ status: "REFUNDED", ...(event.refundId ? { gatewayTxnId: event.refundId } : {}) })
          .where(eq(payments.id, own.id));
      }
      await audit(db, event, { orderId: own.orderId });
    }
    return { ok: true, kind: event.kind, matched: known.length, source: "own_refund" };
  }

  if (!settled) {
    // refund.created for a dashboard refund — wait for refund.processed before touching orders.
    await audit(db, event);
    if (!(await findOrdersForPayment(db, event)).length) {
      retryUnmatchedMoneyEvent(event, "refund order");
    }
    return { ok: true, kind: event.kind, matched: 0, pending: true };
  }

  const resolved = await findOrdersForPayment(db, event);
  // Keep order state/holds stable while reconciling; admin and settlement updates
  // also take row locks through their writes.
  const candidates: typeof resolved = [];
  for (const order of resolved.sort((a, b) => a.id - b.id)) {
    const [current] = await db.select().from(orders).where(eq(orders.id, order.id)).for("update");
    if (current) candidates.push(current);
  }
  bindTraceFromEventOrOrders(event, candidates);
  if (!candidates.length) retryUnmatchedMoneyEvent(event, "refund order");
  if (!event.refundId || !Number.isSafeInteger(event.amountPaise) || event.amountPaise! <= 0) {
    await audit(db, event);
    await opsPaymentAlert(db, "refund_unresolved", {
      refundId: event.refundId, paymentId: event.paymentId, amountPaise: event.amountPaise,
      orderIds: candidates.map((o) => o.id),
      settlementIds: [...new Set(candidates.flatMap((o) => o.settlementId ? [o.settlementId] : []))],
    });
    for (const order of candidates) {
      await db.update(orders).set({ settlementHold: true, updatedAt: new Date() }).where(eq(orders.id, order.id));
    }
    return { ok: true, kind: event.kind, matched: 0, ambiguous: true };
  }
  const prior = await db.query.payments.findMany({
    where: (t, { and: a, eq: e, inArray }) => a(
      e(t.kind, "REFUND"), e(t.status, "REFUNDED"), inArray(t.orderId, candidates.map((o) => o.id)),
    ),
  });
  const allocated = prior.filter((p) => !(p.rawPayload as { unallocated?: boolean } | null)?.unallocated);
  const refunded = (id: number) => allocated.filter((p) => p.orderId === id).reduce((n, p) => n + p.amountPaise, 0);
  const pinned = event.orderPublicId
    ? candidates.filter((o) => o.publicId === event.orderPublicId)
    : [];
  const open = candidates.filter((o) => o.status !== "REFUNDED");
  const openTotal = open.reduce((n, o) => n + Math.max(0, lineTotalPaise(o) - refunded(o.id)), 0);
  let targets = pinned.length === 1 ? pinned : candidates.length === 1 ? candidates : [];
  const hasUnallocated = prior.length !== allocated.length;
  if (!targets.length && open.length && !hasUnallocated && event.amountPaise === openTotal) {
    targets = open; // full refund of the shared payment
  }
  if (!targets.length) {
    await db.insert(payments).values({
      orderId: candidates[0].id, kind: "REFUND", amountPaise: event.amountPaise!,
      status: "REFUNDED", gatewayTxnId: event.refundId,
      idempotencyKey: `rzp_refund_${event.refundId}`,
      // The FK anchors the payment record, not an allocation to this line.
      rawPayload: { raw: event.raw, unallocated: true, orderIds: candidates.map((o) => o.id) },
    });
    for (const order of candidates) {
      await db.update(orders).set({ settlementHold: true, updatedAt: new Date() }).where(eq(orders.id, order.id));
    }
    await audit(db, event);
    await opsPaymentAlert(db, "refund_unmatched_line", {
      refundId: event.refundId,
      paymentId: event.paymentId,
      amountPaise: event.amountPaise,
      orderIds: candidates.map((o) => o.id),
      settlementIds: [...new Set(candidates.flatMap((o) => o.settlementId ? [o.settlementId] : []))],
    });
    return { ok: true, kind: event.kind, matched: 0, ambiguous: true };
  }

  const out = [];
  const share = targets.length === 1 ? event.amountPaise! : undefined;
  for (const order of targets) {
    const amount = share ?? Math.max(0, lineTotalPaise(order) - refunded(order.id));
    await db.insert(payments).values({
      orderId: order.id, kind: "REFUND", amountPaise: amount,
      status: "REFUNDED", gatewayTxnId: event.refundId,
      idempotencyKey: `rzp_refund_${event.refundId}${targets.length > 1 ? `_${order.id}` : ""}`,
      rawPayload: event.raw as object,
    });
    const cumulative = refunded(order.id) + amount;
    if (hasUnallocated || cumulative !== lineTotalPaise(order) || !REFUNDABLE_BY_WEBHOOK.includes(order.status)) {
      await db.update(orders).set({ settlementHold: true, updatedAt: new Date() }).where(eq(orders.id, order.id));
      await audit(db, event, { orderId: order.id, cookId: order.cookId });
      await opsPaymentAlert(db, cumulative < lineTotalPaise(order) ? "partial_dashboard_refund" : "refund_requires_reconciliation", {
        refundId: event.refundId,
        orderId: order.id,
        publicId: order.publicId,
        settlementId: order.settlementId,
        status: order.status,
        amountPaise: amount,
        cumulativeRefundPaise: cumulative,
      });
      if (REFUNDABLE_BY_WEBHOOK.includes(order.status)) out.push(order);
      continue;
    }
    assertTransition(order.status as OrderState, "REFUNDED");
    const [row] = await db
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
    await enqueueOutbox(db, "OrderRefunded", {
      orderId: order.id,
      publicId: order.publicId,
      customerMobile: order.customerMobile,
      source: "gateway_webhook",
      refundId: event.refundId,
    });
    out.push(row);
    await audit(db, event, { orderId: order.id, cookId: order.cookId, mobile: order.customerMobile });
  }
  return { ok: true, kind: event.kind, matched: out.length, orders: out };
}

/**
 * payment.dispute.* — a chargeback can claw the whole payment back from the platform.
 * Freeze unsettled cook payouts; ops owns release because holds have no exclusive owner.
 */
async function handleDispute(db: Db, event: GatewayWebhookEvent) {
  const disputeId = event.disputeId;
  if (!disputeId) {
    retryUnmatchedMoneyEvent(event, "dispute id");
  }
  return db.transaction(async (tx) => {
    // Serialize across disputes as well as redeliveries: several disputes can
    // share one payment and must not overwrite each other's hold bookkeeping.
    await tx.execute(sql`select pg_advisory_xact_lock(71324, 2)`);
    const existing = await tx.query.paymentDisputes.findFirst({
      where: (t, { eq: e }) => e(t.gatewayDisputeId, disputeId),
    });
    const incoming = (event.status ?? "created").toLowerCase();
    // A generic "closed" says nothing about liability. Loss is sticky, and
    // delayed lifecycle events must never reopen a terminal decision.
    const status = existing?.status === "lost" || incoming === "lost"
      ? "lost"
      : existing?.status === "won" || incoming === "won"
        ? "won"
        : existing?.status === "closed" ? "closed" : incoming;
    let lines = await findOrdersForPayment(tx, {
      ...event, paymentId: event.paymentId ?? existing?.paymentId ?? undefined,
    });
    if (!lines.length && existing?.orderIds.length) {
      lines = await tx.query.orders.findMany({
        where: (t, { inArray }) => inArray(t.id, existing.orderIds),
      });
    }
    if (!lines.length) retryUnmatchedMoneyEvent(event, "dispute order");
    bindTraceFromEventOrOrders(event, lines);
    const orderIds = [...new Set([...(existing?.orderIds ?? []), ...lines.map((o) => o.id)])];
    const heldOrderIds = [...(existing?.heldOrderIds ?? [])];
    let releaseNeedsReview = false;
    for (const id of orderIds.sort((a, b) => a - b)) {
      const [order] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
      if (status === "won" && order?.settlementHold) releaseNeedsReview = true;
      if (status !== "won" && order && !order.settlementId && !order.settlementHold) {
        await tx.update(orders).set({ settlementHold: true, updatedAt: new Date() }).where(eq(orders.id, id));
        if (!heldOrderIds.includes(id)) heldOrderIds.push(id);
      }
    }
    // settlementHold is a shared boolean, not an ownership token. Even a hold
    // originally placed here may now also belong to an admin/refund/other dispute.
    // Without an ownership schema, only ops can safely release it.
    const values = {
      gatewayDisputeId: disputeId,
      paymentId: event.paymentId ?? existing?.paymentId ?? null,
      amountPaise: event.amountPaise ?? existing?.amountPaise ?? 0,
      status,
      reason: event.notes?.reasonCode ?? existing?.reason ?? null,
      orderIds,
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
    if (status !== "won" || releaseNeedsReview || !orderIds.length) {
      await opsPaymentAlert(tx, !orderIds.length ? "dispute_reference_unmatched" : status === "won" ? "dispute_hold_release_requires_review" : `dispute_${status}`, {
        disputeId,
        paymentId: event.paymentId,
        amountPaise: event.amountPaise,
        incomingStatus: incoming,
        orderIds,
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
    retryUnmatchedMoneyEvent(event, "settlement");
  }

  const entryType = `GATEWAY_${event.kind}`;
  const gatewayRef = event.transferId ?? event.payoutId ?? gatewayId ?? null;
  // Only a failed Route transfer leaves the money with the platform. payout.* events are the linked
  // account's own bank payout (Razorpay retries it) — reopening those would let Admin pay the cook twice.
  const reversed = status === "TRANSFER_FAILED";

  const updated = await db.transaction(async (tx) => {
    await tx.execute(sql`select id from settlements where id = ${settlement!.id} for update`);
    const current = (await tx.query.settlements.findFirst({
      where: (t, { eq: e }) => e(t.id, settlement!.id),
    }))!;
    const reconcilesPendingTransfer =
      current.status === "PENDING_TRANSFER" &&
      (gatewayId === current.gatewayBatchId ||
        (Boolean(current.gatewayBatchId) && event.notes?.attemptRef === current.gatewayBatchId));
    // Razorpay redelivers webhooks — apply each transfer/payout outcome once.
    const previous = await tx.query.cookLedger.findMany({
      where: (t, { eq: e, and: a }) => a(e(t.settlementId, current.id), e(t.entryType, entryType)),
    });
    const seen = gatewayRef && previous.some((entry) => entry.note?.split(" · ").includes(`ref ${gatewayRef}`));
    if (seen) {
      return current;
    }
    if (event.kind === "TRANSFER_PROCESSED" && event.transferId) {
      const failures = await tx.query.cookLedger.findMany({
        where: (t, { eq: e, and: a }) => a(
          e(t.settlementId, current.id), e(t.entryType, "GATEWAY_TRANSFER_FAILED"),
        ),
      });
      if (failures.some((entry) => entry.note?.split(" · ").includes(`ref ${event.transferId}`))) {
        return current;
      }
    }
    if (
      event.kind === "TRANSFER_PROCESSED" &&
      reconcilesPendingTransfer &&
      (!event.transferId ||
        !Number.isSafeInteger(event.amountPaise) ||
        event.amountPaise! <= 0 ||
        event.amountPaise! > current.netPaise - current.paidPaise)
    ) {
      await opsPaymentAlert(tx, "pending_transfer_amount_unresolved", {
        settlementId: current.id,
        transferId: event.transferId,
        amountPaise: event.amountPaise,
        netPaise: current.netPaise,
        paidPaise: current.paidPaise,
      });
      return current;
    }
    if (reversed && (!event.transferId || !Number.isSafeInteger(event.amountPaise) ||
      event.amountPaise! <= 0 ||
      (reconcilesPendingTransfer
        ? event.amountPaise! > current.netPaise - current.paidPaise
        : event.amountPaise! > current.paidPaise))) {
      await opsPaymentAlert(tx, "transfer_failed_amount_unresolved", {
        settlementId: current.id, transferId: event.transferId,
        amountPaise: event.amountPaise, paidPaise: current.paidPaise,
      });
      return current;
    }
    const bouncedPaise = reversed ? event.amountPaise! : 0;
    const [row] = await tx
      .update(settlements)
      .set({
        status,
        ...(reconcilesPendingTransfer && event.transferId
          ? { gatewayBatchId: event.transferId }
          : {}),
        ...(event.kind === "TRANSFER_PROCESSED" &&
        reconcilesPendingTransfer &&
        event.amountPaise
          ? { paidPaise: sql`${settlements.paidPaise} + ${event.amountPaise}` }
          : {}),
        ...(bouncedPaise > 0 && !reconcilesPendingTransfer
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
      status: updated?.status ?? status,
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
      const providerCapture = event.event.includes(".") && !event.event.startsWith("mock.");
      const invalidAmount = providerCapture &&
        (!Number.isSafeInteger(event.amountPaise) || event.amountPaise! <= 0);
      const invalidCurrency = event.currency != null && event.currency.toUpperCase() !== "INR";
      if (invalidAmount || invalidCurrency) {
        await audit(db, event);
        await opsPaymentAlert(db, invalidAmount ? "capture_amount_invalid" : "capture_currency_invalid", {
          gatewayTxnId: event.gatewayTxnId, paymentId: event.paymentId,
          orderPublicId: event.orderPublicId, amountPaise: event.amountPaise,
          currency: event.currency, event: event.event,
        });
        return { ok: true, kind: event.kind, ignored: true, reason: invalidAmount ? "invalid_amount" : "invalid_currency" };
      }
      if (!event.gatewayTxnId && !event.orderPublicId && !event.paymentId) {
        retryUnmatchedMoneyEvent(event, "capture reference");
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
          retryUnmatchedMoneyEvent(event, "catering booking");
        }
        return { ok: true, kind: event.kind, status: booking.status, orderPublicId: booking.publicId };
      }
      try {
        const resolved = await findOrdersForPayment(db, event);
        const order = await markOrderPaid(db, {
          gatewayTxnId: resolved[0]?.gatewayTxnId ?? event.gatewayTxnId,
          orderPublicId: resolved[0]?.publicId ?? event.orderPublicId,
          paymentId: event.paymentId,
          paidAmountPaise: event.amountPaise,
          rawPayload: event.raw,
        });
        if ("paidAfterTerminal" in order && order.paidAfterTerminal === true &&
          (!("autoRefundId" in order) || !order.autoRefundId)) {
          const orderIds = resolved.length ? resolved.map((o) => o.id) : [order.id];
          const claims = await db.query.payments.findMany({
            where: (t, { and: a, eq: e, inArray }) => a(
              e(t.kind, "REFUND"),
              inArray(t.orderId, orderIds),
              sql`left(${t.idempotencyKey}, 5) = 'term_'`,
            ),
          });
          // The terminal-order helper catches upstream refund failures. Do not
          // complete the inbox receipt until it has a refund or a settled claim.
          // Pending/inflight claims also need reconciliation, not a successful ack.
          if (!claims.length || claims.some((claim) => claim.status !== "REFUNDED")) {
            payLog.warn({
              event: LogEvent.PAYMENT_FAILED,
              reason: "terminal_capture_refund_pending",
              paymentId: event.paymentId,
              gatewayTxnId: event.gatewayTxnId,
              orderIds,
              refundClaimIds: claims.map((claim) => claim.id),
              refundClaimStatuses: claims.map((claim) => claim.status),
            }, "terminal capture refund requires inbox retry");
            throw Object.assign(new Error("Terminal capture auto-refund is not confirmed"), { statusCode: 503 });
          }
        }
        await audit(db, event, {
          orderId: order.id,
          cookId: order.cookId,
          mobile: order.customerMobile,
          traceId: order.traceId,
        });
        return { ok: true, kind: event.kind, order, traceId: order.traceId };
      } catch (err) {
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
          retryUnmatchedMoneyEvent(event, "capture order");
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
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(71324, 1)`);
        const known = await matchingRefunds(tx, event);
        if (!known.length && (event.refundReceipt || !(await findOrdersForPayment(tx, event)).length)) {
          retryUnmatchedMoneyEvent(event, "refund bookkeeping");
        }
        const notifiedOrderIds = new Set<number>();
        for (const refund of known) {
          // A delayed failed notification must not undo a processed refund.
          const [failed] = await tx.update(payments).set({
            status: "FAILED",
            ...(event.refundId ? { gatewayTxnId: event.refundId } : {}),
          }).where(and(eq(payments.id, refund.id), sql`${payments.status} <> 'REFUNDED'`)).returning();
          const refundId = event.refundId ?? failed?.gatewayTxnId;
          if (!failed || refund.status === "FAILED" || !refundId || notifiedOrderIds.has(refund.orderId)) continue;
          const order = await tx.query.orders.findFirst({
            where: (t, { eq: e }) => e(t.id, refund.orderId),
          });
          if (!order) continue;
          await enqueueOutbox(tx, "OrderRefundFailed", {
            orderId: order.id,
            publicId: order.publicId,
            customerMobile: order.customerMobile,
            refundId,
            paymentId: event.paymentId,
            gatewayTxnId: event.gatewayTxnId,
            amountPaise: event.amountPaise ?? refund.amountPaise,
            event: event.event,
          });
          notifiedOrderIds.add(order.id);
        }
        await audit(tx, event, { orderId: known[0]?.orderId });
        await opsPaymentAlert(tx, "refund_failed", {
          refundId: event.refundId, paymentId: event.paymentId,
          gatewayTxnId: event.gatewayTxnId, orderPublicId: event.orderPublicId,
          amountPaise: event.amountPaise, orderIds: known.map((p) => p.orderId), event: event.event,
        });
        return { ok: true, kind: event.kind };
      });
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
