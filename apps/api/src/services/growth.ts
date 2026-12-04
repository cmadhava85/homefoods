/**
 * P2 growth features. Each is behind its own Admin → Features toggle (all default OFF):
 * repeat plans, service-area waitlist, recommendations, referral credit and loyalty credit.
 */
import { randomBytes } from "node:crypto";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  areaWaitlist,
  localities,
  orders,
  referralCodes,
  referrals,
  repeatPlans,
  type Db,
  type DbOrTx,
} from "@localmeals/db";
import {
  DomainError,
  LOYALTY_CREDIT_PAISE,
  LOYALTY_EVERY_DELIVERED,
  NEARBY_KITCHEN_RADIUS_KM,
  REFERRAL_CREDIT_PAISE,
  REPEAT_PLAN_QTY_MAX,
  isLoyaltyMilestone,
  nextPlanServiceDates,
  normalizePlanDays,
  normalizeReferralCode,
  referralCodeFromBytes,
  serviceDateISO,
  type FeatureFlagKey,
  type MealPeriod,
} from "@localmeals/domain";
import { getFeatureFlags } from "./featureFlags.js";
import { addCredit } from "./credits.js";

function envPaise(name: string, fallback: number) {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : fallback;
}

export function referralCreditPaise() {
  return envPaise("REFERRAL_CREDIT_PAISE", REFERRAL_CREDIT_PAISE);
}

export function loyaltyRule() {
  const every = envPaise("LOYALTY_EVERY_DELIVERED", LOYALTY_EVERY_DELIVERED);
  return {
    every: every > 0 ? every : LOYALTY_EVERY_DELIVERED,
    creditPaise: envPaise("LOYALTY_CREDIT_PAISE", LOYALTY_CREDIT_PAISE),
  };
}

function featureOff(key: FeatureFlagKey) {
  return new DomainError("This feature is not available right now", 404, `${key}_off`);
}

async function assertOn(db: Db, key: FeatureFlagKey) {
  const flags = await getFeatureFlags(db);
  if (flags[key] !== true) throw featureOff(key);
}

async function cookBySlug(db: Db, slug: string) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, slug),
  });
  if (!cook) throw new DomainError("Kitchen not found", 404, "kitchen_not_found");
  return cook;
}

// ---------------------------------------------------------------------------
// Repeat plans — no automatic charges
// ---------------------------------------------------------------------------

export async function listRepeatPlans(db: Db, mobile: string) {
  await assertOn(db, "repeat_plans_enabled");
  const rows = await db.query.repeatPlans.findMany({
    where: (t, { eq: e }) => e(t.customerMobile, mobile),
    orderBy: (t, { asc }) => [asc(t.id)],
  });
  const today = serviceDateISO();
  const out = [];
  for (const p of rows) {
    const cook = await db.query.cookProfiles.findFirst({
      where: (t, { eq: e }) => e(t.id, p.cookId),
    });
    out.push({
      id: p.id,
      cookSlug: cook?.slugHandle ?? null,
      kitchenName: cook?.kitchenName ?? null,
      mealType: p.mealType,
      daysOfWeek: p.daysOfWeek,
      qty: p.qty,
      spice: p.spice,
      pausedUntil: p.pausedUntil ?? null,
      nextDates: nextPlanServiceDates(p.daysOfWeek, today, p.pausedUntil),
    });
  }
  return { plans: out };
}

export async function saveRepeatPlan(
  db: Db,
  mobile: string,
  input: {
    cookSlug: string;
    mealType?: MealPeriod;
    daysOfWeek: number[];
    qty?: number;
    spice?: "NORMAL" | "LESS";
  },
) {
  await assertOn(db, "repeat_plans_enabled");
  const cook = await cookBySlug(db, input.cookSlug);
  let days: number[];
  try {
    days = normalizePlanDays(input.daysOfWeek);
  } catch (e) {
    throw new DomainError((e as Error).message, 400, "plan_days_required");
  }
  const qty = input.qty ?? 1;
  if (!Number.isInteger(qty) || qty < 1 || qty > REPEAT_PLAN_QTY_MAX) {
    throw DomainError.badRequest(`Plan quantity must be 1–${REPEAT_PLAN_QTY_MAX}`);
  }
  const mealType = input.mealType ?? "LUNCH";
  await db
    .insert(repeatPlans)
    .values({
      cookId: cook.id,
      customerMobile: mobile,
      mealType,
      daysOfWeek: days,
      qty,
      spice: input.spice ?? "NORMAL",
    })
    .onConflictDoUpdate({
      target: [repeatPlans.cookId, repeatPlans.customerMobile, repeatPlans.mealType],
      set: { daysOfWeek: days, qty, spice: input.spice ?? "NORMAL", updatedAt: new Date() },
    });
  return listRepeatPlans(db, mobile);
}

