import "dotenv/config";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { closeDb, createDb, orders, platformEventLedger } from "@localmeals/db";
import {
  recordConfirmingStuckOnce,
  recordOutboxOpsFailure,
  recordTicketSlaBreachedOnce,
} from "./opsLedger.js";

describe("opsLedger", () => {
  const db = createDb();

  after(async () => {
    await closeDb(db);
  });

  it("recordOutboxOpsFailure returns false when nothing resolves to an order", async () => {
    assert.equal(
      await recordOutboxOpsFailure(db, {
        eventName: "X",
        payload: { publicId: "LM-DOES-NOT-EXIST" },
        reason: "test",
      }),
      false,
    );
    assert.equal(
      await recordOutboxOpsFailure(db, {
        eventName: "X",
        payload: {},
        reason: "empty",
      }),
      false,
    );
  });

  it("resolves via orderPublicId, string orderId, seniorMobile, and checkoutId", async () => {
    const order = (await db.select().from(orders).limit(1))[0];
    assert.ok(order);

    assert.equal(
      await recordOutboxOpsFailure(db, {
        eventName: "OrderPaid",
        payload: { orderPublicId: order.publicId },
        reason: "via_orderPublicId",
        attempts: 2,
      }),
      true,
    );

    assert.equal(
      await recordOutboxOpsFailure(db, {
        eventName: "OrderPaid",
        payload: {
          orderId: String(order.id),
          seniorMobile: "+919911122233",
          cookId: order.cookId,
        },
        reason: "via_string_orderId",
        lastError: "boom",
      }),
      true,
    );

    // checkoutId path — only when orderId/publicId absent
    if (order.checkoutId) {
      assert.equal(
        await recordOutboxOpsFailure(db, {
          eventName: "CheckoutX",
          payload: { checkoutId: order.checkoutId },
          reason: "via_checkout",
        }),
        true,
      );
    } else {
      // Force a checkoutId lookup miss + a hit after temporarily setting checkoutId
      const cid = `CHK-OPS-${Date.now().toString(36).toUpperCase()}`;
      const prev = order.checkoutId;
      await db.update(orders).set({ checkoutId: cid }).where(eq(orders.id, order.id));
      try {
        assert.equal(
          await recordOutboxOpsFailure(db, {
            eventName: "CheckoutX",
            payload: { checkoutId: cid },
            reason: "via_checkout",
          }),
          true,
        );
        assert.equal(
          await recordOutboxOpsFailure(db, {
            eventName: "CheckoutX",
            payload: { checkoutId: "CHK-NOPE-MISSING" },
            reason: "miss",
          }),
          false,
        );
      } finally {
        await db.update(orders).set({ checkoutId: prev }).where(eq(orders.id, order.id));
      }
    }

    const rows = await db
      .select()
      .from(platformEventLedger)
      .where(
        and(
          eq(platformEventLedger.orderId, order.id),
          eq(platformEventLedger.eventName, "OUTBOX_NOTIFY_FAILED"),
        ),
      );
    assert.ok(rows.length >= 2);
    assert.ok(
      rows.some(
        (r) =>
          (r.rawPayload as { reason?: string }).reason === "via_string_orderId" &&
          (r.rawPayload as { lastError?: string }).lastError === "boom",
      ),
    );
  });

  it("recordConfirmingStuckOnce inserts once then dedupes within the window", async () => {
    const order = (await db.select().from(orders).limit(1))[0];
    assert.ok(order);
    await db
      .delete(platformEventLedger)
      .where(
        and(
          eq(platformEventLedger.orderId, order.id),
          eq(platformEventLedger.eventName, "PAYMENT_CONFIRMING_STUCK"),
        ),
      );

    const input = {
      orderId: order.id,
      publicId: order.publicId,
      customerMobile: order.customerMobile,
      cookId: order.cookId,
      stuckMs: 900_000,
    };
    assert.equal(await recordConfirmingStuckOnce(db, input), true);
    assert.equal(await recordConfirmingStuckOnce(db, input), false);
    // Optional nulls path
    assert.equal(
      await recordConfirmingStuckOnce(db, {
        orderId: order.id,
        publicId: order.publicId,
        stuckMs: 1,
      }),
      false,
    );
  });

  it("recordTicketSlaBreachedOnce inserts once then dedupes by ticketId", async () => {
    const ticketId = Number(`${Date.now()}`.slice(-8));
    assert.equal(
      await recordTicketSlaBreachedOnce(db, {
        ticketId,
        orderId: null,
        cookId: null,
        customerMobile: null,
        slaDueAt: null,
      }),
      true,
    );
    assert.equal(
      await recordTicketSlaBreachedOnce(db, {
        ticketId,
        orderId: 1,
        cookId: "x",
        customerMobile: "+919900000001",
        slaDueAt: "2030-01-01T00:00:00.000Z",
      }),
      false,
    );
    const marks = await db
      .select()
      .from(platformEventLedger)
      .where(eq(platformEventLedger.eventName, "TICKET_SLA_BREACHED"));
    assert.ok(
      marks.some((m) => (m.rawPayload as { ticketId?: number }).ticketId === ticketId),
    );
  });
});
