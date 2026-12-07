import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { webhookInbox, type Db } from "@localmeals/db";
import { createServiceLogger } from "@localmeals/observability";
import { HttpError } from "../httpErrors.js";
import { enqueueOutbox } from "./outboxEnqueue.js";
import { outboxWaker } from "./outboxWake.js";
import { dispatchStoredWebhook } from "./webhookDispatch.js";

const log = createServiceLogger("localmeals-api");
const MAX_ATTEMPTS = 10;
type Receipt = typeof webhookInbox.$inferSelect;
export type WebhookProvider = Receipt["provider"];
type Handler = (db: Db, provider: WebhookProvider, rawBody: string) => Promise<object>;

/** Call only after verifying the provider's signature over this exact raw body. */
export async function receiveWebhook(db: Db, provider: WebhookProvider, rawBody: string, deduplicate = true) {
  const eventKey = createHash("sha256").update(rawBody).update(deduplicate ? "" : randomUUID()).digest("hex");
  const [inserted] = await db.insert(webhookInbox).values({ provider, eventKey, rawBody })
    .onConflictDoNothing().returning();
  outboxWaker().markDirty();
  if (inserted) return inserted;
  const existing = await db.query.webhookInbox.findFirst({
    where: and(eq(webhookInbox.provider, provider), eq(webhookInbox.eventKey, eventKey)),
  });
  if (!existing) throw new Error("Webhook receipt missing after insert");
  return existing;
}

export async function processStoredWebhook(
  db: Db,
  id: number,
  handler: Handler = dispatchStoredWebhook,
): Promise<{ state: "processed" | "duplicate" | "queued"; result: object }> {
  const token = randomUUID();
  const [claimed] = await db.update(webhookInbox).set({
    status: "PROCESSING", leaseToken: token, lockedUntil: sql`now() + interval '5 minutes'`,
    attempts: sql`${webhookInbox.attempts} + 1`, updatedAt: sql`now()`,
  }).where(and(
    eq(webhookInbox.id, id),
    inArray(webhookInbox.status, ["PENDING", "RETRY", "PROCESSING"]),
    or(isNull(webhookInbox.lockedUntil), lte(webhookInbox.lockedUntil, sql`now()`)),
    lte(webhookInbox.nextAttemptAt, sql`now()`),
  )).returning();
  if (!claimed) {
    const row = await db.query.webhookInbox.findFirst({ where: eq(webhookInbox.id, id) });
    if (!row) throw new Error("Webhook receipt not found");
    if (row.status === "PROCESSED") {
      return { state: "duplicate", result: { ...row.result, duplicate: true } };
    }
    if (row.status === "DEAD_LETTER") {
      throw new HttpError("Webhook processing requires operator review", 503);
    }
    return { state: "queued", result: { ok: true, queued: true } };
  }
  try {
    const result = await db.transaction(async (tx) => {
      const [owned] = await tx.select({ id: webhookInbox.id }).from(webhookInbox)
        .where(and(eq(webhookInbox.id, id), eq(webhookInbox.leaseToken, token))).for("update");
      if (!owned) throw new Error("Webhook processing lease lost");
      const handled = await handler(tx, claimed.provider, claimed.rawBody);
      const [done] = await tx.update(webhookInbox).set({
        status: "PROCESSED", processedAt: sql`now()`, result: handled, lastError: null,
        leaseToken: null, lockedUntil: null, updatedAt: sql`now()`,
      }).where(and(eq(webhookInbox.id, id), eq(webhookInbox.leaseToken, token))).returning({ id: webhookInbox.id });
      if (!done) throw new Error("Webhook processing lease lost");
      return handled;
    });
    return { state: "processed", result };
  } catch (err) {
    const dead = claimed.attempts >= MAX_ATTEMPTS;
    log.error({ err, webhookId: id, provider: claimed.provider, attempts: claimed.attempts }, "webhook processing failed; receipt retained");
    await db.transaction(async (tx) => {
      const [failed] = await tx.update(webhookInbox).set({
        status: dead ? "DEAD_LETTER" : "RETRY",
        lastError: (err instanceof Error ? err.message : String(err)).slice(0, 1000),
        nextAttemptAt: sql`now() + ${Math.min(300_000, 1000 * 2 ** Math.min(claimed.attempts, 8))} * interval '1 millisecond'`,
        leaseToken: null, lockedUntil: null, updatedAt: sql`now()`,
      }).where(and(eq(webhookInbox.id, id), eq(webhookInbox.leaseToken, token))).returning({ id: webhookInbox.id });
      if (failed && dead) {
        await enqueueOutbox(tx, "PaymentOpsAlert", {
          reason: "webhook_dead_letter", webhookId: id, provider: claimed.provider, attempts: claimed.attempts,
        });
      }
    });
    throw new HttpError("Webhook processing failed; stored for retry", 503);
  }
}

export async function retryStoredWebhooks(db: Db, webhookId?: number) {
  if (webhookId != null) {
    const [reset] = await db.update(webhookInbox).set({
      status: "RETRY", attempts: 0, nextAttemptAt: sql`now()`, updatedAt: sql`now()`,
    }).where(and(
      eq(webhookInbox.id, webhookId), inArray(webhookInbox.status, ["RETRY", "DEAD_LETTER", "PENDING", "PROCESSING"]),
      or(isNull(webhookInbox.lockedUntil), lte(webhookInbox.lockedUntil, sql`now()`)),
    )).returning({ id: webhookInbox.id });
    if (!reset) throw new HttpError("Webhook is complete, busy, or does not exist", 409);
  }
  const rows = await db.select({ id: webhookInbox.id }).from(webhookInbox).where(and(
    webhookId == null ? undefined : eq(webhookInbox.id, webhookId),
    inArray(webhookInbox.status, ["PENDING", "RETRY", "PROCESSING"]),
    lte(webhookInbox.nextAttemptAt, sql`now()`),
    or(isNull(webhookInbox.lockedUntil), lte(webhookInbox.lockedUntil, sql`now()`)),
  )).orderBy(webhookInbox.id).limit(10);
  let processed = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const outcome = await processStoredWebhook(db, row.id);
      if (outcome.state === "processed") processed += 1;
    } catch (err) {
      failed += 1;
      log.error({ err, webhookId: row.id }, "stored webhook retry failed");
    }
  }
  return { ok: true as const, scanned: rows.length, processed, failed };
}