async function ownPlan(db: Db, mobile: string, id: number) {
  const plan = await db.query.repeatPlans.findFirst({
    where: (t, { eq: e, and: a }) => a(e(t.id, id), e(t.customerMobile, mobile)),
  });
  if (!plan) throw new DomainError("Plan not found", 404, "plan_not_found");
  return plan;
}

export async function pauseRepeatPlan(db: Db, mobile: string, id: number, pausedUntil: string | null) {
  await assertOn(db, "repeat_plans_enabled");
  await ownPlan(db, mobile, id);
  await db
    .update(repeatPlans)
    .set({ pausedUntil, updatedAt: new Date() })
    .where(eq(repeatPlans.id, id));
  return listRepeatPlans(db, mobile);
}

export async function deleteRepeatPlan(db: Db, mobile: string, id: number) {
  await assertOn(db, "repeat_plans_enabled");
  await ownPlan(db, mobile, id);
  await db.delete(repeatPlans).where(eq(repeatPlans.id, id));
  return listRepeatPlans(db, mobile);
}

/**
 * Next week's cart for review: one plate per planned day that is open for orders. Prefers a dish
 * the customer saved; otherwise the first plate on that day's menu. Nothing is reserved or charged.
 */
export async function repeatPlanCart(db: Db, mobile: string, id: number) {
  await assertOn(db, "repeat_plans_enabled");
  const plan = await ownPlan(db, mobile, id);
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.id, plan.cookId),
  });
  if (!cook) throw new DomainError("Kitchen not found", 404, "kitchen_not_found");
  const today = serviceDateISO();
  const dates = nextPlanServiceDates(plan.daysOfWeek, today, plan.pausedUntil);
  const { getKitchenWeekPlan } = await import("./orders.js");
  const week = await getKitchenWeekPlan(db, cook.slugHandle, {
    from: today,
    days: 8,
    mealType: plan.mealType as MealPeriod,
  });
  const saved = await db.query.customerFavoriteDishes.findMany({
    where: (t, { eq: e, and: a }) => a(e(t.cookId, cook.id), e(t.customerMobile, mobile)),
  });
  const savedNames = new Set(saved.map((d) => d.itemName.toLowerCase()));
  const lines = [];
  const unavailable: string[] = [];
  for (const date of dates) {
    const day = week?.plan.find((d) => d.serviceDate === date);
    const menus = (day?.menus ?? []) as Array<{
      id: number;
      itemName: string;
      itemNameTa?: string | null;
      pricePaise: number;
    }>;
    if (!day?.orderingOpen || menus.length === 0) {
      unavailable.push(date);
      continue;
    }
    const pick = menus.find((m) => savedNames.has(m.itemName.toLowerCase())) ?? menus[0];
    lines.push({
      menuItemId: pick.id,
      itemName: pick.itemName,
      itemNameTa: pick.itemNameTa ?? null,
      serviceDate: date,
      pricePaise: pick.pricePaise,
      qty: plan.qty,
      spice: plan.spice,
    });
  }
  return { cookSlug: cook.slugHandle, mealType: plan.mealType, lines, unavailable };
}

// ---------------------------------------------------------------------------
// Service-area waitlist
// ---------------------------------------------------------------------------

export async function joinAreaWaitlist(db: Db, mobile: string, pinCode: string) {
  await assertOn(db, "area_waitlist_enabled");
  if (!/^\d{6}$/.test(pinCode)) {
    throw new DomainError("Enter a 6-digit area code", 400, "invalid_pin");
  }
  await db.insert(areaWaitlist).values({ pinCode, customerMobile: mobile }).onConflictDoNothing();
  return { ok: true as const, pinCode };
}

export async function leaveAreaWaitlist(db: Db, mobile: string, pinCode: string) {
  await db
    .delete(areaWaitlist)
    .where(and(eq(areaWaitlist.pinCode, pinCode), eq(areaWaitlist.customerMobile, mobile)));
  return { ok: true as const, pinCode };
}

