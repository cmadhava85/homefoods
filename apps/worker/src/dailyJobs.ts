import { sql } from "drizzle-orm";
import { platformSettings, type Db } from "@localmeals/db";

/** IST day as an integer, e.g. "2026-12-03" → 20261203. */
export function dayInt(dayKey: string): number {
  return Number(dayKey.replace(/-/g, ""));
}

/**
 * A daily job is due from its IST hour until midnight, once per day — so a worker that was
 * down (deploy, crash) at 21:00 still runs EOD when it comes back that evening.
 */
export function dailyJobDue(hour: number, runHour: number, lastDay: number | null, today: number): boolean {
  return hour >= runHour && (lastDay == null || lastDay < today);
}

const key = (job: string) => `job_last_day:${job}`;

export async function lastRunDay(db: Db, job: string): Promise<number | null> {
  const row = await db.query.platformSettings.findFirst({ where: (t, { eq }) => eq(t.key, key(job)) });
  return row?.intValue ?? null;
}

/** Atomically mark today as run. False when another worker already claimed it. */
export async function claimDailyRun(db: Db, job: string, today: number): Promise<boolean> {
  const rows = await db
    .insert(platformSettings)
    .values({ key: key(job), intValue: today, updatedBy: "worker" })
    .onConflictDoUpdate({
      target: platformSettings.key,
      set: { intValue: today, updatedAt: new Date() },
      setWhere: sql`${platformSettings.intValue} < ${today}`,
    })
    .returning({ key: platformSettings.key });
  return rows.length > 0;
}

/** Undo a claim after the job failed so the next poll retries it. */
export async function releaseDailyRun(db: Db, job: string, previous: number | null): Promise<void> {
  await db
    .update(platformSettings)
    .set({ intValue: previous ?? 0, updatedAt: new Date() })
    .where(sql`${platformSettings.key} = ${key(job)}`);
}
