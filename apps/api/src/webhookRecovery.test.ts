import "dotenv/config";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import {
  closeDb, createDb, cookProfiles, orders, outbox, payments, waInboundDedupe,
  webhookInbox, whatsappDeliveryEvents,
} from "@localmeals/db";
import {
  getPaymentProvider,
  MockLogisticsProvider,
  MockPaymentProvider,
  resetWhatsAppProvider,
  setLogisticsProvider,
  resetLogisticsProvider,
} from "@localmeals/adapters";
import { lineGatewayPaise } from "@localmeals/domain";
import { buildApp } from "./app.js";
import { dispatchViaPartner } from "./services/partnerLogistics.js";
import { advanceOrderKitchenStatus } from "./services/cookOps.js";
import { getFeatureFlags, setFeatureFlag } from "./services/featureFlags.js";
import { dispatchStoredWebhook } from "./services/webhookDispatch.js";
import { processStoredWebhook, receiveWebhook } from "./services/webhookInbox.js";
import { processWaInboundOnce } from "./services/waInboundDedupe.js";

process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_AUTH = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.INTERNAL_JOB_TOKEN = "webhook-recovery-test-token";
resetWhatsAppProvider();

describe("durable webhook recovery", () => {
  const db = createDb();
  const app = buildApp(db);
  const headers = { "x-internal-token": "webhook-recovery-test-token", "x-job-caller": "worker" };
  before(async () => { await app.ready(); });
  after(async () => { await app.close(); await closeDb(db); });
  const receipt = (id: number) => db.query.webhookInbox.findFirst({ where: eq(webhookInbox.id, id) });
  const reload = (id: number) => db.query.orders.findFirst({ where: eq(orders.id, id) });
  const orderNotifications = (id: number) => db.select().from(outbox)
    .where(sql`${outbox.eventName} = 'OrderPaid' AND ${outbox.payload}->>'orderId' = ${String(id)}`);

  async function captureFixture(prefix = "recovery") {
    const template = await db.query.orders.findFirst();
    assert.ok(template, "seed an order fixture");
    const { id: _id, ...base } = template;
    const suffix = randomUUID().replaceAll("-", "");
    const [order] = await db.insert(orders).values({
      ...base, publicId: `LM-${suffix.slice(0, 12).toUpperCase()}`,
      gatewayTxnId: `plink_${prefix}_${suffix}`, status: "AWAITING_PAYMENT",
      checkoutId: null, settlementId: null, settlementHold: false,
      idempotencyKey: null, creditAppliedPaise: 0, convenienceFeePaise: 0,
    }).returning();
    await db.insert(payments).values({
      orderId: order.id, kind: "CHARGE", status: "CREATED",
      amountPaise: lineGatewayPaise(order), gatewayTxnId: order.gatewayTxnId,
    });
    const raw = JSON.stringify({
      event: "payment_link.paid",
      payload: {
        payment_link: { entity: { id: order.gatewayTxnId, amount_paid: lineGatewayPaise(order), reference_id: order.publicId } },
        payment: { entity: { id: `pay_${suffix}`, amount: lineGatewayPaise(order) } },
      },
    });
    return { order, raw };
  }

  it("recovers a received payment when the request died before processing, without provider redelivery", async () => {
    const { order, raw } = await captureFixture();
    const saved = await receiveWebhook(db, "razorpay", raw);
    assert.equal((await reload(order.id))?.status, "AWAITING_PAYMENT");
    for (let cycle = 0; cycle < 20 && (await receipt(saved.id))?.status !== "PROCESSED"; cycle += 1) {
      const res = await app.inject({ method: "POST", url: "/internal/ops/webhooks/retry", headers, payload: {} });
      assert.equal(res.statusCode, 200, res.body);
    }
    assert.equal((await receipt(saved.id))?.status, "PROCESSED");
    assert.ok(["PAID", "COOKING"].includes((await reload(order.id))!.status));
    assert.equal((await orderNotifications(order.id)).length, 1);
  });

  it("durably acknowledges and idempotently processes documented Shadowfax callbacks", async () => {
    const template = await db.query.orders.findFirst();
    assert.ok(template, "seed an order fixture");
    const { id: _id, ...base } = template;
    const publicId = `LM-${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
    const shipmentId = Number(`${Date.now()}${Math.floor(Math.random() * 10)}`);
    const [order] = await db.insert(orders).values({
      ...base,
      publicId,
      status: "ASSIGNING_RIDER",
      logisticsMode: "PARTNER",
      partnerShipmentId: String(shipmentId),
      partnerTrackingUrl: null,
      checkoutId: null,
      settlementId: null,
      settlementHold: false,
      idempotencyKey: null,
    }).returning();
    const raw = JSON.stringify({
      sfx_order_id: shipmentId,
      client_order_id: publicId,
      order_status: "DELIVERED",
      track_url: `https://track.shadowfax.in/orders/${shipmentId}`,
    });

    const previousSecret = process.env.LOGISTICS_WEBHOOK_SECRET;
    process.env.LOGISTICS_WEBHOOK_SECRET = "shadowfax-test-secret";
    try {
      const callback = await app.inject({
        method: "POST",
        url: "/webhooks/logistics",
        headers: {
          "content-type": "application/json",
          "x-logistics-secret": "shadowfax-test-secret",
        },
        payload: raw,
      });
      assert.equal(callback.statusCode, 200, callback.body);
      assert.equal(callback.json().queued, true);
      assert.equal((await reload(order.id))?.status, "ASSIGNING_RIDER");
      const saved = await db.query.webhookInbox.findFirst({
        where: and(eq(webhookInbox.provider, "logistics"), eq(webhookInbox.rawBody, raw)),
      });
      assert.ok(saved);
      const recovered = await app.inject({
        method: "POST",
        url: "/internal/ops/webhooks/retry",
        headers,
        payload: { webhookId: saved.id },
      });
      assert.equal(recovered.statusCode, 200, recovered.body);
      assert.equal(recovered.json().processed, 1);
      const delivered = await reload(order.id);
      assert.equal(delivered?.status, "DELIVERED");
      assert.equal(delivered?.partnerTrackingUrl, `https://track.shadowfax.in/orders/${shipmentId}`);
      const statuses = await db.select().from(outbox).where(sql`
        ${outbox.eventName} = 'OrderStatusChanged'
        AND ${outbox.payload}->>'orderId' = ${String(order.id)}
        AND ${outbox.payload}->>'toStatus' = 'DELIVERED'
      `);
      assert.equal(statuses.length, 1);
      const duplicate = await app.inject({
        method: "POST",
        url: "/webhooks/logistics",
        headers: {
          "content-type": "application/json",
          "x-logistics-secret": "shadowfax-test-secret",
        },
        payload: raw,
      });
      assert.equal(duplicate.statusCode, 200, duplicate.body);
      assert.equal(duplicate.json().queued, false);
      assert.equal((await reload(order.id))?.status, "DELIVERED");
      assert.equal((await db.select().from(outbox).where(sql`
        ${outbox.eventName} = 'OrderStatusChanged'
        AND ${outbox.payload}->>'orderId' = ${String(order.id)}
        AND ${outbox.payload}->>'toStatus' = 'DELIVERED'
      `)).length, 1);
    } finally {
      if (previousSecret === undefined) delete process.env.LOGISTICS_WEBHOOK_SECRET;
      else process.env.LOGISTICS_WEBHOOK_SECRET = previousSecret;
    }
  });

  it("reconciles delayed carrier callbacks using provider status without regressing order state", async () => {
    const template = await db.query.orders.findFirst();
    assert.ok(template, "seed an order fixture");
    const { id: _id, ...base } = template;
    const publicId = `LM-${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
    const provider = new MockLogisticsProvider();
    const shipment = await provider.createShipment({
      orderPublicId: publicId,
      pickupAddress: "Kitchen",
      dropAddress: "Customer",
      customerMobile: template.customerMobile,
      cookMobile: "+919800000001",
    });

    provider.setStatus(shipment.partnerShipmentId, "DELIVERED");
    const [order] = await db.insert(orders).values({
      ...base,
      publicId,
      status: "ASSIGNING_RIDER",
      logisticsMode: "PARTNER",
      partnerShipmentId: shipment.partnerShipmentId,
      partnerTrackingUrl: shipment.trackingUrl ?? null,
      partnerShipmentCheckedAt: null,
      checkoutId: null,
      settlementId: null,
      settlementHold: false,
      idempotencyKey: null,
    }).returning();
    setLogisticsProvider(provider);
    try {
      const reconciled = await app.inject({
        method: "POST",
        url: "/internal/ops/logistics/reconcile",
        headers,
        payload: {},
      });
      assert.equal(reconciled.statusCode, 200, reconciled.body);
      assert.ok(reconciled.json().reconciled >= 1);
      assert.equal((await reload(order.id))?.status, "DELIVERED");
      assert.ok((await reload(order.id))?.partnerShipmentCheckedAt);
    } finally {
      resetLogisticsProvider();
    }
  });

  it("only creates one carrier shipment for a paid PACKED order and blocks cook-confirmed delivery", async () => {
    const template = await db.query.orders.findFirst();
    assert.ok(template, "seed an order fixture");
    const cook = await db.query.cookProfiles.findFirst({
      where: eq(cookProfiles.id, template.cookId),
    });
    assert.ok(cook, "seed a cook fixture");
    const { id: _id, ...base } = template;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
    const [unpaid] = await db.insert(orders).values({
      ...base,
      publicId: `LM-${suffix}U`,
      status: "AWAITING_PAYMENT",
      logisticsMode: "SELF",
      partnerShipmentId: null,
      partnerTrackingUrl: null,
      partnerShipmentCheckedAt: null,
      checkoutId: null,
      settlementId: null,
      settlementHold: false,
      idempotencyKey: null,
    }).returning();
    const [packed] = await db.insert(orders).values({
      ...base,
      publicId: `LM-${suffix}P`,
      status: "PACKED",
      logisticsMode: "SELF",
      partnerShipmentId: null,
      partnerTrackingUrl: null,
      partnerShipmentCheckedAt: null,
      checkoutId: null,
      settlementId: null,
      settlementHold: false,
      idempotencyKey: null,
    }).returning();
    const previousFlag = (await getFeatureFlags(db)).partner_delivery_enabled;
    const provider = new MockLogisticsProvider();
    let createCalls = 0;
    const createShipment = provider.createShipment.bind(provider);
    provider.createShipment = async (input) => {
      createCalls += 1;
      return createShipment(input);
    };
    setLogisticsProvider(provider);
    await setFeatureFlag(db, { key: "partner_delivery_enabled", enabled: true, actor: "test" });
    try {
      await assert.rejects(() => dispatchViaPartner(db, unpaid, cook), /packed order/i);
      assert.equal(createCalls, 0);
      const results = await Promise.allSettled([
        dispatchViaPartner(db, packed, cook),
        dispatchViaPartner(db, packed, cook),
      ]);
      assert.ok(results.some((result) => result.status === "fulfilled"));
      assert.equal(createCalls, 1);
      const dispatched = await reload(packed.id);
      assert.equal(dispatched?.status, "ASSIGNING_RIDER");
      assert.ok(dispatched?.partnerShipmentId);
      await assert.rejects(
        () => advanceOrderKitchenStatus(db, packed.publicId, "DELIVERED"),
        /partner delivery/i,
      );
      assert.equal((await reload(packed.id))?.status, "ASSIGNING_RIDER");
    } finally {
      await setFeatureFlag(db, {
        key: "partner_delivery_enabled",
        enabled: previousFlag,
        actor: "test",
      });
      resetLogisticsProvider();
    }
  });

  it("rolls back partial payment updates and notifications, then retries safely after a mid-handler failure", async () => {
    const { order, raw } = await captureFixture();
    const saved = await receiveWebhook(db, "razorpay", raw);
    await assert.rejects(processStoredWebhook(db, saved.id, async (tx, provider, body) => {
      await dispatchStoredWebhook(tx, provider, body);
      throw new Error("crash after payment and outbox writes");
    }), /stored for retry/);
    assert.equal((await reload(order.id))?.status, "AWAITING_PAYMENT");
    assert.equal((await orderNotifications(order.id)).length, 0);
    assert.equal((await receipt(saved.id))?.status, "RETRY");
    const retry = await app.inject({
      method: "POST", url: "/internal/ops/webhooks/retry", headers, payload: { webhookId: saved.id },
    });
    assert.equal(retry.statusCode, 200, retry.body);
    assert.equal(retry.json().processed, 1);
    assert.equal((await orderNotifications(order.id)).length, 1);
    const redelivery = await app.inject({
      method: "POST", url: "/webhooks/payments", headers: { "content-type": "application/json" }, payload: raw,
    });
    assert.equal(redelivery.statusCode, 200, redelivery.body);
    assert.equal(redelivery.json().duplicate, true);
    assert.equal((await orderNotifications(order.id)).length, 1);
  });

  it("never acknowledges a payment if the receipt cannot be persisted", async () => {
    const { order, raw } = await captureFixture("persist_failure_probe");
    await db.execute(sql`
      CREATE FUNCTION reject_test_webhook_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.raw_body LIKE '%persist_failure_probe%' THEN
          RAISE EXCEPTION 'receipt storage unavailable' USING ERRCODE = '40001';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER reject_test_receipt BEFORE INSERT ON webhook_inbox
        FOR EACH ROW EXECUTE FUNCTION reject_test_webhook_receipt();
    `);
    try {
      const res = await app.inject({
        method: "POST", url: "/webhooks/payments", headers: { "content-type": "application/json" }, payload: raw,
      });
      assert.ok(res.statusCode >= 500, res.body);
      assert.equal((await reload(order.id))?.status, "AWAITING_PAYMENT");
      assert.equal((await db.select().from(webhookInbox).where(eq(webhookInbox.rawBody, raw))).length, 0);
    } finally {
      await db.execute(sql`DROP TRIGGER reject_test_receipt ON webhook_inbox; DROP FUNCTION reject_test_webhook_receipt();`);
    }
  });

  it("retries a failed late-capture refund using the same gateway receipt, without dropping the paid event", async () => {
    const { order, raw } = await captureFixture();
    await db.update(orders).set({ status: "CANCELLED" }).where(eq(orders.id, order.id));
    // getPaymentProvider() returns a fresh MockPaymentProvider each call — patch the prototype.
    const refund = MockPaymentProvider.prototype.refundPayment;
    const receipts: Array<string | undefined> = [];
    MockPaymentProvider.prototype.refundPayment = async function (input) {
      receipts.push(input.receipt);
      if (receipts.length === 1) throw new Error("temporary gateway refund outage");
      return refund.call(this, input);
    };
    try {
      const failed = await app.inject({
        method: "POST", url: "/webhooks/payments", headers: { "content-type": "application/json" }, payload: raw,
      });
      assert.equal(failed.statusCode, 503, failed.body);
      const saved = await db.query.webhookInbox.findFirst({ where: eq(webhookInbox.rawBody, raw) });
      assert.equal(saved?.status, "RETRY");
      const recovered = await app.inject({
        method: "POST", url: "/internal/ops/webhooks/retry", headers, payload: { webhookId: saved!.id },
      });
      assert.equal(recovered.statusCode, 200, recovered.body);
      assert.equal(recovered.json().processed, 1);
      assert.equal((await receipt(saved!.id))?.status, "PROCESSED");
      assert.equal(receipts.length, 2);
      assert.ok(receipts[0]);
      assert.equal(receipts[0], receipts[1]);
      const notifications = await db.select().from(outbox)
        .where(sql`${outbox.eventName} = 'OrderRefunded' AND ${outbox.payload}->>'orderId' = ${String(order.id)}`);
      assert.equal(notifications.length, 1);
      const duplicate = await app.inject({
        method: "POST", url: "/webhooks/payments", headers: { "content-type": "application/json" }, payload: raw,
      });
      assert.equal(duplicate.statusCode, 200, duplicate.body);
      assert.equal(receipts.length, 2);
    } finally {
      MockPaymentProvider.prototype.refundPayment = refund;
    }
  });

  it("reclaims expired processing leases and deduplicates concurrent processing", async () => {
    const { order, raw } = await captureFixture();
    const saved = await receiveWebhook(db, "razorpay", raw);
    await db.update(webhookInbox).set({
      status: "PROCESSING", leaseToken: randomUUID(), lockedUntil: new Date(Date.now() - 1000),
    }).where(eq(webhookInbox.id, saved.id));
    const outcomes = await Promise.all([processStoredWebhook(db, saved.id), processStoredWebhook(db, saved.id)]);
    assert.equal(outcomes.filter((r) => r.state === "processed").length, 1);
    assert.equal((await orderNotifications(order.id)).length, 1);
    assert.equal((await receipt(saved.id))?.status, "PROCESSED");
  });

  it("keeps exhausted receipts, alerts ops once, and allows authenticated operator recovery", async () => {
    const saved = await receiveWebhook(db, "razorpay", JSON.stringify({ event: "ignored.test", nonce: randomUUID() }));
    await db.update(webhookInbox).set({ attempts: 9 }).where(eq(webhookInbox.id, saved.id));
    await assert.rejects(processStoredWebhook(db, saved.id, async () => { throw new Error("persistent fault"); }));
    assert.equal((await receipt(saved.id))?.status, "DEAD_LETTER");
    const alerts = await db.select().from(outbox)
      .where(sql`${outbox.eventName} = 'PaymentOpsAlert' AND ${outbox.payload}->>'webhookId' = ${String(saved.id)}`);
    assert.equal(alerts.length, 1);
    const denied = await app.inject({
      method: "POST", url: "/internal/ops/webhooks/retry", payload: { webhookId: saved.id },
    });
    assert.equal(denied.statusCode, 401);
    const allowed = await app.inject({
      method: "POST", url: "/internal/ops/webhooks/retry", headers, payload: { webhookId: saved.id },
    });
    assert.equal(allowed.statusCode, 200, allowed.body);
    assert.equal(allowed.json().processed, 1);
    assert.equal((await receipt(saved.id))?.status, "PROCESSED");
  });

  it("reclaims crashed WhatsApp claims but never treats an active claim as successfully completed", async () => {
    const wamid = `wamid.${randomUUID()}`;
    await db.insert(waInboundDedupe).values({
      wamid, fromMobile: "+919800000001", processedAt: null, leaseToken: randomUUID(), lockedUntil: new Date(Date.now() - 1000),
    });
    const result = await processWaInboundOnce(db, { wamid, from: "+919800000001" }, async () => "recovered");
    assert.deepEqual(result, { duplicate: false, result: "recovered" });
    assert.deepEqual(await processWaInboundOnce(db, { wamid, from: "+919800000001" }, async () => "again"), { duplicate: true });
    const busy = `wamid.${randomUUID()}`;
    await db.insert(waInboundDedupe).values({
      wamid: busy, processedAt: null, leaseToken: randomUUID(), lockedUntil: new Date(Date.now() + 60_000),
    });
    await assert.rejects(processWaInboundOnce(db, { wamid: busy, from: "+919800000001" }, async () => "not called"), /already processing/);
  });

  it("retries a transient bot database failure instead of acknowledging a user-facing error", async () => {
    const wamid = `wamid.bot-failure.${randomUUID()}`;
    // Fresh mobile so Language Tamil always INSERTs a users row (trigger must fire).
    const digits = `9179${Date.now().toString().slice(-8)}`;
    const mobile = `+${digits}`;
    const mobileLiteral = mobile.replace(/'/g, "''");
    const raw = JSON.stringify({
      entry: [{ changes: [{ value: { messages: [{
        id: wamid, from: digits, type: "text", text: { body: "Language Tamil" },
      }] } }] }],
    });
    await db.execute(sql.raw(`
      CREATE FUNCTION fail_test_wa_user() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.mobile_number = '${mobileLiteral}' THEN
          RAISE EXCEPTION 'transient bot database failure' USING ERRCODE = '40001';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail_test_wa_user BEFORE INSERT OR UPDATE ON users
        FOR EACH ROW EXECUTE FUNCTION fail_test_wa_user();
    `));
    try {
      const failed = await app.inject({
        method: "POST", url: "/webhooks/whatsapp", headers: { "content-type": "application/json" }, payload: raw,
      });
      assert.equal(failed.statusCode, 503, failed.body);
      assert.equal((await db.select().from(waInboundDedupe).where(eq(waInboundDedupe.wamid, wamid))).length, 0);
    } finally {
      await db.execute(sql`DROP TRIGGER fail_test_wa_user ON users; DROP FUNCTION fail_test_wa_user();`);
    }
    const saved = await db.query.webhookInbox.findFirst({ where: eq(webhookInbox.rawBody, raw) });
    assert.equal(saved?.status, "RETRY");
    const recovered = await app.inject({
      method: "POST", url: "/internal/ops/webhooks/retry", headers, payload: { webhookId: saved!.id },
    });
    assert.equal(recovered.statusCode, 200, recovered.body);
    assert.equal(recovered.json().processed, 1);
    assert.ok((await db.query.waInboundDedupe.findFirst({ where: eq(waInboundDedupe.wamid, wamid) }))?.processedAt);
  });

  it("processes all Meta messages and failures, queues real replies atomically and dedupes overlapping batches", async (t) => {
    process.env.MOCK_WHATSAPP = "false";
    process.env.WHATSAPP_APP_SECRET = "webhook-test-app-secret";
    resetWhatsAppProvider();
    const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("No live network allowed"); });
    const id = randomUUID();
    const from = `+9198${Date.now().toString().slice(-8)}`;
    const message = (suffix: string) => ({
      id: `wamid.${id}.${suffix}`, from: from.slice(1), type: "text", text: { body: "Language English" },
    });
    const change = (messages: object[], statuses: object[] = []) => ({ value: { messages, statuses } });
    const send = async (entry: object[]) => {
      const raw = JSON.stringify({ object: "whatsapp_business_account", entry });
      return app.inject({
        method: "POST", url: "/webhooks/whatsapp", payload: raw,
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": `sha256=${createHmac("sha256", "webhook-test-app-secret").update(raw).digest("hex")}`,
        },
      });
    };
    try {
      const failedId = `wamid.failed.${id}`;
      const failed = { id: failedId, status: "failed", timestamp: "1796180000", recipient_id: from.slice(1), errors: [{ code: 131047 }] };
      const first = await send([
        { changes: [change([message("1")]), change([message("2")])] },
        { changes: [change([message("3")], [failed])] },
      ]);
      assert.equal(first.statusCode, 200, first.body);
      assert.equal(first.json().count, 3);
      assert.equal(first.json().statusCount, 1);
      const overlap = await send([{ changes: [change([message("1"), message("4")], [failed])] }]);
      assert.equal(overlap.statusCode, 200, overlap.body);
      const queued = await db.select().from(outbox).where(sql`${outbox.eventName} = 'WhatsAppReply' AND ${outbox.payload}->>'to' = ${from}`);
      assert.equal(queued.length, 4);
      assert.equal((await db.select().from(whatsappDeliveryEvents).where(eq(whatsappDeliveryEvents.messageId, failedId))).length, 1);
      assert.equal((await db.select().from(outbox)
        .where(sql`${outbox.eventName} = 'PaymentOpsAlert' AND ${outbox.payload}->>'messageId' = ${failedId}`)).length, 1);
      assert.equal(network.mock.callCount(), 0, "Meta HTTP must happen only after the transaction via outbox");
    } finally {
      process.env.MOCK_WHATSAPP = "true";
      delete process.env.WHATSAPP_APP_SECRET;
      resetWhatsAppProvider();
    }
  });

  it("rejects unverified Meta payloads before creating any durable receipt", async () => {
    process.env.MOCK_WHATSAPP = "false";
    process.env.WHATSAPP_APP_SECRET = "webhook-test-app-secret";
    resetWhatsAppProvider();
    const payload = { from: "+919800000001", text: `unverified-${randomUUID()}` };
    try {
      const res = await app.inject({ method: "POST", url: "/webhooks/whatsapp", payload });
      assert.equal(res.statusCode, 401);
      assert.equal((await db.select().from(webhookInbox).where(eq(webhookInbox.rawBody, JSON.stringify(payload)))).length, 0);
    } finally {
      process.env.MOCK_WHATSAPP = "true";
      delete process.env.WHATSAPP_APP_SECRET;
      resetWhatsAppProvider();
    }
  });
});
