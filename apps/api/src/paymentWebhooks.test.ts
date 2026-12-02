/**
 * Razorpay webhook handling (handlePaymentWebhook) and the confirm-return / mock-confirm routes —
 * every event kind and every guard branch on the money path.
 */
import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq, sql } from "drizzle-orm";
import {
  closeDb,
  cookLedger,
  cookProfiles,
  createDb,
  orders,
  paymentDisputes,
  outbox,
  payments,
  platformEventLedger,
  settlements,
} from "@localmeals/db";
import {
  MockPaymentProvider,
  RazorpayPaymentProvider,
  classifyPaymentWebhook,
  type GatewayWebhookEvent,
} from "@localmeals/adapters";
import { lineTotalPaise } from "@localmeals/domain";
import { buildApp } from "./app.js";
import { handlePaymentWebhook } from "./services/paymentWebhooks.js";
import { markOrderPaid } from "./services/orders.js";
import {
  customerWithAddress,
  loginAdmin,
  loginCook,
  testMobile,
  OPEN_LUNCH_MEAL_SETTINGS,
} from "./testHelpers.js";

process.env.LUNCH_CUTOFF_HOUR = "23";
process.env.LUNCH_CUTOFF_MINUTE = "59";
process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.MOCK_AUTH = "true";

type Order = typeof orders.$inferSelect;
const SLUG = "csk-homemade-delights";
// Unique per run so reruns against the same DB never see earlier rows.
const RUN = `t${Date.now().toString(36)}_`;

