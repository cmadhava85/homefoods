import { eq } from "drizzle-orm";
import { adminActionLog, cookProfiles, platformSettings, type Db } from "@localmeals/db";
import {
  DEFAULT_COOK_COMMISSION_BPS,
  DomainError,
  MAX_COOK_COMMISSION_BPS,
  MAX_PLATFORM_FEE_PAISE,
  PLATFORM_FEE_PAISE,
  effectiveCommissionBps,
} from "@localmeals/domain";
import { isSoloKitchenMode } from "../soloKitchen.js";

export const PLATFORM_FEE_KEY = "platform_fee_paise";
export const COOK_COMMISSION_KEY = "cook_commission_bps";
export const SESSION_TTL_CUSTOMER_KEY = "session_ttl_hours_customer";
export const SESSION_TTL_COOK_KEY = "session_ttl_hours_cook";
export const SESSION_TTL_ADMIN_KEY = "session_ttl_hours_admin";

/** Floor / ceiling for Admin → session policy (hours). */
export const MIN_SESSION_TTL_HOURS = 1;
export const MAX_SESSION_TTL_HOURS = 168; // 7 days

export type PlatformPricing = {
  platformFeePaise: number;
  cookCommissionBps: number;
};

export type SessionPolicy = {
  customerHours: number;
  cookHours: number;
  adminHours: number;
};

let cache: { at: number; pricing: PlatformPricing } | null = null;
let sessionCache: { at: number; policy: SessionPolicy } | null = null;
const CACHE_MS = 5_000;

/** Env default for JWT lifetime when Admin has not set a row yet. */
export function envDefaultSessionHours(): number {
  const n = Number(process.env.SESSION_TTL_HOURS || 24);
  if (!Number.isFinite(n)) return 24;
  return Math.min(MAX_SESSION_TTL_HOURS, Math.max(MIN_SESSION_TTL_HOURS, Math.trunc(n)));
}

/** First-boot values: solo launch keeps ₹0 fee + 0% commission until multi-cook / admin changes. */
function seedValues(): Record<string, number> {
  return {
    [PLATFORM_FEE_KEY]: isSoloKitchenMode() ? 0 : PLATFORM_FEE_PAISE,
    [COOK_COMMISSION_KEY]: isSoloKitchenMode() ? 0 : DEFAULT_COOK_COMMISSION_BPS,
  };
}

async function ensurePricingRows(db: Db) {
  const seeds = seedValues();
  await db
    .insert(platformSettings)
    .values(Object.entries(seeds).map(([key, intValue]) => ({ key, intValue })))
    .onConflictDoNothing();
}

async function loadRows(db: Db) {
  await ensurePricingRows(db);
  const rows = await db.query.platformSettings.findMany();
  return new Map(rows.map((r) => [r.key, r]));
}

/** Live platform fee + default cook commission (cached briefly, like feature flags). */
export async function getPlatformPricing(db: Db): Promise<PlatformPricing> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.pricing;
  const rows = await loadRows(db);
  const seeds = seedValues();
  const pricing = {
    platformFeePaise: rows.get(PLATFORM_FEE_KEY)?.intValue ?? seeds[PLATFORM_FEE_KEY],
    cookCommissionBps: rows.get(COOK_COMMISSION_KEY)?.intValue ?? seeds[COOK_COMMISSION_KEY],
  };
  cache = { at: Date.now(), pricing };
  return pricing;
}

/** Commission to snapshot on a new order / booking for this cook. */
export async function commissionBpsForCook(
  db: Db,
  cook: { commissionBps?: number | null },
): Promise<number> {
  // Own-kitchen launch: no platform cut until solo env is cleared.
  if (isSoloKitchenMode()) return 0;
  const { cookCommissionBps } = await getPlatformPricing(db);
  return effectiveCommissionBps(cookCommissionBps, cook.commissionBps);
}

export async function getPricingForAdmin(db: Db) {
  const rows = await loadRows(db);
  const pricing = await getPlatformPricing(db);
  const fee = rows.get(PLATFORM_FEE_KEY);
  const commission = rows.get(COOK_COMMISSION_KEY);
  const latest = [fee, commission]
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  return {
    ...pricing,
    maxPlatformFeePaise: MAX_PLATFORM_FEE_PAISE,
    maxCookCommissionBps: MAX_COOK_COMMISSION_BPS,
    updatedAt: latest?.updatedAt ?? null,
    updatedBy: latest?.updatedBy ?? null,
  };
}

function assertInRange(value: number, max: number, label: string) {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new DomainError(`${label} must be between 0 and ${max}`, 400, "pricing_out_of_range");
  }
}

export async function setPlatformPricing(
  db: Db,
  input: { platformFeePaise?: number; cookCommissionBps?: number; actor?: string },
) {
  const changes: Array<[string, number]> = [];
  if (input.platformFeePaise !== undefined) {
    assertInRange(input.platformFeePaise, MAX_PLATFORM_FEE_PAISE, "Platform fee (paise)");
    changes.push([PLATFORM_FEE_KEY, input.platformFeePaise]);
  }
  if (input.cookCommissionBps !== undefined) {
    assertInRange(input.cookCommissionBps, MAX_COOK_COMMISSION_BPS, "Cook commission (bps)");
    changes.push([COOK_COMMISSION_KEY, input.cookCommissionBps]);
  }
  if (!changes.length) throw new DomainError("Nothing to update", 400, "pricing_empty");

  await ensurePricingRows(db);
  const before = await getPlatformPricing(db);
  const actor = input.actor ?? "admin";
  for (const [key, intValue] of changes) {
    await db
      .update(platformSettings)
      .set({ intValue, updatedAt: new Date(), updatedBy: actor })
      .where(eq(platformSettings.key, key));
  }
  cache = null;
  await db.insert(adminActionLog).values({
    actor,
    action: "PRICING_UPDATED",
    entityType: "platform_settings",
    entityId: changes.map(([k]) => k).join(","),
    reason: "Updated via admin",
    payload: { before, after: Object.fromEntries(changes) },
  });
  return getPricingForAdmin(db);
}

