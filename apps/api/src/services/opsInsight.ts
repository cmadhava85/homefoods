import { and, desc, eq, gt, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { adminActionLog, outbox, type Db } from "@localmeals/db";

/** Admin audit trail search, newest first, cursor-paged by id. */
export async function searchAdminAudit(
  db: Db,
  q: { entityType?: string; entityId?: string; actor?: string; action?: string; beforeId?: number; limit?: number },
) {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const where: SQL[] = [];
  if (q.entityType) where.push(eq(adminActionLog.entityType, q.entityType));
  if (q.entityId) where.push(eq(adminActionLog.entityId, q.entityId));
  if (q.actor) where.push(eq(adminActionLog.actor, q.actor));
  if (q.action) where.push(eq(adminActionLog.action, q.action.toUpperCase()));
  if (q.beforeId) where.push(lt(adminActionLog.id, q.beforeId));
  const rows = await db
    .select()
    .from(adminActionLog)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(adminActionLog.id))
    .limit(limit);
  return {
    entries: rows.map((r) => ({
      id: r.id,
      actor: r.actor,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      reason: r.reason ?? null,
      payload: r.payload == null ? null : JSON.stringify(r.payload).slice(0, 5000),
      createdAt: r.createdAt.toISOString(),
    })),
    nextBeforeId: rows.length === limit ? rows[rows.length - 1]!.id : null,
  };
}

/** Unprocessed notifications that failed at least once or are older than `staleMinutes`. */
export async function listStuckOutbox(db: Db, opts: { staleMinutes?: number; limit?: number } = {}) {
  const staleMinutes = Math.min(Math.max(opts.staleMinutes ?? 10, 1), 24 * 60);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const cutoff = new Date(Date.now() - staleMinutes * 60_000);
  const rows = await db
    .select({
      id: outbox.id,
      eventName: outbox.eventName,
      attempts: outbox.attempts,
      lastError: outbox.lastError,
      createdAt: outbox.createdAt,
      publicId: sql<string | null>`${outbox.payload}->>'publicId'`,
    })
    .from(outbox)
    .where(and(isNull(outbox.processedAt), or(gt(outbox.attempts, 0), lt(outbox.createdAt, cutoff))))
    .orderBy(desc(outbox.attempts), outbox.createdAt)
    .limit(limit);
  const now = Date.now();
  return {
    items: rows.map((r) => ({
      id: r.id,
      eventName: r.eventName,
      attempts: r.attempts,
      lastError: r.lastError?.slice(0, 300) ?? null,
      publicId: r.publicId ?? null,
      ageMinutes: Math.round((now - r.createdAt.getTime()) / 60_000),
    })),
  };
}