describe("payment webhooks + confirm-return", () => {
  const db = createDb();
  const app = buildApp(db);
  let menuItemId = 0;
  let cookId = "";

  const ev = (e: Partial<GatewayWebhookEvent> & { kind: GatewayWebhookEvent["kind"] }) =>
    ({ event: e.kind.toLowerCase(), raw: {}, ...e }) as GatewayWebhookEvent;
  const reload = async (id: number) =>
    (await db.query.orders.findFirst({ where: eq(orders.id, id) }))!;
  const outboxFor = (eventName: string, key: string, value: string) =>
    db
      .select({ id: outbox.id })
      .from(outbox)
      .where(sql`${outbox.eventName} = ${eventName} and ${outbox.payload}->>${key} = ${value}`);

  async function placeOrder(): Promise<Order> {
    const c = await customerWithAddress(app, testMobile("89"));
    const res = await app.inject({
      method: "POST",
      url: "/orders",
      headers: c.headers,
      payload: { customerMobile: c.mobile, cookSlug: SLUG, menuItemId, qty: 1, spice: "NORMAL", addressId: c.addressId },
    });
    assert.equal(res.statusCode, 200, res.body);
    return reload(res.json().id);
  }
  async function paidOrder(): Promise<Order> {
    const o = await placeOrder();
    await markOrderPaid(db, { gatewayTxnId: o.gatewayTxnId!, paymentId: `pay_${o.publicId}` });
    return reload(o.id);
  }
  /** Cut-off lock may advance PAID → COOKING in the same markOrderPaid txn. */
  function assertPaidLike(status: string) {
    assert.ok(status === "PAID" || status === "COOKING", `expected PAID|COOKING, got ${status}`);
  }

  before(async () => {
    await app.ready();
    const cook = await loginCook(app, SLUG);
    await app.inject({
      method: "PATCH",
      url: `/cooks/${SLUG}/meal-settings/LUNCH`,
      headers: cook.headers,
      payload: OPEN_LUNCH_MEAL_SETTINGS,
    });
    const row = (await db.query.cookProfiles.findFirst({ where: eq(cookProfiles.slugHandle, SLUG) }))!;
    cookId = row.id;
    await db.update(cookProfiles).set({ maxDailyCapacity: 1000 }).where(eq(cookProfiles.id, cookId));
    menuItemId = (await app.inject({ method: "GET", url: `/kitchens/${SLUG}/menu` })).json().menus[0].id;
  });
  after(async () => {
    await db.update(cookProfiles).set({ maxDailyCapacity: 40 }).where(eq(cookProfiles.id, cookId));
    await app.close();
    await closeDb(db);
  });

  describe("PAYMENT_CAPTURED", () => {
    const rawCapture = (event: string, order: Order, amount: unknown, currency?: string) =>
      classifyPaymentWebhook({
        event,
        payload: {
          payment: { entity: {
            id: `pay_${order.publicId}_${event}_${String(amount)}`, amount, currency,
            notes: { gatewayTxnId: order.gatewayTxnId, orderPublicId: order.publicId },
          } },
          payment_link: { entity: { id: order.gatewayTxnId, amount_paid: amount, currency } },
          qr_code: { entity: { id: order.gatewayTxnId, currency } },
        },
      });

    it("real payment/link/QR captures reject missing, zero, fractional and malformed amounts before marking paid", async () => {
      const o = await placeOrder();
      for (const event of ["payment.captured", "payment_link.paid", "qr_code.credited"]) {
        for (const amount of [undefined, 0, -1, 1.5, "1000", Number.MAX_SAFE_INTEGER + 1]) {
          const capture = rawCapture(event, o, amount, "INR");
          const result = await handlePaymentWebhook(db, capture) as { reason?: string };
          assert.equal(result.reason, "invalid_amount", `${event} ${String(amount)}`);
          assert.equal((await reload(o.id)).status, "AWAITING_PAYMENT");
          assert.equal((await outboxFor("PaymentOpsAlert", "paymentId", capture.paymentId!)).length, 1);
        }
      }
    });

    it("real captures reject non-INR currency even with the correct numeric amount", async () => {
      for (const event of ["payment.captured", "payment_link.paid", "qr_code.credited"]) {
        const o = await placeOrder();
        const usd = rawCapture(event, o, lineTotalPaise(o), "USD");
        const result = await handlePaymentWebhook(db, usd) as { reason?: string };
        assert.equal(result.reason, "invalid_currency");
        assert.equal((await reload(o.id)).status, "AWAITING_PAYMENT");
        assert.equal((await outboxFor("PaymentOpsAlert", "paymentId", usd.paymentId!)).length, 1);
        await handlePaymentWebhook(db, rawCapture(event, o, lineTotalPaise(o), "INR"));
        assertPaidLike((await reload(o.id)).status);
      }
    });

    it("leaves captures without references retryable for inbox recovery", async () => {
      await assert.rejects(handlePaymentWebhook(db, ev({ kind: "PAYMENT_CAPTURED" })), { statusCode: 503 });
    });

    it("keeps an unknown payment link retryable instead of committing an ignored receipt", async () => {
      const gatewayTxnId = `${RUN}plink_unknown_x`;
      await assert.rejects(handlePaymentWebhook(db, ev({ kind: "PAYMENT_CAPTURED", gatewayTxnId })), { statusCode: 503 });
    });

    it("unknown raw payment-id-only captures remain retryable", async () => {
      const paymentId = `${RUN}pay_unknown_capture`;
      await assert.rejects(handlePaymentWebhook(db, classifyPaymentWebhook({
        event: "payment.captured",
        payload: { payment: { entity: { id: paymentId, amount: 1000 } } },
      })), { statusCode: 503 });
    });

    it("replays a payment-id-only capture after its local charge reference becomes available", async () => {
      const o = await placeOrder();
      const paymentId = `${RUN}pay_capture_race_${o.id}`;
      const capture = classifyPaymentWebhook({
        event: "payment.captured",
        payload: { payment: { entity: { id: paymentId, amount: lineTotalPaise(o), currency: "INR" } } },
      });
      await assert.rejects(handlePaymentWebhook(db, capture), { statusCode: 503 });
      assert.equal((await reload(o.id)).status, "AWAITING_PAYMENT");
      await db.update(payments).set({ rawPayload: { razorpayPaymentId: paymentId } })
        .where(and(eq(payments.orderId, o.id), eq(payments.kind, "CHARGE")));
      await handlePaymentWebhook(db, capture);
      assertPaidLike((await reload(o.id)).status);
    });

    it("retries a transient terminal-capture refund failure with the same stable refund receipt", async () => {
      const o = await placeOrder();
      await db.update(orders).set({ status: "CANCELLED" }).where(eq(orders.id, o.id));
      const capture = rawCapture("payment.captured", o, lineTotalPaise(o), "INR");
      const refundPayment = MockPaymentProvider.prototype.refundPayment;
      const receipts: Array<string | undefined> = [];
      MockPaymentProvider.prototype.refundPayment = async function (input) {
        receipts.push(input.receipt);
        if (receipts.length === 1) throw new Error("transient refund failure");
        return refundPayment.call(this, input);
      };
      try {
        // Model the inbox's enclosing transaction: a 503 must roll back both
        // the failed claim and any failed-attempt customer notification.
        await assert.rejects(db.transaction((tx) => handlePaymentWebhook(tx, capture)), { statusCode: 503 });
        assert.equal((await reload(o.id)).status, "CANCELLED");
        assert.equal((await db.select().from(payments).where(and(
          eq(payments.orderId, o.id), eq(payments.kind, "REFUND"),
        ))).length, 0);

        await db.transaction((tx) => handlePaymentWebhook(tx, capture));
        assert.equal(receipts.length, 2);
        assert.ok(receipts[0]?.startsWith("term_"));
        assert.equal(receipts[0], receipts[1]);
        const claims = await db.select().from(payments).where(and(
          eq(payments.orderId, o.id), eq(payments.kind, "REFUND"),
        ));
        assert.equal(claims.length, 1);
        assert.equal(claims[0].status, "REFUNDED");
        // A later duplicate with an already-settled claim is not a failure.
        await db.transaction((tx) => handlePaymentWebhook(tx, capture));
        assert.equal(receipts.length, 2);
      } finally {
        MockPaymentProvider.prototype.refundPayment = refundPayment;
      }
    });

    it("marks the order paid and audits the gateway event", async () => {
      const o = await placeOrder();
      await handlePaymentWebhook(
        db,
        ev({ kind: "PAYMENT_CAPTURED", gatewayTxnId: o.gatewayTxnId!, paymentId: "pay_cap_1", amountPaise: lineTotalPaise(o) }),
      );
      assertPaidLike((await reload(o.id)).status);
      const audit = await db
        .select()
        .from(platformEventLedger)
        .where(and(eq(platformEventLedger.orderId, o.id), eq(platformEventLedger.eventName, "GATEWAY_PAYMENT_CAPTURED")));
      assert.equal(audit.length, 1);
    });

    it("acks a capture whose amount does not match, never marks it paid, and alerts ops", async () => {
      const o = await placeOrder();
      const r = (await handlePaymentWebhook(
        db,
        ev({ kind: "PAYMENT_CAPTURED", gatewayTxnId: o.gatewayTxnId!, paymentId: `${RUN}pay_short`, amountPaise: 1 }),
      )) as { ok: boolean; reason?: string };
      assert.equal(r.ok, true);
      assert.equal(r.reason, "amount_mismatch");
      assert.equal((await reload(o.id)).status, "AWAITING_PAYMENT");
      assert.equal((await outboxFor("PaymentOpsAlert", "paymentId", `${RUN}pay_short`)).length, 1);
    });
  });

  describe("PAYMENT_AUTHORIZED / PAYMENT_FAILED", () => {
    it("authorized moves AWAITING → CONFIRMING once; a repeat is a no-op", async () => {
      const o = await placeOrder();
      const e = ev({ kind: "PAYMENT_AUTHORIZED", gatewayTxnId: o.gatewayTxnId! });
      assert.equal(((await handlePaymentWebhook(db, e)) as { matched: number }).matched, 1);
      assert.equal((await reload(o.id)).status, "CONFIRMING_PAYMENT");
      assert.equal(((await handlePaymentWebhook(db, e)) as { matched: number }).matched, 0);
    });

    it("failed marks an unpaid order FAILED, records the charge failure, and notifies", async () => {
      const o = await placeOrder();
      const r = (await handlePaymentWebhook(db, ev({ kind: "PAYMENT_FAILED", gatewayTxnId: o.gatewayTxnId! }))) as { matched: number };
      assert.equal(r.matched, 1);
      assert.equal((await reload(o.id)).status, "FAILED");
      const charge = await db.query.payments.findFirst({
        where: and(eq(payments.orderId, o.id), eq(payments.kind, "CHARGE")),
      });
      assert.equal(charge?.status, "FAILED");
      assert.equal((await outboxFor("OrderPaymentFailed", "publicId", o.publicId)).length, 1);
    });

    it("a late 'failed' event never downgrades a paid order", async () => {
      const o = await paidOrder();
      const r = (await handlePaymentWebhook(db, ev({ kind: "PAYMENT_FAILED", gatewayTxnId: o.gatewayTxnId! }))) as { matched: number };
      assert.equal(r.matched, 0);
      assertPaidLike((await reload(o.id)).status);
    });

    it("failed for an unknown link is retained for inbox retry", async () => {
      await assert.rejects(handlePaymentWebhook(db, ev({ kind: "PAYMENT_FAILED", gatewayTxnId: "plink_nope" })), { statusCode: 503 });
    });
  });

  describe("REFUND_PROCESSED / REFUND_FAILED", () => {
    const dashboardRefund = (o: Order, refundId: string, amount: number, pinned = false) =>
      classifyPaymentWebhook({
        event: "refund.processed",
        payload: { refund: { entity: {
          id: refundId, payment_id: `pay_${o.publicId}`, amount,
          ...(pinned ? { notes: { orderPublicId: o.publicId } } : {}),
        } } },
      });

    it("raw payment-id-only partial refunds preserve payout and reconcile cumulative concurrent refunds exactly once", async () => {
      const o = await paidOrder();
      await db.update(orders).set({ cookPayoutPaise: 4321 }).where(eq(orders.id, o.id));
      const first = dashboardRefund(o, `${RUN}rfnd_partial_${o.id}`, 1000);
      await Promise.all([handlePaymentWebhook(db, first), handlePaymentWebhook(db, first)]);
      let current = await reload(o.id);
      assertPaidLike(current.status);
      assert.equal(current.cookPayoutPaise, 4321);
      assert.equal(current.refundLiability, null);
      assert.equal(current.settlementHold, true);
      assert.equal((await outboxFor("OrderRefunded", "publicId", o.publicId)).length, 0);
      const refunds = await db.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.kind, "REFUND")));
      assert.equal(refunds.length, 1);
      assert.equal(refunds[0].amountPaise, 1000);
      const rest = dashboardRefund(o, `${RUN}rfnd_remainder_${o.id}`, lineTotalPaise(o) - 1000);
      await Promise.all([handlePaymentWebhook(db, rest), handlePaymentWebhook(db, rest)]);
      current = await reload(o.id);
      assert.equal(current.status, "REFUNDED");
      assert.equal(current.cookPayoutPaise, 0);
      assert.equal((await outboxFor("OrderRefunded", "publicId", o.publicId)).length, 1);
      const total = await db.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.kind, "REFUND")));
      assert.equal(total.reduce((n, p) => n + p.amountPaise, 0), lineTotalPaise(o));
    });

    it("a raw pinned dashboard partial refund holds only that line without full-refund semantics", async () => {
      const a = await paidOrder();
      const b = await paidOrder();
      await db.update(orders).set({ gatewayTxnId: a.gatewayTxnId, cookPayoutPaise: 4567 }).where(eq(orders.id, b.id));
      await handlePaymentWebhook(db, dashboardRefund(b, `${RUN}rfnd_pinned_raw_${b.id}`, 1000, true));
      assertPaidLike((await reload(a.id)).status);
      const current = await reload(b.id);
      assertPaidLike(current.status);
      assert.equal(current.cookPayoutPaise, 4567);
      assert.equal(current.settlementHold, true);
      assert.equal((await outboxFor("OrderRefunded", "publicId", b.publicId)).length, 0);
    });

    it("a raw payment id expands to siblings for a full shared refund", async () => {
      const a = await paidOrder();
      const b = await paidOrder();
      await db.update(orders).set({ gatewayTxnId: a.gatewayTxnId }).where(eq(orders.id, b.id));
      const e = dashboardRefund(a, `${RUN}rfnd_shared_raw_${a.id}`, lineTotalPaise(a) + lineTotalPaise(b));
      await Promise.all([handlePaymentWebhook(db, e), handlePaymentWebhook(db, e)]);
      assert.equal((await reload(a.id)).status, "REFUNDED");
      assert.equal((await reload(b.id)).status, "REFUNDED");
      const refunds = await db.select().from(payments).where(eq(payments.gatewayTxnId, e.refundId!));
      assert.equal(refunds.length, 2);
      assert.equal(refunds.reduce((n, p) => n + p.amountPaise, 0), e.amountPaise);
    });

    it("resolves checkout references and alerts unallocated shared partial refunds", async () => {
      const a = await paidOrder();
      const b = await paidOrder();
      const checkoutId = `CHK-${RUN}${a.id}`;
      await db.update(orders).set({ checkoutId, gatewayTxnId: a.gatewayTxnId }).where(sql`${orders.id} in (${a.id}, ${b.id})`);
      const e = classifyPaymentWebhook({
        event: "refund.processed",
        payload: { refund: { entity: {
          id: `${RUN}rfnd_chk_${a.id}`, amount: 1000, notes: { orderPublicId: checkoutId },
        } } },
      });
      await Promise.all([handlePaymentWebhook(db, e), handlePaymentWebhook(db, e)]);
      for (const id of [a.id, b.id]) {
        assertPaidLike((await reload(id)).status);
        assert.equal((await reload(id)).settlementHold, true);
      }
      const refunds = await db.select().from(payments).where(eq(payments.gatewayTxnId, e.refundId!));
      assert.equal(refunds.length, 1);
      assert.equal(refunds[0].amountPaise, 1000);
      assert.equal((await outboxFor("PaymentOpsAlert", "refundId", e.refundId!)).length, 1);
    });

    it("missing or excessive dashboard amounts never terminally refund a line", async () => {
      const o = await paidOrder();
      for (const amount of [undefined, lineTotalPaise(o) + 1]) {
        await handlePaymentWebhook(db, classifyPaymentWebhook({
          event: "refund.processed",
          payload: { refund: { entity: {
            id: `${RUN}rfnd_invalid_${o.id}_${amount}`, payment_id: `pay_${o.publicId}`, amount,
          } } },
        }));
        assertPaidLike((await reload(o.id)).status);
        assert.equal((await reload(o.id)).settlementHold, true);
      }
    });

    it("raw refund failures update our matching bookkeeping, alert ops, and cannot downgrade success", async () => {
      const o = await paidOrder();
      const receipt = `lm_${o.id}_FOOD_ONLY`;
      const [refund] = await db.insert(payments).values({
        orderId: o.id, kind: "REFUND", amountPaise: 1000, status: "PENDING", idempotencyKey: receipt,
      }).returning();
      const refundId = `${RUN}rfnd_failed_raw_${o.id}`;
      const failed = classifyPaymentWebhook({
        event: "refund.failed",
        payload: { refund: { entity: { id: refundId, receipt, payment_id: `pay_${o.publicId}`, amount: 1000 } } },
      });
      await handlePaymentWebhook(db, failed);
      let current = await db.query.payments.findFirst({ where: eq(payments.id, refund.id) });
      assert.equal(current?.status, "FAILED");
      assert.equal(current?.gatewayTxnId, refundId);
      assert.equal((await outboxFor("PaymentOpsAlert", "refundId", refundId)).length, 1);
      const notifications = await db.select().from(outbox).where(and(
        eq(outbox.eventName, "OrderRefundFailed"), sql`${outbox.payload}->>'refundId' = ${refundId}`,
      ));
      assert.equal(notifications.length, 1);
      assert.deepEqual({
        orderId: notifications[0].payload.orderId,
        publicId: notifications[0].payload.publicId,
        customerMobile: notifications[0].payload.customerMobile,
        refundId: notifications[0].payload.refundId,
      }, { orderId: o.id, publicId: o.publicId, customerMobile: o.customerMobile, refundId });
      await handlePaymentWebhook(db, failed);
      assert.equal((await outboxFor("OrderRefundFailed", "refundId", refundId)).length, 1);
      await handlePaymentWebhook(db, dashboardRefund(o, refundId, 1000));
      await handlePaymentWebhook(db, failed);
      current = await db.query.payments.findFirst({ where: eq(payments.id, refund.id) });
      assert.equal(current?.status, "REFUNDED");
      assert.equal((await outboxFor("OrderRefundFailed", "refundId", refundId)).length, 1);
      assertPaidLike((await reload(o.id)).status);
    });

    it("unknown raw refunds remain retryable instead of losing the creation race", async () => {
      const refundId = `${RUN}rfnd_unknown_raw`;
      await assert.rejects(handlePaymentWebhook(db, classifyPaymentWebhook({
        event: "refund.processed",
        payload: { refund: { entity: { id: refundId, payment_id: `${RUN}pay_unknown`, amount: 1000 } } },
      })), { statusCode: 503 });
    });

    it("reconciles an orphan refund when its captured payment reference is later stored", async () => {
      const o = await placeOrder();
      const paymentId = `${RUN}pay_refund_race_${o.id}`;
      const refund = classifyPaymentWebhook({
        event: "refund.processed",
        payload: { refund: { entity: {
          id: `${RUN}rfnd_race_${o.id}`, payment_id: paymentId, amount: lineTotalPaise(o),
        } } },
      });
      await assert.rejects(handlePaymentWebhook(db, refund), { statusCode: 503 });
      await markOrderPaid(db, { gatewayTxnId: o.gatewayTxnId!, paymentId });
      await handlePaymentWebhook(db, refund);
      assert.equal((await reload(o.id)).status, "REFUNDED");
    });

    it("a gateway refund on a paid order refunds it, holds settlement, and notifies once", async () => {
      const o = await paidOrder();
      const e = ev({ kind: "REFUND_PROCESSED", gatewayTxnId: o.gatewayTxnId!, refundId: `rfnd_${o.id}`, amountPaise: lineTotalPaise(o) });
      const r = (await handlePaymentWebhook(db, e)) as { matched: number };
      assert.equal(r.matched, 1);
      const after1 = await reload(o.id);
      assert.equal(after1.status, "REFUNDED");
      assert.equal(after1.settlementHold, true);
      const refunds = await db.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.kind, "REFUND")));
      assert.equal(refunds.length, 1);
      assert.equal(refunds[0].amountPaise, lineTotalPaise(o));
      assert.equal((await outboxFor("OrderRefunded", "publicId", o.publicId)).length, 1);

      // Razorpay redelivers the same refund webhook — must ack, not error, and not duplicate.
      await handlePaymentWebhook(db, e);
      const again = await db.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.kind, "REFUND")));
      assert.equal(again.length, 1);
      assert.equal((await outboxFor("OrderRefunded", "publicId", o.publicId)).length, 1);
    });

    it("a refund webhook for an order that was never paid is audited only", async () => {
      const o = await placeOrder();
      const r = (await handlePaymentWebhook(db, ev({ kind: "REFUND_PROCESSED", gatewayTxnId: o.gatewayTxnId!, refundId: "rfnd_unpaid" }))) as { matched: number };
      assert.equal(r.matched, 0);
      assert.equal((await reload(o.id)).status, "AWAITING_PAYMENT");
    });

    it("our own refund's webhook only flips its REFUND row — no duplicate row, no extra order changes", async () => {
      const o = await paidOrder();
      const [own] = await db
        .insert(payments)
        .values({
          orderId: o.id,
          kind: "REFUND",
          amountPaise: 4000,
          status: "PENDING",
          gatewayTxnId: `${RUN}rfnd_own_${o.id}`,
          idempotencyKey: `lm_${o.id}_FOOD_ONLY`,
        })
        .returning();
      const r = (await handlePaymentWebhook(
        db,
        ev({ kind: "REFUND_PROCESSED", event: "refund.processed", gatewayTxnId: o.gatewayTxnId!, refundReceipt: `lm_${o.id}_FOOD_ONLY`, refundId: `${RUN}rfnd_own_${o.id}`, amountPaise: 4000 }),
      )) as { source?: string };
      assert.equal(r.source, "own_refund");
      const rows = await db.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.kind, "REFUND")));
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, own.id);
      assert.equal(rows[0].status, "REFUNDED");
      assertPaidLike((await reload(o.id)).status);
    });

    it("a partial dashboard refund on a shared week payment never refunds every sibling day", async () => {
      const a = await paidOrder();
      const b = await paidOrder();
      const shared = `${RUN}plink_week_${a.id}`;
      await db.update(orders).set({ gatewayTxnId: shared }).where(sql`${orders.id} in (${a.id}, ${b.id})`);

      const ambiguous = (await handlePaymentWebhook(
        db,
        ev({ kind: "REFUND_PROCESSED", gatewayTxnId: shared, refundId: `${RUN}rfnd_part_${a.id}`, amountPaise: 1000 }),
      )) as { matched: number; ambiguous?: boolean };
      assert.equal(ambiguous.matched, 0);
      assert.equal(ambiguous.ambiguous, true);
      assertPaidLike((await reload(a.id)).status);
      assertPaidLike((await reload(b.id)).status);
      assert.equal((await outboxFor("PaymentOpsAlert", "refundId", `${RUN}rfnd_part_${a.id}`)).length, 1);

      const pinned = (await handlePaymentWebhook(
        db,
        ev({ kind: "REFUND_PROCESSED", gatewayTxnId: shared, orderPublicId: b.publicId, refundId: `${RUN}rfnd_pin_${b.id}`, amountPaise: 1000 }),
      )) as { matched: number };
      assert.equal(pinned.matched, 1);
      assertPaidLike((await reload(b.id)).status);
      assert.equal((await reload(b.id)).settlementHold, true);
      assertPaidLike((await reload(a.id)).status);
    });

    it("refund.created that is still pending waits for refund.processed", async () => {
      const o = await paidOrder();
      const r = (await handlePaymentWebhook(
        db,
        ev({ kind: "REFUND_PROCESSED", event: "refund.created", status: "pending", gatewayTxnId: o.gatewayTxnId!, refundId: `${RUN}rfnd_pend_${o.id}` }),
      )) as { pending?: boolean };
      assert.equal(r.pending, true);
      assertPaidLike((await reload(o.id)).status);
    });

    it("refund failed raises an ops event", async () => {
      const o = await paidOrder();
      await handlePaymentWebhook(db, ev({ kind: "REFUND_FAILED", refundId: RUN + "rfnd_fail", orderPublicId: o.publicId }));
      assert.equal((await outboxFor("PaymentOpsAlert", "refundId", RUN + "rfnd_fail")).length, 1);
    });

    it("unknown refund failures retry until local bookkeeping is available", async () => {
      await assert.rejects(handlePaymentWebhook(db, classifyPaymentWebhook({
        event: "refund.failed",
        payload: { refund: { entity: {
          id: `${RUN}rfnd_failure_orphan`, payment_id: `${RUN}pay_failure_orphan`, amount: 1000,
        } } },
      })), { statusCode: 503 });
    });
  });

  describe("cook payouts (Route transfers / payouts)", () => {
    async function settlementRow(gatewayBatchId: string | null) {
      // Pick a business date this cook has no settlement for (reruns share the DB).
      let date = "";
      for (let i = 0; i < 50 && !date; i++) {
        const d = `2018-${String(Math.floor(Math.random() * 12) + 1).padStart(2, "0")}-${String(Math.floor(Math.random() * 27) + 1).padStart(2, "0")}`;
        const taken = await db.query.settlements.findFirst({
          where: and(eq(settlements.cookId, cookId), eq(settlements.businessDate, d)),
        });
        if (!taken) date = d;
      }
      assert.ok(date, "no free settlement date");
      const [row] = await db
        .insert(settlements)
        .values({ cookId, businessDate: date, grossPaise: 10000, feesPaise: 0, clawbackPaise: 0, netPaise: 10000, orderCount: 1, gatewayBatchId, status: "TRANSFER_INITIATED" })
        .returning();
      return row;
    }

    it("matches by transfer id, updates status, and writes the cook ledger", async () => {
      const s = await settlementRow(`trf_${Date.now()}`);
      const r = (await handlePaymentWebhook(db, ev({ kind: "TRANSFER_PROCESSED", transferId: s.gatewayBatchId!, utr: "UTR1", amountPaise: 10000 }))) as { matched: number };
      assert.equal(r.matched, 1);
      const row = (await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!;
      assert.equal(row.status, "TRANSFER_PROCESSED");
      const ledger = await db.select().from(cookLedger).where(eq(cookLedger.settlementId, s.id));
      assert.equal(ledger.length, 1);
      assert.match(ledger[0].note ?? "", /UTR UTR1/);
    });

    it("reconciles an accepted-transfer marker from its webhook notes", async () => {
      const s = await settlementRow(null);
      const attemptRef = `eod_${s.id}_${s.businessDate.replaceAll("-", "")}_1_10000`;
      const transferId = `${RUN}trf_reconciled_${s.id}`;
      await db
        .update(settlements)
        .set({ gatewayBatchId: attemptRef, status: "PENDING_TRANSFER" })
        .where(eq(settlements.id, s.id));

      await handlePaymentWebhook(
        db,
        ev({
          kind: "TRANSFER_PROCESSED",
          transferId,
          amountPaise: 10000,
          notes: { settlementId: String(s.id), attemptRef },
        }),
      );

      const reconciled = (await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!;
      assert.equal(reconciled.gatewayBatchId, transferId);
      assert.equal(reconciled.status, "TRANSFER_PROCESSED");
      assert.equal(reconciled.paidPaise, 10000);
    });

    it("falls back to notes.settlementId (appended transfers)", async () => {
      const s = await settlementRow("first_transfer_id");
      const r = (await handlePaymentWebhook(
        db,
        ev({ kind: "PAYOUT_FAILED", payoutId: "pout_unmatched", notes: { settlementId: String(s.id) } }),
      )) as { matched: number };
      assert.equal(r.matched, 1);
      assert.equal((await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!.status, "PAYOUT_FAILED");
    });

    it("an unmatched payout remains retryable until its settlement is available", async () => {
      await assert.rejects(handlePaymentWebhook(db, ev({ kind: "PAYOUT_REVERSED", payoutId: RUN + "pout_ghost" })), { statusCode: 503 });
    });

    it("TRANSFER_FAILED and PAYOUT_PROCESSED update the status", async () => {
      const a = await settlementRow(`trf_f_${Date.now()}`);
      await db.update(settlements).set({ paidPaise: 10000 }).where(eq(settlements.id, a.id));
      await handlePaymentWebhook(db, ev({ kind: "TRANSFER_FAILED", transferId: a.gatewayBatchId!, amountPaise: 10000 }));
      assert.equal((await db.query.settlements.findFirst({ where: eq(settlements.id, a.id) }))!.status, "TRANSFER_FAILED");
      const b = await settlementRow(`pout_${Date.now()}`);
      await handlePaymentWebhook(db, ev({ kind: "PAYOUT_PROCESSED", payoutId: b.gatewayBatchId! }));
      assert.equal((await db.query.settlements.findFirst({ where: eq(settlements.id, b.id) }))!.status, "PAYOUT_PROCESSED");
    });
  });

  describe("money safety: bounced transfers and disputes", () => {
    it("retries an orphan dispute without committing empty bookkeeping, then holds the resolved payment", async () => {
      const o = await paidOrder();
      const paymentId = `${RUN}pay_dispute_race_${o.id}`;
      const disputeId = `${RUN}disp_race_${o.id}`;
      const dispute = classifyPaymentWebhook({
        event: "payment.dispute.created",
        payload: { dispute: { entity: { id: disputeId, payment_id: paymentId, amount: 1000 } } },
      });
      await assert.rejects(handlePaymentWebhook(db, dispute), { statusCode: 503 });
      assert.equal(await db.query.paymentDisputes.findFirst({ where: eq(paymentDisputes.gatewayDisputeId, disputeId) }), undefined);
      await db.update(payments).set({ rawPayload: { razorpayPaymentId: paymentId } })
        .where(and(eq(payments.orderId, o.id), eq(payments.kind, "CHARGE")));
      await handlePaymentWebhook(db, dispute);
      assert.equal((await reload(o.id)).settlementHold, true);
      const stored = await db.query.paymentDisputes.findFirst({ where: eq(paymentDisputes.gatewayDisputeId, disputeId) });
      assert.deepEqual(stored?.orderIds, [o.id]);
      assert.deepEqual(stored?.heldOrderIds, [o.id]);
    });

    it("a failed Route transfer reopens exactly the bounced amount once, even if redelivered", async () => {
      const trf = `${RUN}trf_bounce_${Date.now()}`;
      let date = "";
      for (let i = 0; i < 50 && !date; i++) {
        const d = `2017-${String(Math.floor(Math.random() * 12) + 1).padStart(2, "0")}-${String(Math.floor(Math.random() * 27) + 1).padStart(2, "0")}`;
        const taken = await db.query.settlements.findFirst({
          where: and(eq(settlements.cookId, cookId), eq(settlements.businessDate, d)),
        });
        if (!taken) date = d;
      }
      const [s] = await db
        .insert(settlements)
        .values({ cookId, businessDate: date, grossPaise: 10000, feesPaise: 0, clawbackPaise: 0, netPaise: 10000, paidPaise: 10000, orderCount: 1, gatewayBatchId: trf, status: "COMPLETED" })
        .returning();
      const failedTransfer = (id: string, amount?: number) => classifyPaymentWebhook({
        event: "transfer.failed",
        payload: { transfer: { entity: {
          id, amount, notes: { settlementId: String(s.id) },
        } } },
      });
      const e = failedTransfer(`${trf}_appended`, 3000);
      await Promise.all([handlePaymentWebhook(db, e), handlePaymentWebhook(db, e)]);
      const row = (await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!;
      assert.equal(row.status, "TRANSFER_FAILED");
      assert.equal(row.paidPaise, 7000);
      const ledger = await db.select().from(cookLedger).where(eq(cookLedger.settlementId, s.id));
      assert.equal(ledger.length, 1);
      assert.equal(ledger[0].amountPaise, 3000);

      // Refs containing another ref (and SQL LIKE wildcard characters) are distinct.
      await handlePaymentWebhook(db, failedTransfer(`${trf}_appended_suffix`, 2000));
      assert.equal((await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!.paidPaise, 5000);
      const missing = failedTransfer(`${trf}_unknown`);
      await handlePaymentWebhook(db, missing);
      assert.equal((await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!.paidPaise, 5000);
      assert.equal((await outboxFor("PaymentOpsAlert", "transferId", `${trf}_unknown`)).length, 1);
      // An unresolved event must not poison deduplication when its amount is later established.
      await handlePaymentWebhook(db, failedTransfer(`${trf}_unknown`, 1000));
      assert.equal((await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!.paidPaise, 4000);
      await handlePaymentWebhook(db, failedTransfer(`${trf}_oversized`, 9000));
      assert.equal((await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!.paidPaise, 4000);
      // Concurrent distinct failures must read the balance after acquiring the row lock.
      await Promise.all([
        handlePaymentWebhook(db, failedTransfer(`${trf}_concurrent_a`, 2500)),
        handlePaymentWebhook(db, failedTransfer(`${trf}_concurrent_b`, 2500)),
      ]);
      assert.equal((await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!.paidPaise, 1500);
      const lateProcessed = classifyPaymentWebhook({
        event: "transfer.processed",
        payload: { transfer: { entity: {
          id: `${trf}_appended`, amount: 3000, notes: { settlementId: String(s.id) },
        } } },
      });
      await handlePaymentWebhook(db, lateProcessed);
      const afterLate = (await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!;
      assert.equal(afterLate.status, "TRANSFER_FAILED");
      assert.equal(afterLate.paidPaise, 1500);

      // A linked-account payout failure does not reopen: the money already left the platform.
      const p = `${RUN}pout_keep_${Date.now()}`;
      await db.update(settlements).set({ paidPaise: 10000, gatewayBatchId: p }).where(eq(settlements.id, s.id));
      await handlePaymentWebhook(db, ev({ kind: "PAYOUT_FAILED", payoutId: p, amountPaise: 10000 }));
      assert.equal((await db.query.settlements.findFirst({ where: eq(settlements.id, s.id) }))!.paidPaise, 10000);
    });

    it("a won dispute retains holds for ops because a shared hold boolean cannot establish ownership", async () => {
      const a = await paidOrder();
      const b = await paidOrder();
      await db.update(orders).set({ status: "DELIVERED" }).where(eq(orders.id, a.id));
      await db.update(orders).set({ status: "DELIVERED", settlementHold: true }).where(eq(orders.id, b.id));
      const shared = `${RUN}plink_disp_${a.id}`;
      await db.update(orders).set({ gatewayTxnId: shared }).where(sql`${orders.id} in (${a.id}, ${b.id})`);
      const disputeId = `${RUN}disp_${a.id}`;

      const opened = (await handlePaymentWebhook(
        db,
        ev({ kind: "DISPUTE", event: "payment.dispute.created", status: "created", disputeId, gatewayTxnId: shared, amountPaise: 9000 }),
      )) as { held: number };
      assert.equal(opened.held, 1);
      assert.equal((await reload(a.id)).settlementHold, true);
      assert.equal((await outboxFor("PaymentOpsAlert", "disputeId", disputeId)).length, 1);

      await handlePaymentWebhook(db, ev({ kind: "DISPUTE", event: "payment.dispute.won", status: "won", disputeId, gatewayTxnId: shared }));
      assert.equal((await reload(a.id)).settlementHold, true);
      // b was already held (e.g. a ticket) — the dispute must not release it.
      assert.equal((await reload(b.id)).settlementHold, true);
    });

    it("raw concurrent disputes preserve both records and never clear another dispute or manual hold", async () => {
      const o = await paidOrder();
      await db.update(orders).set({ status: "DELIVERED" }).where(eq(orders.id, o.id));
      const firstId = `${RUN}disp_concurrent_a_${o.id}`;
      const secondId = `${RUN}disp_concurrent_b_${o.id}`;
      const dispute = (id: string, status: string) => classifyPaymentWebhook({
        event: `payment.dispute.${status}`,
        payload: { dispute: { entity: { id, payment_id: `pay_${o.publicId}`, amount: lineTotalPaise(o) } } },
      });
      await Promise.all([
        handlePaymentWebhook(db, dispute(firstId, "created")),
        handlePaymentWebhook(db, dispute(firstId, "created")),
        handlePaymentWebhook(db, dispute(secondId, "created")),
      ]);
      assert.equal((await reload(o.id)).settlementHold, true);
      // Simulate an administrator renewing the shared hold after dispute creation.
      await db.update(orders).set({ settlementHold: true, updatedAt: new Date() }).where(eq(orders.id, o.id));
      await handlePaymentWebhook(db, dispute(firstId, "won"));
      assert.equal((await reload(o.id)).settlementHold, true);
      assert.ok((await outboxFor("PaymentOpsAlert", "disputeId", firstId)).length >= 2);
      await handlePaymentWebhook(db, dispute(secondId, "lost"));
      await handlePaymentWebhook(db, dispute(secondId, "closed"));
      await handlePaymentWebhook(db, dispute(secondId, "won"));
      await handlePaymentWebhook(db, dispute(secondId, "created"));
      const lost = await db.query.paymentDisputes.findFirst({ where: eq(paymentDisputes.gatewayDisputeId, secondId) });
      assert.equal(lost?.status, "lost");
      assert.equal(lost?.amountPaise, lineTotalPaise(o));
      assert.deepEqual(lost?.orderIds, [o.id]);
      assert.equal((await reload(o.id)).settlementHold, true);
    });

    it("terminal dispute outcomes arriving before created are not reopened; closed alone is not a win", async () => {
      const o = await paidOrder();
      const disputeId = `${RUN}disp_first_won_${o.id}`;
      const dispute = (id: string, status: string) => classifyPaymentWebhook({
        event: `payment.dispute.${status}`,
        payload: { dispute: { entity: { id, payment_id: `pay_${o.publicId}`, amount: 1000 } } },
      });
      await handlePaymentWebhook(db, dispute(disputeId, "won"));
      await handlePaymentWebhook(db, dispute(disputeId, "created"));
      await handlePaymentWebhook(db, dispute(disputeId, "under_review"));
      assert.equal((await db.query.paymentDisputes.findFirst({ where: eq(paymentDisputes.gatewayDisputeId, disputeId) }))?.status, "won");
      assert.equal((await reload(o.id)).settlementHold, false);
      const closedId = `${RUN}disp_first_closed_${o.id}`;
      await handlePaymentWebhook(db, dispute(closedId, "closed"));
      assert.equal((await db.query.paymentDisputes.findFirst({ where: eq(paymentDisputes.gatewayDisputeId, closedId) }))?.status, "closed");
      assert.equal((await reload(o.id)).settlementHold, true);
      await handlePaymentWebhook(db, dispute(disputeId, "lost"));
      assert.equal((await db.query.paymentDisputes.findFirst({ where: eq(paymentDisputes.gatewayDisputeId, disputeId) }))?.status, "lost");
      assert.equal((await reload(o.id)).settlementHold, true);
    });
  });

  describe("platform settlement, Route account, ignored events", () => {
    it("platform settlement is queued for ops", async () => {
      const r = await handlePaymentWebhook(db, ev({ kind: "SETTLEMENT_PROCESSED", settlementGatewayId: RUN + "setl", utr: "AXIS9" }));
      assert.deepEqual(r, { ok: true, kind: "SETTLEMENT_PROCESSED", utr: "AXIS9" });
      assert.equal((await outboxFor("PlatformSettlementProcessed", "settlementGatewayId", RUN + "setl")).length, 1);
    });

    it("Route account events resolve the cook by linked account id", async () => {
      const acc = `acc_test_${Date.now()}`;
      const prev = (await db.query.cookProfiles.findFirst({ where: eq(cookProfiles.id, cookId) }))!.payoutBeneficiaryRef;
      await db.update(cookProfiles).set({ payoutBeneficiaryRef: acc }).where(eq(cookProfiles.id, cookId));
      try {
        const r = await handlePaymentWebhook(db, ev({ kind: "ROUTE_ACCOUNT", accountId: acc, status: "activated" }));
        assert.deepEqual(r, { ok: true, kind: "ROUTE_ACCOUNT", cookId, status: "activated" });
      } finally {
        await db.update(cookProfiles).set({ payoutBeneficiaryRef: prev }).where(eq(cookProfiles.id, cookId));
      }
    });

    it("unknown events are acknowledged as IGNORED", async () => {
      const r = await handlePaymentWebhook(db, ev({ kind: "IGNORED", event: "invoice.paid" }));
      assert.deepEqual(r, { ok: true, kind: "IGNORED", event: "invoice.paid" });
    });
  });

  describe("POST /payments/confirm-return", () => {
    const confirm = (payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/payments/confirm-return", payload });

    async function withLinkStatus<T>(
      Provider: typeof MockPaymentProvider | typeof RazorpayPaymentProvider,
      impl: () => Promise<{ status: string; paymentId: string | null; amountPaise?: number }>,
      fn: () => Promise<T>,
    ) {
      const proto = Provider.prototype as { getPaymentLinkStatus?: unknown };
      const real = proto.getPaymentLinkStatus;
      proto.getPaymentLinkStatus = impl;
      try {
        return await fn();
      } finally {
        proto.getPaymentLinkStatus = real;
      }
    }

    it("404 for an unknown order", async () => {
      assert.equal((await confirm({ publicId: "LM-DOESNOTEXIST" })).statusCode, 404);
    });

    it("an already-paid order short-circuits without calling the gateway", async () => {
      const o = await paidOrder();
      const res = await confirm({ publicId: o.publicId });
      assert.equal(res.statusCode, 200);
      assertPaidLike(res.json().status);
    });

    it("refuses a payment link that is not the one stored on the order", async () => {
      const o = await placeOrder();
      const res = await confirm({ publicId: o.publicId, paymentLinkId: "plink_attacker" });
      assert.equal(res.statusCode, 400);
    });

    it("400 when the order has no payment link", async () => {
      const o = await placeOrder();
      await db.update(orders).set({ gatewayTxnId: null }).where(eq(orders.id, o.id));
      assert.equal((await confirm({ publicId: o.publicId })).statusCode, 400);
    });

    it("stays pending (never trusts the client) when the link is unpaid or the gateway errors", async () => {
      const o = await placeOrder();
      const created = await withLinkStatus(MockPaymentProvider, async () => ({ status: "created", paymentId: null }), () =>
        confirm({ publicId: o.publicId, linkStatus: "paid" }),
      );
      assert.equal(created.json().pending, true);
      const errored = await withLinkStatus(MockPaymentProvider, async () => { throw new Error("gateway down"); }, () =>
        confirm({ publicId: o.publicId }),
      );
      assert.equal(errored.json().pending, true);
      assert.equal((await reload(o.id)).status, "AWAITING_PAYMENT");
    });

    it("409 when the gateway amount differs; marks paid when it matches", async () => {
      const o = await placeOrder();
      const wrong = await withLinkStatus(MockPaymentProvider, async () => ({ status: "paid", paymentId: "pay_w", amountPaise: 1 }), () =>
        confirm({ publicId: o.publicId }),
      );
      assert.equal(wrong.statusCode, 409);
      const right = await withLinkStatus(
        MockPaymentProvider,
        async () => ({ status: "paid", paymentId: "pay_r", amountPaise: lineTotalPaise(o) }),
        () => confirm({ publicId: o.publicId }),
      );
      assert.equal(right.statusCode, 200, right.body);
      assertPaidLike((await reload(o.id)).status);
    });

    it("marks paid for a UPI QR gatewayTxnId when status resolves paid", async () => {
      const o = await placeOrder();
      const qrId = `qr_${RUN}${o.id}`;
      await db.update(orders).set({ gatewayTxnId: qrId }).where(eq(orders.id, o.id));
      const res = await withLinkStatus(
        MockPaymentProvider,
        async () => ({ status: "paid", paymentId: "pay_qr", amountPaise: lineTotalPaise(o) }),
        () => confirm({ publicId: o.publicId }),
      );
      assert.equal(res.statusCode, 200, res.body);
      assertPaidLike((await reload(o.id)).status);
    });

    it("admin reconcile-payment pulls gateway status and marks paid", async () => {
      const admin = await loginAdmin(app);
      const o = await placeOrder();
      const res = await withLinkStatus(
        MockPaymentProvider,
        async () => ({ status: "paid", paymentId: "pay_adm", amountPaise: lineTotalPaise(o) }),
        () =>
          app.inject({
            method: "POST",
            url: `/admin/orders/${o.publicId}/reconcile-payment`,
            headers: admin.headers,
            payload: {},
          }),
      );
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().ok, true);
      assertPaidLike((await reload(o.id)).status);
    });

    it("live gateway: a missing or mismatched amount is refused", async () => {
      const o = await placeOrder();
      process.env.MOCK_PAYMENTS = "false";
      try {
        const missing = await withLinkStatus(RazorpayPaymentProvider, async () => ({ status: "paid", paymentId: "pay_m" }), () =>
          confirm({ publicId: o.publicId }),
        );
        assert.equal(missing.statusCode, 409);
        const mismatch = await withLinkStatus(
          RazorpayPaymentProvider,
          async () => ({ status: "paid", paymentId: "pay_x", amountPaise: lineTotalPaise(o) + 100 }),
          () => confirm({ publicId: o.publicId }),
        );
        assert.equal(mismatch.statusCode, 409);
      } finally {
        process.env.MOCK_PAYMENTS = "true";
      }
      assert.equal((await reload(o.id)).status, "AWAITING_PAYMENT");
    });
  });

  describe("POST /payments/mock-confirm guards", () => {
    it("rejects non-mock ids, and is disabled when payments are live", async () => {
      const bad = await app.inject({ method: "POST", url: "/payments/mock-confirm", payload: { gatewayTxnId: "plink_real" } });
      assert.equal(bad.statusCode, 400);
      process.env.MOCK_PAYMENTS = "false";
      try {
        const live = await app.inject({ method: "POST", url: "/payments/mock-confirm", payload: { gatewayTxnId: "mock_txn_x" } });
        assert.equal(live.statusCode, 403);
      } finally {
        process.env.MOCK_PAYMENTS = "true";
      }
    });
  });
});
