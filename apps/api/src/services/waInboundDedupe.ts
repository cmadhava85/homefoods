import { randomUUID } from "node:crypto";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { waInboundDedupe, type Db } from "@localmeals/db";
import { HttpError } from "../httpErrors.js";

/**
 * Completed messages dedupe forever; crashed claims are re-claimable after five minutes.
 * The owner token fences late workers from completing/deleting another worker's claim.
 */
export async function processWaInboundOnce<T>(
  db: Db,
  message: { wamid?: string; from: string },
  handler: () => Promise<T>,
): Promise<{ duplicate: true } | { duplicate: false; result: T }> {
  const wamid = message.wamid;
  if (!wamid) return { duplicate: false, result: await handler() };

  const leaseToken = randomUUID();
  const lockedUntil = sql`now() + interval '5 minutes'`;
  const inserted = await db
    .insert(waInboundDedupe)
    .values({ wamid, fromMobile: message.from.slice(0, 15), processedAt: null, leaseToken, lockedUntil })
    .onConflictDoUpdate({
      target: waInboundDedupe.wamid,
      set: { leaseToken, lockedUntil },
      setWhere: and(
        isNull(waInboundDedupe.processedAt),
        or(isNull(waInboundDedupe.lockedUntil), lte(waInboundDedupe.lockedUntil, sql`now()`)),
      ),
    })
    .returning({ wamid: waInboundDedupe.wamid });
  if (!inserted.length) {
    const row = await db.query.waInboundDedupe.findFirst({ where: eq(waInboundDedupe.wamid, wamid) });
    if (row?.processedAt) return { duplicate: true };
    throw new HttpError("WhatsApp message is already processing; retry later", 503);
  }

  try {
    const result = await handler();
    const [done] = await db.update(waInboundDedupe).set({
      processedAt: new Date(), lockedUntil: null, leaseToken: null,
    }).where(and(eq(waInboundDedupe.wamid, wamid), eq(waInboundDedupe.leaseToken, leaseToken)))
      .returning({ wamid: waInboundDedupe.wamid });
    if (!done) throw new Error("WhatsApp processing lease lost");
    return { duplicate: false, result };
  } catch (err) {
    await db.delete(waInboundDedupe)
      .where(and(eq(waInboundDedupe.wamid, wamid), eq(waInboundDedupe.leaseToken, leaseToken)));
    throw err;
  }
}
