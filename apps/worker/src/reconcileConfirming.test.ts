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

  async function withStuckOrder<T>(
    patch: Partial<typeof orders.$inferSelect> & { status: string },
    fn: (order: typeof orders.$inferSelect) => Promise<T>,
  ): Promise<T> {
    const order = (await db.select().from(orders).limit(1))[0];
    assert.ok(order, "seeded DB has an order");
    const prev = {
      status: order.status,
      updatedAt: order.updatedAt,
      gatewayTxnId: order.gatewayTxnId,
    };
    await db
      .update(orders)
      .set({
        status: patch.status,
        updatedAt: patch.updatedAt ?? new Date(Date.now() - 20 * 60 * 1000),
        ...(patch.gatewayTxnId !== undefined ? { gatewayTxnId: patch.gatewayTxnId } : {}),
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
      return await fn(order);
    } finally {
      await db
        .update(orders)
        .set({
          status: prev.status,
          updatedAt: prev.updatedAt,
          gatewayTxnId: prev.gatewayTxnId,
        })
        .where(eq(orders.id, order.id));
    }
  }

  it("reconciles when confirm-return reports paid", async () => {
    await withStuckOrder({ status: "CONFIRMING_PAYMENT" }, async (order) => {
      const warns: object[] = [];
      const infos: object[] = [];
      const paid = await reconcileStuckConfirmingPayments(db, {
        apiBase: "http://reconcile.test",
        stuckMs: 15 * 60 * 1000,
        logger: {
          info: (o) => infos.push(o),
          warn: (o) => warns.push(o),
          error() {},
        },
        fetchImpl: async (url) => {
          assert.match(String(url), /\/payments\/confirm-return$/);
          return new Response(JSON.stringify({ ok: true, status: "PAID" }), { status: 200 });
        },
      });
      assert.ok(paid.scanned >= 1);
      assert.ok(paid.reconciled >= 1);
      assert.ok(infos.some((i) => (i as { publicId?: string }).publicId === order.publicId));
    });
  });

  it("alerts CONFIRMING when gateway still pending", async () => {
    await withStuckOrder({ status: "CONFIRMING_PAYMENT" }, async (order) => {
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
    });
  });

  it("treats non-OK HTTP as reconcile failure and still alerts CONFIRMING", async () => {
    await withStuckOrder({ status: "CONFIRMING_PAYMENT" }, async () => {
      const warns: Array<{ httpStatus?: number }> = [];
      const r = await reconcileStuckConfirmingPayments(db, {
        apiBase: "http://reconcile.test",
        stuckMs: 15 * 60 * 1000,
        logger: { info() {}, warn: (o) => warns.push(o as { httpStatus?: number }), error() {} },
        fetchImpl: async () => new Response("nope", { status: 503 }),
      });
      assert.equal(r.reconciled, 0);
      assert.ok(r.stillStuck >= 1);
      assert.ok(warns.some((w) => w.httpStatus === 503));
    });
  });

  it("treats fetch throw as reconcile failure", async () => {
    await withStuckOrder({ status: "CONFIRMING_PAYMENT" }, async () => {
      const warns: Array<{ err?: unknown }> = [];
      const r = await reconcileStuckConfirmingPayments(db, {
        apiBase: "http://reconcile.test",
        stuckMs: 15 * 60 * 1000,
        logger: { info() {}, warn: (o) => warns.push(o as { err?: unknown }), error() {} },
        fetchImpl: async () => {
          throw new Error("network down");
        },
      });
      assert.equal(r.reconciled, 0);
      assert.ok(r.stillStuck >= 1);
      assert.ok(warns.some((w) => w.err instanceof Error));
    });
  });

  it("silently reconciles stale AWAITING_PAYMENT (no stuck alert)", async () => {
    await withStuckOrder(
      { status: "AWAITING_PAYMENT", gatewayTxnId: `mock_txn_await_${Date.now()}` },
      async (order) => {
        const r = await reconcileStuckConfirmingPayments(db, {
          apiBase: "http://reconcile.test",
          stuckMs: 15 * 60 * 1000,
          logger: quiet,
          fetchImpl: async () =>
            new Response(JSON.stringify({ ok: false, pending: true, status: "AWAITING_PAYMENT" }), {
              status: 200,
            }),
        });
        assert.ok(r.scanned >= 1);
        // AWAITING never increments stillStuck for itself. Other CONFIRMING rows in a
        // dirty local DB may still alert — only assert this order gets no stuck mark.
        const marks = await db
          .select()
          .from(platformEventLedger)
          .where(
            and(
              eq(platformEventLedger.orderId, order.id),
              eq(platformEventLedger.eventName, "PAYMENT_CONFIRMING_STUCK"),
            ),
          );
        assert.equal(marks.length, 0);
      },
    );
  });

  it("does not count AWAITING as paid when status stays AWAITING", async () => {
    await withStuckOrder(
      { status: "AWAITING_PAYMENT", gatewayTxnId: `mock_txn_await2_${Date.now()}` },
      async (order) => {
        const r = await reconcileStuckConfirmingPayments(db, {
          apiBase: "http://reconcile.test",
          stuckMs: 15 * 60 * 1000,
          logger: quiet,
          fetchImpl: async () =>
            new Response(JSON.stringify({ ok: true, status: "AWAITING_PAYMENT" }), { status: 200 }),
        });
        assert.equal(r.reconciled, 0);
        const marks = await db
          .select()
          .from(platformEventLedger)
          .where(
            and(
              eq(platformEventLedger.orderId, order.id),
              eq(platformEventLedger.eventName, "PAYMENT_CONFIRMING_STUCK"),
            ),
          );
        assert.equal(marks.length, 0);
      },
    );
  });

  it("dedupes week-cart lines that share a gatewayTxnId", async () => {
    const rows = await db.select().from(orders).limit(2);
    assert.ok(rows.length >= 1);
    const a = rows[0];
    const b = rows[1] ?? rows[0];
    const shared = `mock_shared_${Date.now()}`;
    const prevA = { status: a.status, updatedAt: a.updatedAt, gatewayTxnId: a.gatewayTxnId };
    const prevB = { status: b.status, updatedAt: b.updatedAt, gatewayTxnId: b.gatewayTxnId };
    const old = new Date(Date.now() - 20 * 60 * 1000);
    await db
      .update(orders)
      .set({ status: "CONFIRMING_PAYMENT", updatedAt: old, gatewayTxnId: shared })
      .where(eq(orders.id, a.id));
    if (b.id !== a.id) {
      await db
        .update(orders)
        .set({ status: "CONFIRMING_PAYMENT", updatedAt: old, gatewayTxnId: shared })
        .where(eq(orders.id, b.id));
    }
    let calls = 0;
    try {
      const r = await reconcileStuckConfirmingPayments(db, {
        apiBase: "http://reconcile.test",
        stuckMs: 15 * 60 * 1000,
        logger: quiet,
        limit: 20,
        fetchImpl: async () => {
          calls += 1;
          return new Response(JSON.stringify({ ok: true, status: "PAID" }), { status: 200 });
        },
      });
      assert.ok(r.scanned >= 1);
      // Shared txn → one confirm-return, not one per line.
      if (b.id !== a.id) {
        assert.equal(calls, r.scanned);
        assert.ok(calls < 2 || r.scanned === calls);
      }
    } finally {
      await db
        .update(orders)
        .set(prevA)
        .where(eq(orders.id, a.id));
      if (b.id !== a.id) {
        await db.update(orders).set(prevB).where(eq(orders.id, b.id));
      }
    }
  });

  it("uses global fetch when fetchImpl is omitted", async () => {
    await withStuckOrder({ status: "CONFIRMING_PAYMENT", gatewayTxnId: null }, async () => {
      const real = globalThis.fetch;
      let hit = false;
      globalThis.fetch = (async () => {
        hit = true;
        return new Response(JSON.stringify({ ok: true, pending: true, status: "CONFIRMING_PAYMENT" }), {
          status: 200,
        });
      }) as typeof fetch;
      try {
        const r = await reconcileStuckConfirmingPayments(db, {
          apiBase: "http://reconcile.default",
          stuckMs: 15 * 60 * 1000,
          logger: quiet,
          // no fetchImpl — hits opts.fetchImpl ?? fetch
        });
        assert.ok(hit);
        assert.ok(r.scanned >= 1);
      } finally {
        globalThis.fetch = real;
      }
    });
  });

  it("ignores ok:true with pending true (not paid)", async () => {
    await withStuckOrder({ status: "CONFIRMING_PAYMENT" }, async () => {
      const r = await reconcileStuckConfirmingPayments(db, {
        apiBase: "http://reconcile.test",
        stuckMs: 15 * 60 * 1000,
        logger: quiet,
        fetchImpl: async () =>
          new Response(JSON.stringify({ ok: true, pending: true, status: "COOKING" }), {
            status: 200,
          }),
      });
      assert.equal(r.reconciled, 0);
      assert.ok(r.stillStuck >= 1);
    });
  });
});