export async function areaWaitlistSummary(db: Db) {
  const rows = await db
    .select({ pinCode: areaWaitlist.pinCode, customers: count() })
    .from(areaWaitlist)
    .groupBy(areaWaitlist.pinCode)
    .orderBy(sql`count(*) desc`, areaWaitlist.pinCode)
    .limit(200);
  const supply = new Map<string, number>();
  const cooks = await db.query.cookProfiles.findMany({
    where: (t, { and: a, eq: e }) => a(e(t.onboardingStatus, "LIVE"), e(t.isActive, true)),
    columns: { pinCode: true, serviceAreas: true },
  });
  for (const c of cooks) {
    const pins = new Set([c.pinCode, ...(c.serviceAreas ?? []).map((a) => a.pinCode)]);
    for (const p of pins) supply.set(p, (supply.get(p) ?? 0) + 1);
  }
  const names = new Map<string, string>();
  if (rows.length) {
    const areaRows = await db
      .selectDistinctOn([localities.pinCode], { pinCode: localities.pinCode, name: localities.name })
      .from(localities)
      .where(inArray(localities.pinCode, rows.map((r) => r.pinCode)))
      .orderBy(localities.pinCode, localities.name);
    for (const a of areaRows) names.set(a.pinCode, a.name);
  }
  return {
    pins: rows.map((r) => ({
      pinCode: r.pinCode,
      customers: Number(r.customers),
      kitchens: supply.get(r.pinCode) ?? 0,
      area: names.get(r.pinCode) ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Recommendations
// ---------------------------------------------------------------------------

/** Kitchens to suggest where the customer is browsing (search area / location), else their profile PIN. */
export async function recommendKitchens(
  db: Db,
  mobile: string,
  limit = 4,
  where: { pinCode?: string; near?: { lat: number; lng: number } } = {},
) {
  await assertOn(db, "recommendations_enabled");
  const user = await db.query.users.findFirst({
    where: (t, { eq: e }) => e(t.mobileNumber, mobile),
  });
  const { listKitchens } = await import("./orders.js");
  const pinCode = where.pinCode ?? (where.near ? undefined : (user?.pinCode ?? undefined));
  const near = where.near ? { ...where.near, radiusKm: NEARBY_KITCHEN_RADIUS_KM } : undefined;
  const candidates = await listKitchens(db, pinCode, near);

  const saved = await db.query.customerFavoriteKitchens.findMany({
    where: (t, { eq: e }) => e(t.customerMobile, mobile),
  });
  const orderedRows = await db
    .selectDistinct({ cookId: orders.cookId })
    .from(orders)
    .where(and(eq(orders.customerMobile, mobile), eq(orders.status, "DELIVERED")));
  const knownIds = new Set([...saved.map((s) => s.cookId), ...orderedRows.map((r) => r.cookId)]);
  const knownTags = new Set<string>();
  for (const k of candidates) {
    if (knownIds.has(k.id)) for (const tag of k.cuisineTags ?? []) knownTags.add(tag.toLowerCase());
  }

  const scored = candidates
    .filter((k) => !knownIds.has(k.id))
    .map((k) => {
      const shared = (k.cuisineTags ?? []).filter((t: string) => knownTags.has(t.toLowerCase()));
      const rating = k.reviews?.public && k.reviews.average != null ? k.reviews.average : 0;
      const score = shared.length * 3 + rating + (k.orderingOpen ? 1 : 0);
      const reason: "cuisine" | "rated" | "nearby" =
        shared.length > 0 ? "cuisine" : rating >= 4 ? "rated" : "nearby";
      return { kitchen: k, score, reason, sharedTags: shared.slice(0, 2) };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.kitchen.distanceKm ?? Infinity) - (b.kitchen.distanceKm ?? Infinity) ||
        a.kitchen.kitchenName.localeCompare(b.kitchen.kitchenName),
    )
    .slice(0, Math.min(Math.max(limit, 1), 8));

  return {
    kitchens: scored.map((s) => ({
      slugHandle: s.kitchen.slugHandle,
      kitchenName: s.kitchen.kitchenName,
      cuisineTags: s.kitchen.cuisineTags ?? [],
      orderingOpen: Boolean(s.kitchen.orderingOpen),
      reason: s.reason,
      sharedTags: s.sharedTags,
    })),
  };
}

// ---------------------------------------------------------------------------
// Referral + loyalty credit
// ---------------------------------------------------------------------------

export async function getReferralSummary(db: Db, mobile: string) {
  await assertOn(db, "referrals_enabled");
  let row = await db.query.referralCodes.findFirst({
    where: (t, { eq: e }) => e(t.customerMobile, mobile),
  });
  for (let attempt = 0; !row && attempt < 5; attempt += 1) {
    const code = referralCodeFromBytes(randomBytes(8));
    await db.insert(referralCodes).values({ customerMobile: mobile, code }).onConflictDoNothing();
    row = await db.query.referralCodes.findFirst({
      where: (t, { eq: e }) => e(t.customerMobile, mobile),
    });
  }
  if (!row) throw new Error("Could not create a referral code");
  const invited = await db.query.referrals.findMany({
    where: (t, { eq: e }) => e(t.referrerMobile, mobile),
  });
  const joined = await db.query.referrals.findFirst({
    where: (t, { eq: e }) => e(t.refereeMobile, mobile),
  });
  return {
    code: row.code,
    rewardPaise: referralCreditPaise(),
    invited: invited.length,
    rewarded: invited.filter((r) => r.rewardedAt).length,
    joinedWithCode: Boolean(joined),
  };
}

/** A new customer enters an invite code before their first delivered order. */
export async function applyReferralCode(db: Db, mobile: string, rawCode: string) {
  await assertOn(db, "referrals_enabled");
  const code = normalizeReferralCode(rawCode);
  if (!code) throw new DomainError("That invite code is not valid", 400, "referral_invalid");
  const owner = await db.query.referralCodes.findFirst({
    where: (t, { eq: e }) => e(t.code, code),
  });
  if (!owner) throw new DomainError("That invite code is not valid", 400, "referral_invalid");
  if (owner.customerMobile === mobile) {
    throw new DomainError("You can’t use your own invite code", 400, "referral_self");
  }
  const [{ delivered }] = await db
    .select({ delivered: count() })
    .from(orders)
    .where(and(eq(orders.customerMobile, mobile), eq(orders.status, "DELIVERED")));
  if (Number(delivered) > 0) {
    throw new DomainError(
      "Invite codes are for new customers before their first delivered order",
      409,
      "referral_not_new",
    );
  }
  const [inserted] = await db
    .insert(referrals)
    .values({ referrerMobile: owner.customerMobile, refereeMobile: mobile })
    .onConflictDoNothing()
    .returning();
  if (!inserted) {
    throw new DomainError("You have already used an invite code", 409, "referral_used");
  }
  return getReferralSummary(db, mobile);
}

export async function getLoyaltySummary(db: Db, mobile: string) {
  await assertOn(db, "loyalty_enabled");
  const rule = loyaltyRule();
  const [{ delivered }] = await db
    .select({ delivered: count() })
    .from(orders)
    .where(and(eq(orders.customerMobile, mobile), eq(orders.status, "DELIVERED")));
  const n = Number(delivered);
  return {
    delivered: n,
    every: rule.every,
    creditPaise: rule.creditPaise,
    untilNext: rule.every - (n % rule.every),
  };
}

/**
 * After an order is delivered: referral credit (both sides, once) and loyalty credit (each Nth
 * delivered meal). Credit keys make every grant idempotent, so retries never pay twice.
 */
export async function grantDeliveryRewards(
  db: DbOrTx,
  order: { id: number; customerMobile: string; updatedAt: Date },
) {
  const flags = await getFeatureFlags(db as Db);
  if (flags.wallet_credit_enabled !== true) return;

  if (flags.referrals_enabled === true) {
    // Claim and both credits commit together: a failure rolls back the claim, so the next
    // delivery retries instead of losing the reward. Credit keys stop any double pay.
    await db.transaction(async (tx) => {
      const pending = await tx.query.referrals.findFirst({
        where: (t, { eq: e }) => and(e(t.refereeMobile, order.customerMobile), isNull(t.rewardedAt)),
      });
      if (!pending) return;
      const [claimed] = await tx
        .update(referrals)
        .set({ rewardedAt: new Date() })
        .where(and(eq(referrals.id, pending.id), isNull(referrals.rewardedAt)))
        .returning();
      if (!claimed) return;
      const amountPaise = referralCreditPaise();
      await addCredit(tx, {
        mobile: claimed.refereeMobile,
        amountPaise,
        reason: "REFERRAL_WELCOME",
        orderId: order.id,
        key: `referral_referee_${claimed.id}`,
      });
      await addCredit(tx, {
        mobile: claimed.referrerMobile,
        amountPaise,
        reason: "REFERRAL_INVITE",
        orderId: order.id,
        key: `referral_referrer_${claimed.id}`,
      });
    });
  }

  if (flags.loyalty_enabled === true) {
    const rule = loyaltyRule();
    // This order's own place among the customer's deliveries (by delivery time, then id). Unlike a
    // live total, two orders delivered at the same moment still land on distinct positions, so a
    // milestone is never skipped; milestones passed before the flag was on are not paid later.
    const [{ position }] = await db
      .select({ position: count() })
      .from(orders)
      .where(
        and(
          eq(orders.customerMobile, order.customerMobile),
          eq(orders.status, "DELIVERED"),
          sql`(${orders.updatedAt}, ${orders.id}) <= (${order.updatedAt.toISOString()}::timestamptz, ${order.id})`,
        ),
      );
    const n = Number(position);
    if (isLoyaltyMilestone(n, rule.every)) {
      await addCredit(db, {
        mobile: order.customerMobile,
        amountPaise: rule.creditPaise,
        reason: "LOYALTY",
        orderId: order.id,
        key: `loyalty_${order.customerMobile}_${n}`,
      });
    }
  }
}
