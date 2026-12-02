import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  adminActionLog,
  closeDb,
  createDb,
  supportTickets,
  webhookInbox,
  whatsappDeliveryEvents,
} from "@localmeals/db";
import {
  redactOldAdminActionPayloads,
  redactResolvedTicketPii,
  purgeExpiredPii,
} from "./services/retention.js";

describe("retention redaction (P2-13)", () => {
  const db = createDb();

  before(async () => {
    process.env.PII_RETENTION_DAYS = "180";
  });

  after(async () => {
    await closeDb(db);
  });

  it("redacts mobile fields in old admin_action_log payloads", async () => {
    const old = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
    const [row] = await db
      .insert(adminActionLog)
      .values({
        actor: "test",
        action: "TEST_REDACT",
        entityType: "ops",
        entityId: "retention-test",
        payload: { customerMobile: "+919999000001", note: "keep" },
        createdAt: old,
      })
      .returning();

    const n = await redactOldAdminActionPayloads(db, new Date(Date.now() - 180 * 24 * 60 * 60 * 1000));
    assert.ok(n >= 1);

    const got = await db.query.adminActionLog.findFirst({
      where: eq(adminActionLog.id, row.id),
    });
    assert.ok(got?.payload);
    const payload = got.payload as Record<string, unknown>;
    assert.equal(payload.customerMobile, null);
    assert.equal(payload.note, "keep");
  });

  it("redacts customer mobile on resolved tickets past the window", async () => {
    const old = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
    const [ticket] = await db
      .insert(supportTickets)
      .values({
        customerMobile: "+919999000002",
        category: "OTHER",
        status: "RESOLVED",
        source: "TEST",
        summary: "retention redact test",
        resolvedAt: old,
        createdAt: old,
      })
      .returning();

    const n = await redactResolvedTicketPii(db, new Date(Date.now() - 180 * 24 * 60 * 60 * 1000));
    assert.ok(n >= 1);

    const got = await db.query.supportTickets.findFirst({
      where: eq(supportTickets.id, ticket.id),
    });
    assert.equal(got?.customerMobile, null);
    assert.equal(got?.summary, "retention redact test");
  });

  it("purges old completed webhook payloads and delivery events but keeps unresolved receipts", async () => {
    const old = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
    const receipts = await db.insert(webhookInbox).values(
      ["PROCESSED", "PENDING", "DEAD_LETTER"].map((status) => ({
        provider: "razorpay" as const, eventKey: randomUUID(), rawBody: "{}", status,
        processedAt: status === "PROCESSED" ? old : null, createdAt: old,
      })),
    ).returning();
    const eventKey = randomUUID();
    await db.insert(whatsappDeliveryEvents).values({ eventKey, messageId: "retention", status: "delivered", createdAt: old });
    try {
      await purgeExpiredPii(db);
      const kept = await db.select().from(webhookInbox).where(inArray(webhookInbox.id, receipts.map((r) => r.id)));
      assert.deepEqual(kept.map((r) => r.status).sort(), ["DEAD_LETTER", "PENDING"]);
      assert.equal((await db.select().from(whatsappDeliveryEvents).where(eq(whatsappDeliveryEvents.eventKey, eventKey))).length, 0);
    } finally {
      await db.delete(webhookInbox).where(inArray(webhookInbox.id, receipts.map((r) => r.id)));
    }
  });
});