/** Per-cook commission override; null restores the platform default. */
export async function setCookCommission(
  db: Db,
  input: { cookId: string; commissionBps: number | null; actor?: string },
) {
  if (input.commissionBps !== null) {
    assertInRange(input.commissionBps, MAX_COOK_COMMISSION_BPS, "Cook commission (bps)");
  }
  const existing = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.id, input.cookId),
  });
  if (!existing) throw DomainError.notFound("Cook not found");
  const [row] = await db
    .update(cookProfiles)
    .set({ commissionBps: input.commissionBps })
    .where(eq(cookProfiles.id, input.cookId))
    .returning();
  await db.insert(adminActionLog).values({
    actor: input.actor ?? "admin",
    action: "COOK_COMMISSION_SET",
    entityType: "cook",
    entityId: input.cookId,
    reason: input.commissionBps === null ? "Reset to platform default" : "Override via admin",
    payload: { before: existing.commissionBps, after: input.commissionBps },
  });
  return row;
}

export function clearPlatformPricingCache() {
  cache = null;
  sessionCache = null;
}

async function ensureSessionPolicyRows(db: Db) {
  const def = envDefaultSessionHours();
  await db
    .insert(platformSettings)
    .values([
      { key: SESSION_TTL_CUSTOMER_KEY, intValue: def },
      { key: SESSION_TTL_COOK_KEY, intValue: def },
      { key: SESSION_TTL_ADMIN_KEY, intValue: def },
    ])
    .onConflictDoNothing();
}

/** Live JWT / lm_session lifetimes by role (hours), cached briefly. */
export async function getSessionPolicy(db: Db): Promise<SessionPolicy> {
  if (sessionCache && Date.now() - sessionCache.at < CACHE_MS) return sessionCache.policy;
  await ensureSessionPolicyRows(db);
  const rows = await db.query.platformSettings.findMany();
  const byKey = new Map(rows.map((r) => [r.key, r.intValue]));
  const def = envDefaultSessionHours();
  const clamp = (v: number | undefined) => {
    const n = v ?? def;
    return Math.min(MAX_SESSION_TTL_HOURS, Math.max(MIN_SESSION_TTL_HOURS, n));
  };
  const policy = {
    customerHours: clamp(byKey.get(SESSION_TTL_CUSTOMER_KEY)),
    cookHours: clamp(byKey.get(SESSION_TTL_COOK_KEY)),
    adminHours: clamp(byKey.get(SESSION_TTL_ADMIN_KEY)),
  };
  sessionCache = { at: Date.now(), policy };
  return policy;
}

export async function sessionTtlHoursForRole(
  db: Db,
  role: "CUSTOMER" | "COOK" | "ADMIN",
): Promise<number> {
  const policy = await getSessionPolicy(db);
  if (role === "COOK") return policy.cookHours;
  if (role === "ADMIN") return policy.adminHours;
  return policy.customerHours;
}

export async function getSessionPolicyForAdmin(db: Db) {
  await ensureSessionPolicyRows(db);
  const policy = await getSessionPolicy(db);
  const rows = await db.query.platformSettings.findMany();
  const relevant = rows.filter((r) =>
    [SESSION_TTL_CUSTOMER_KEY, SESSION_TTL_COOK_KEY, SESSION_TTL_ADMIN_KEY].includes(r.key),
  );
  const latest = [...relevant].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  return {
    ...policy,
    minHours: MIN_SESSION_TTL_HOURS,
    maxHours: MAX_SESSION_TTL_HOURS,
    updatedAt: latest?.updatedAt ?? null,
    updatedBy: latest?.updatedBy ?? null,
  };
}

export async function setSessionPolicy(
  db: Db,
  input: {
    customerHours?: number;
    cookHours?: number;
    adminHours?: number;
    actor?: string;
  },
) {
  const changes: Array<[string, number]> = [];
  const push = (key: string, value: number | undefined, label: string) => {
    if (value === undefined) return;
    if (!Number.isInteger(value) || value < MIN_SESSION_TTL_HOURS || value > MAX_SESSION_TTL_HOURS) {
      throw new DomainError(
        `${label} must be between ${MIN_SESSION_TTL_HOURS} and ${MAX_SESSION_TTL_HOURS} hours`,
        400,
        "session_ttl_out_of_range",
      );
    }
    changes.push([key, value]);
  };
  push(SESSION_TTL_CUSTOMER_KEY, input.customerHours, "Customer session (hours)");
  push(SESSION_TTL_COOK_KEY, input.cookHours, "Cook session (hours)");
  push(SESSION_TTL_ADMIN_KEY, input.adminHours, "Admin session (hours)");
  if (!changes.length) throw new DomainError("Nothing to update", 400, "session_policy_empty");

  await ensureSessionPolicyRows(db);
  const before = await getSessionPolicy(db);
  const actor = input.actor ?? "admin";
  for (const [key, intValue] of changes) {
    await db
      .update(platformSettings)
      .set({ intValue, updatedAt: new Date(), updatedBy: actor })
      .where(eq(platformSettings.key, key));
  }
  sessionCache = null;
  await db.insert(adminActionLog).values({
    actor,
    action: "SESSION_POLICY_UPDATED",
    entityType: "platform_settings",
    entityId: changes.map(([k]) => k).join(","),
    reason: "Updated via admin",
    payload: { before, after: Object.fromEntries(changes) },
  });
  return getSessionPolicyForAdmin(db);
}
