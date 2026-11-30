import "dotenv/config";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { closeDb, createDb, orders, platformEventLedger } from "@localmeals/db";
import { reconcileStuckConfirmingPayments } from "./reconcileConfirming.js";

describe("reconcileStuckConfirmingPayments", () => {
  const db = createDb();
  const quiet = { info() {}, warn() {}, error() {} };

  after(async () => {
    await closeDb(db);
  });

  it("calls confirm-return and counts a paid reconcile; alerts when still pending", async () => {
    const order = (await db.select().from(orders).limit(1))[0];
    assert.ok(order, "seeded DB has an order");
    const prevStatus = order.status;
    const prevUpdated = order.updatedAt;
    await db
      .update(orders)
      .set({
        status: "CONFIRMING_PAYMENT",
        updatedAt: new Date(Date.now() - 20 * 60 * 1000),
      })
      .where(eq(orders.id, order.id));
    await db
      .delete(platformEventLedger)
      .where(
        and(
          eq(platformEventLedger.orderId, order.id),
          eq(platformEventLedger.eventName, "PAYMENT_CONFIRMING_STUCK"),
        ),
      );

    try {
      const paid = await reconcileStuckConfirmingPayments(db, {
        apiBase: "http://reconcile.test",
        stuckMs: 15 * 60 * 1000,
        logger: quiet,
        fetchImpl: async (url) => {
          assert.match(String(url), /\/payments\/confirm-return$/);
          return new Response(JSON.stringify({ ok: true, status: "PAID" }), { status: 200 });
        },
      });
      assert.ok(paid.scanned >= 1);
      assert.ok(paid.reconciled >= 1);
      assert.equal(paid.stillStuck, paid.scanned - paid.reconciled);

      const stuck = await reconcileStuckConfirmingPayments(db, {
        apiBase: "http://reconcile.test",
        stuckMs: 15 * 60 * 1000,
        logger: quiet,
        fetchImpl: async () =>
          new Response(JSON.stringify({ ok: false, pending: true, status: "CONFIRMING_PAYMENT" }), {
            status: 200,
          }),
      });
      assert.ok(stuck.stillStuck >= 1);
      assert.equal(stuck.reconciled, 0);
      const marks = await db
        .select()
        .from(platformEventLedger)
        .where(
          and(
            eq(platformEventLedger.orderId, order.id),
            eq(platformEventLedger.eventName, "PAYMENT_CONFIRMING_STUCK"),
          ),
        );
      assert.ok(marks.length >= 1);
    } finally {
      await db
        .update(orders)
        .set({ status: prevStatus, updatedAt: prevUpdated })
        .where(eq(orders.id, order.id));
    }
  });
});
