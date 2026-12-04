import { and, eq, gte, inArray, lte } from "drizzle-orm";
import {
  cookCapacityOverrides,
  cookMealSettings,
  cookMenuTemplates,
  cookProfiles,
  cookSavedPlates,
  cutoffLocks,
  dailyMenus,
  orders,
  outbox,
  platformEventLedger,
  type CookMenuTemplateItem,
  type Db,
} from "@localmeals/db";
import { LogEvent, createServiceLogger } from "@localmeals/observability";
import {
  assertCanAcceptPaidOrders,
  assertFulfillmentOffersValid,
  assertMealCutoff,
  assertMealDeliveryWindow,
  addDaysISO,
  cookFulfillmentOffersFromRow,
  dayOfWeekForServiceDate,
  defaultMealSchedule,
  describeWeekDiscount,
  formatCutoffLabel,
  formatDeliveryWindowLabel,
  formatOrderPaidFeedPreview,
  isAtOrPastCutoff,
  isIntakePausedForDate,
  groupCookStops,
  mealLabel,
  MEAL_PERIODS,
  normalizeWeekDiscountRule,
  serviceDateISO,
  WEEKDAY_SHORT,
  type DeliveryWindow,
  type MealPeriod,
  commissionPaise,
  cookDeliveryPayoutPaise,
  DomainError,
  isDomainError,
  lineFoodNetPaise,
  MENU_TEMPLATE_MAX_ITEMS,
  suggestTamilDishName,
} from "@localmeals/domain";
import { buildMultiStopMapsUrl, getWhatsAppProvider } from "@localmeals/adapters";
import { enqueueOutbox } from "./outboxEnqueue.js";
import { notifyOrderStatus } from "./orderStatusNotifications.js";
import {
  loadMealSettingsRows,
  scheduleForCook,
  transitionOrder,
} from "./orders.js";

const log = createServiceLogger("localmeals-api");

/** Same plate name (case-insensitive) already in this meal + date/weekday slot. */
export const MENU_PLATE_DUPLICATE_MSG =
  "That plate is already on this day — remove it first";

function normalizePlateNameKey(name: string): string {
  return name.trim().toLowerCase();
}

function menuSlotMatches(
  row: { serviceDate: string | null; dayOfWeek: number | null },
  opts: { weeklyOnly: boolean; serviceDate: string | null; dayOfWeek: number | null },
): boolean {
  if (opts.weeklyOnly) {
    return row.serviceDate == null && row.dayOfWeek === opts.dayOfWeek;
  }
  return row.serviceDate === opts.serviceDate;
}

async function assertNoDuplicateMenuPlate(
  db: Db,
  opts: {
    cookId: string;
    mealType: MealPeriod;
    itemName: string;
    weeklyOnly: boolean;
    serviceDate: string | null;
    dayOfWeek: number | null;
    /** When renaming/moving an existing row. */
    excludeId?: number;
  },
) {
  const key = normalizePlateNameKey(opts.itemName);
  if (!key) return;
  const rows = await db.query.dailyMenus.findMany({
    where: (t, { eq: e, and: a }) => a(e(t.cookId, opts.cookId), e(t.mealType, opts.mealType)),
  });
  const hit = rows.find(
    (m) =>
      m.id !== opts.excludeId &&
      normalizePlateNameKey(m.itemName) === key &&
      menuSlotMatches(m, opts),
  );
  if (hit) throw DomainError.conflict(MENU_PLATE_DUPLICATE_MSG);
}

export async function ensureCookMealSettings(db: Db, cookId: string) {
  const existing = await loadMealSettingsRows(db, cookId);
  const have = new Set(existing.map((r) => r.mealType));
  for (const meal of MEAL_PERIODS) {
    if (have.has(meal)) continue;
    const def = defaultMealSchedule(meal);
    await db.insert(cookMealSettings).values({
      cookId,
      mealType: meal,
      enabled: def.enabled,
      cutoffHour: def.cutoff.hour,
      cutoffMinute: def.cutoff.minute,
      deliveryStartHour: def.deliveryWindow.startHour,
      deliveryStartMinute: def.deliveryWindow.startMinute,
      deliveryEndHour: def.deliveryWindow.endHour,
      deliveryEndMinute: def.deliveryWindow.endMinute,
    });
  }
}

export async function getCookMealSettings(db: Db, cookSlug: string) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, cookSlug),
  });
  if (!cook) throw new Error("Cook not found");
  await ensureCookMealSettings(db, cook.id);
  const rows = await loadMealSettingsRows(db, cook.id);
  const weekRule = normalizeWeekDiscountRule({
    percent: cook.weekDiscountPercent,
    minDays: cook.weekDiscountMinDays,
  });
  const { getFeatureFlags } = await import("./featureFlags.js");
  const { isFeatureEnabled } = await import("@localmeals/domain");
  const flags = await getFeatureFlags(db);
  return {
    cook: { id: cook.id, kitchenName: cook.kitchenName, slugHandle: cook.slugHandle },
    weekDiscount: {
      percent: weekRule.percent,
      minDays: weekRule.minDays,
      label: describeWeekDiscount(weekRule),
      platformEnabled: isFeatureEnabled(flags, "week_discount_enabled"),
    },
    pickup: {
      enabled: Boolean(cook.pickupEnabled),
      landmark: cook.pickupLandmark?.trim() || null,
      platformEnabled: isFeatureEnabled(flags, "pickup_enabled"),
    },
    intake: {
      paused: isIntakePausedForDate(cook.intakePausedDate, serviceDateISO()),
      pausedDate: cook.intakePausedDate ?? null,
      serviceDate: serviceDateISO(),
    },
    lateOrders: {
      enabled: cook.lateOrdersEnabled !== false,
      platformEnabled: isFeatureEnabled(flags, "late_orders_enabled"),
    },
    fulfillmentOffers: cookFulfillmentOffersFromRow(cook),
    delivery: {
      type: (cook.deliveryType === "PARTNER" ? "PARTNER" : "SELF") as "SELF" | "PARTNER",
      platformPartnerEnabled: isFeatureEnabled(flags, "partner_delivery_enabled"),
      /** Active partner path on dispatch when flag ON and type PARTNER. */
      partnerActive:
        isFeatureEnabled(flags, "partner_delivery_enabled") && cook.deliveryType === "PARTNER",
    },
    meals: MEAL_PERIODS.map((meal) => {
      const row = rows.find((r) => r.mealType === meal) ?? null;
      const def = defaultMealSchedule(meal);
      const enabled = meal === "LUNCH" ? true : (row?.enabled ?? def.enabled);
      const cutoff = {
        hour: row?.cutoffHour ?? def.cutoff.hour,
        minute: row?.cutoffMinute ?? def.cutoff.minute,
      };
      const deliveryWindow = {
        startHour: row?.deliveryStartHour ?? def.deliveryWindow.startHour,
        startMinute: row?.deliveryStartMinute ?? def.deliveryWindow.startMinute,
        endHour: row?.deliveryEndHour ?? def.deliveryWindow.endHour,
        endMinute: row?.deliveryEndMinute ?? def.deliveryWindow.endMinute,
      };
      return {
        mealType: meal,
        mealLabel: mealLabel(meal),
        enabled,
        cutoffHour: cutoff.hour,
        cutoffMinute: cutoff.minute,
        cutoff: formatCutoffLabel(cutoff),
        deliveryWindow,
        deliveryWindowLabel: formatDeliveryWindowLabel(deliveryWindow),
      };
    }),
  };
}

export async function updateCookMealSettings(
  db: Db,
  cookSlug: string,
  mealType: MealPeriod,
  patch: {
    enabled?: boolean;
    cutoffHour?: number;
    cutoffMinute?: number;
    deliveryWindow?: DeliveryWindow;
  },
) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, cookSlug),
  });
  if (!cook) throw new Error("Cook not found");
  await ensureCookMealSettings(db, cook.id);

  const current = (await loadMealSettingsRows(db, cook.id)).find((r) => r.mealType === mealType);
  const def = defaultMealSchedule(mealType);
  const enabled = mealType === "LUNCH" ? true : (patch.enabled ?? current?.enabled ?? def.enabled);
  const cutoffHour = patch.cutoffHour ?? current?.cutoffHour ?? def.cutoff.hour;
  const cutoffMinute = patch.cutoffMinute ?? current?.cutoffMinute ?? def.cutoff.minute;
  const deliveryWindow = patch.deliveryWindow ?? {
    startHour: current?.deliveryStartHour ?? def.deliveryWindow.startHour,
    startMinute: current?.deliveryStartMinute ?? def.deliveryWindow.startMinute,
    endHour: current?.deliveryEndHour ?? def.deliveryWindow.endHour,
    endMinute: current?.deliveryEndMinute ?? def.deliveryWindow.endMinute,
  };
  try {
    assertMealDeliveryWindow(mealType, deliveryWindow);
    assertMealCutoff(mealType, { hour: cutoffHour, minute: cutoffMinute }, deliveryWindow);
  } catch (e) {
    throw DomainError.badRequest(e instanceof Error ? e.message : String(e));
  }

  await db
    .update(cookMealSettings)
    .set({
      enabled,
      cutoffHour,
      cutoffMinute,
      deliveryStartHour: deliveryWindow.startHour,
      deliveryStartMinute: deliveryWindow.startMinute,
      deliveryEndHour: deliveryWindow.endHour,
      deliveryEndMinute: deliveryWindow.endMinute,
      updatedAt: new Date(),
    })
    .where(
      and(eq(cookMealSettings.cookId, cook.id), eq(cookMealSettings.mealType, mealType)),
    );

  // Dual-write lunch onto legacy cook_profiles columns
  if (mealType === "LUNCH") {
    await db
      .update(cookProfiles)
      .set({
        lunchCutoffHour: cutoffHour,
        lunchCutoffMinute: cutoffMinute,
        deliveryWindowStartHour: deliveryWindow.startHour,
        deliveryWindowStartMinute: deliveryWindow.startMinute,
        deliveryWindowEndHour: deliveryWindow.endHour,
        deliveryWindowEndMinute: deliveryWindow.endMinute,
      })
      .where(eq(cookProfiles.id, cook.id));
  }

  return getCookMealSettings(db, cookSlug);
}

export async function setCookWeekDiscount(
  db: Db,
  cookSlug: string,
  input: { percent: number; minDays: number },
) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, cookSlug),
  });
  if (!cook) throw new Error("Cook not found");
  const rule = normalizeWeekDiscountRule(input);
  await db
    .update(cookProfiles)
    .set({
      weekDiscountPercent: rule.percent,
      weekDiscountMinDays: rule.minDays,
    })
    .where(eq(cookProfiles.id, cook.id));
  return {
    weekDiscountPercent: rule.percent,
    weekDiscountMinDays: rule.minDays,
    label: describeWeekDiscount(rule),
  };
}

/** Cook opts into pickup when platform `pickup_enabled` is on; landmark required to go live. */
export async function setCookPickupSettings(
  db: Db,
  cookSlug: string,
  input: { pickupEnabled?: boolean; pickupLandmark?: string | null },
) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, cookSlug),
  });
  if (!cook) throw new Error("Cook not found");

  const landmark =
    input.pickupLandmark !== undefined
      ? input.pickupLandmark?.trim() || null
      : cook.pickupLandmark?.trim() || null;
  const enabled =
    input.pickupEnabled !== undefined ? Boolean(input.pickupEnabled) : Boolean(cook.pickupEnabled);

  if (enabled && !landmark) {
    throw DomainError.badRequest("Set a pickup landmark before enabling kitchen pickup");
  }

  const offers = cookFulfillmentOffersFromRow({
    ...cook,
    pickupEnabled: enabled,
  });
  assertFulfillmentOffersValid(offers);

  await db
    .update(cookProfiles)
    .set({
      pickupEnabled: enabled,
      pickupLandmark: landmark,
    })
    .where(eq(cookProfiles.id, cook.id));

  const { getFeatureFlags } = await import("./featureFlags.js");
  const { isFeatureEnabled } = await import("@localmeals/domain");
  const flags = await getFeatureFlags(db);
  const platformEnabled = isFeatureEnabled(flags, "pickup_enabled");
  return {
    pickupEnabled: enabled,
    pickupLandmark: landmark,
    platformEnabled,
    availableToCustomers: Boolean(platformEnabled && enabled && landmark),
    fulfillmentOffers: offers,
  };
}

/**
 * Planned leave (holidays): no new orders for any date in [from, to]. Null clears it.
 * Returns already-placed orders in the range so the cook can plan or contact ops.
 */
export async function setCookLeave(
  db: Db,
  cookSlug: string,
  input: { from: string | null; to: string | null },
) {
  const cook = await requireCookBySlug(db, cookSlug);
  const today = serviceDateISO();
  const { LEAVE_MAX_DAYS_AHEAD } = await import("@localmeals/domain");
  let leaveFrom: string | null = null;
  let leaveTo: string | null = null;
  if (input.from || input.to) {
    if (!input.from || !input.to) throw DomainError.badRequest("Pick both the first and last day of leave");
    if (input.from > input.to) throw DomainError.badRequest("Leave must end on or after it starts");
    if (input.to < today) throw DomainError.badRequest("Leave dates are in the past");
    if (input.to > addDaysISO(today, LEAVE_MAX_DAYS_AHEAD)) {
      throw DomainError.badRequest(`Leave can be planned up to ${LEAVE_MAX_DAYS_AHEAD} days ahead`);
    }
    leaveFrom = input.from < today ? today : input.from;
    leaveTo = input.to;
  }
  await db.update(cookProfiles).set({ leaveFrom, leaveTo }).where(eq(cookProfiles.id, cook.id));
  const ordersInLeave =
    leaveFrom && leaveTo
      ? await db.query.orders.findMany({
          where: (t, { eq: e, and: a, gte: g, lte: l, inArray: ia }) =>
            a(
              e(t.cookId, cook.id),
              g(t.serviceDate, leaveFrom!),
              l(t.serviceDate, leaveTo!),
              ia(t.status, ["AWAITING_PAYMENT", "PAID", "COOKING", "PACKED"]),
            ),
          columns: { publicId: true, serviceDate: true, status: true },
          limit: 200,
        })
      : [];
  return { leaveFrom, leaveTo, ordersInLeave };
}

/** One-tap pause / resume intake for today's service date only. */
export async function setCookIntakePause(
  db: Db,
  cookSlug: string,
  input: { paused: boolean },
) {
  const { assertFeatureEnabled } = await import("./featureFlags.js");
  await assertFeatureEnabled(
    db,
    "cook_intake_pause_enabled",
    "Intake pause is temporarily unavailable",
  );
  const cook = await requireCookBySlug(db, cookSlug);
  const today = serviceDateISO();
  const intakePausedDate = input.paused ? today : null;
  await db
    .update(cookProfiles)
    .set({ intakePausedDate })
    .where(eq(cookProfiles.id, cook.id));
  return {
    paused: Boolean(intakePausedDate),
    pausedDate: intakePausedDate,
    serviceDate: today,
  };
}

/** Cook opts in/out of post–cut-off late order requests. */
export async function setCookLateOrders(
  db: Db,
  cookSlug: string,
  input: { enabled: boolean },
) {
  const cook = await requireCookBySlug(db, cookSlug);
  const enabled = Boolean(input.enabled);
  await db
    .update(cookProfiles)
    .set({ lateOrdersEnabled: enabled })
    .where(eq(cookProfiles.id, cook.id));
  const { getFeatureFlags } = await import("./featureFlags.js");
  const { isFeatureEnabled } = await import("@localmeals/domain");
  const flags = await getFeatureFlags(db);
  return {
    enabled,
    platformEnabled: isFeatureEnabled(flags, "late_orders_enabled"),
  };
}

/**
 * Emergency trim: set how many plates can still be sold today.
 * Soft-held + paid qty stay reserved; today's limit becomes used + remaining (other days keep
 * the kitchen's usual capacity). remaining=0 also pauses intake for today.
 */
export async function trimCookRemainingPlates(
  db: Db,
  cookSlug: string,
  remaining: number,
) {
  if (!Number.isInteger(remaining) || remaining < 0 || remaining > 500) {
    throw DomainError.badRequest("Remaining plates must be a whole number from 0–500");
  }
  const cook = await requireCookBySlug(db, cookSlug);
  const today = serviceDateISO();
  const { usedKitchenDayQty } = await import("./orders.js");
  const used = await usedKitchenDayQty(db, cook.id, today);
  const maxDailyCapacity = used + remaining;
  await upsertCapacityOverride(db, cook.id, today, "DAY", maxDailyCapacity);
  // remaining=0 pauses today; raising remaining again must clear that pause.
  const intakePausedDate =
    remaining === 0 ? today : cook.intakePausedDate === today ? null : cook.intakePausedDate;
  if (intakePausedDate !== cook.intakePausedDate) {
    await db.update(cookProfiles).set({ intakePausedDate }).where(eq(cookProfiles.id, cook.id));
  }
  return {
    serviceDate: today,
    used,
    remaining,
    maxDailyCapacity,
    paused: Boolean(intakePausedDate && isIntakePausedForDate(intakePausedDate, today)),
  };
}

/** Desk snapshot: plates already held/paid today vs max capacity. */
export async function getCookCapacityToday(db: Db, cookSlug: string) {
  const cook = await requireCookBySlug(db, cookSlug);
  const today = serviceDateISO();
  const { usedKitchenDayQty } = await import("./orders.js");
  const used = await usedKitchenDayQty(db, cook.id, today);
  const { capacityLimitsForDate } = await import("./orders.js");
  const max = (await capacityLimitsForDate(db, cook.id, today, cook.maxDailyCapacity)).day;
  return {
    serviceDate: today,
    used,
    maxDailyCapacity: max,
    remaining: Math.max(0, max - used),
    paused: isIntakePausedForDate(cook.intakePausedDate, today),
  };
}

async function upsertCapacityOverride(db: Db, cookId: string, serviceDate: string, scope: string, maxPlates: number) {
  await db
    .insert(cookCapacityOverrides)
    .values({ cookId, serviceDate, scope, maxPlates })
    .onConflictDoUpdate({
      target: [cookCapacityOverrides.cookId, cookCapacityOverrides.serviceDate, cookCapacityOverrides.scope],
      set: { maxPlates, updatedAt: new Date() },
    });
}

const CAPACITY_SCOPES = ["DAY", "BREAKFAST", "LUNCH", "DINNER"] as const;
export const CAPACITY_DAYS_AHEAD = 14;

/** Next days: plates booked vs the day limit, per-meal limits and booked plates per meal. */
export async function listCookCapacity(db: Db, cookSlug: string, days = 7) {
  const cook = await requireCookBySlug(db, cookSlug);
  const { capacityLimitsForDate, usedKitchenDayQty } = await import("./orders.js");
  const today = serviceDateISO();
  const out = [];
  for (let i = 0; i < Math.min(Math.max(days, 1), CAPACITY_DAYS_AHEAD); i += 1) {
    const serviceDate = addDaysISO(today, i);
    const limits = await capacityLimitsForDate(db, cook.id, serviceDate, cook.maxDailyCapacity);
    const meals = [];
    for (const meal of ["BREAKFAST", "LUNCH", "DINNER"] as const) {
      meals.push({
        mealType: meal,
        used: await usedKitchenDayQty(db, cook.id, serviceDate, { mealType: meal }),
        maxPlates: limits.meals[meal] ?? null,
      });
    }
    out.push({
      serviceDate,
      used: await usedKitchenDayQty(db, cook.id, serviceDate),
      maxPlates: limits.day,
      dayOverridden: limits.dayOverridden,
      meals,
    });
  }
  return { defaultDailyCapacity: cook.maxDailyCapacity, days: out };
}

/** Set (or clear with null) the plate limit for one date — whole day or one meal. */
export async function setCookCapacity(
  db: Db,
  cookSlug: string,
  input: { serviceDate: string; scope: (typeof CAPACITY_SCOPES)[number]; maxPlates: number | null },
) {
  const cook = await requireCookBySlug(db, cookSlug);
  const today = serviceDateISO();
  if (input.serviceDate < today || input.serviceDate > addDaysISO(today, CAPACITY_DAYS_AHEAD - 1)) {
    throw DomainError.badRequest(`Pick a date within the next ${CAPACITY_DAYS_AHEAD} days`);
  }
  if (input.maxPlates == null) {
    await db
      .delete(cookCapacityOverrides)
      .where(
        and(
          eq(cookCapacityOverrides.cookId, cook.id),
          eq(cookCapacityOverrides.serviceDate, input.serviceDate),
          eq(cookCapacityOverrides.scope, input.scope),
        ),
      );
  } else {
    await upsertCapacityOverride(db, cook.id, input.serviceDate, input.scope, input.maxPlates);
  }
  return listCookCapacity(db, cookSlug, CAPACITY_DAYS_AHEAD);
}

/** Town fulfillment toggles: cook delivery · pickup · customer arranges. */
export async function setCookFulfillmentOffers(
  db: Db,
  cookSlug: string,
  input: {
    cookDelivery?: boolean;
    customerArrange?: boolean;
    pickupEnabled?: boolean;
    pickupLandmark?: string | null;
  },
) {
  if (input.customerArrange === true) {
    const { assertFeatureEnabled } = await import("./featureFlags.js");
    await assertFeatureEnabled(
      db,
      "customer_arrange_enabled",
      "Customer-arrange fulfillment is turned off by admin",
    );
  }
  const cook = await requireCookBySlug(db, cookSlug);
  const landmark =
    input.pickupLandmark !== undefined
      ? input.pickupLandmark?.trim() || null
      : cook.pickupLandmark?.trim() || null;
  const pickupEnabled =
    input.pickupEnabled !== undefined ? Boolean(input.pickupEnabled) : Boolean(cook.pickupEnabled);
  if (pickupEnabled && !landmark) {
    throw DomainError.badRequest("Set a pickup landmark before enabling kitchen pickup");
  }
  const offerCookDelivery =
    input.cookDelivery !== undefined ? Boolean(input.cookDelivery) : cook.offerCookDelivery !== false;
  const offerCustomerArrange =
    input.customerArrange !== undefined
      ? Boolean(input.customerArrange)
      : Boolean(cook.offerCustomerArrange);

  const offers = {
    cookDelivery: offerCookDelivery,
    pickup: pickupEnabled,
    customerArrange: offerCustomerArrange,
  };
  assertFulfillmentOffersValid(offers);

  await db
    .update(cookProfiles)
    .set({
      offerCookDelivery,
      offerCustomerArrange,
      pickupEnabled,
      pickupLandmark: landmark,
    })
    .where(eq(cookProfiles.id, cook.id));

  const { getFeatureFlags } = await import("./featureFlags.js");
  const { isFeatureEnabled } = await import("@localmeals/domain");
  const flags = await getFeatureFlags(db);
  return {
    fulfillmentOffers: offers,
    pickupEnabled,
    pickupLandmark: landmark,
    pickupPlatformEnabled: isFeatureEnabled(flags, "pickup_enabled"),
  };
}

export async function runMealCutoff(
  db: Db,
  mealType: MealPeriod,
  opts: { cookId?: string; force?: boolean } = {},
) {
  const serviceDate = serviceDateISO();
  const now = new Date();
  const cooks = opts.cookId
    ? await db.query.cookProfiles.findMany({
        where: (t, { eq: e }) => e(t.id, opts.cookId!),
      })
    : await db.query.cookProfiles.findMany({
        where: (t, { eq: e }) => e(t.onboardingStatus, "LIVE"),
      });

  const results = [];
  for (const cook of cooks) {
    const schedule = await scheduleForCook(db, cook, mealType);
    if (!schedule.enabled) {
      results.push({
        cookId: cook.id,
        slugHandle: cook.slugHandle,
        skipped: true,
        reason: `${mealLabel(mealType)} disabled`,
      });
      continue;
    }
    if (
      !opts.force &&
      !isAtOrPastCutoff(mealType, now, serviceDate, schedule.cutoff, schedule.deliveryWindow)
    ) {
      results.push({
        cookId: cook.id,
        slugHandle: cook.slugHandle,
        skipped: true,
        reason: `before cook cut-off ${formatCutoffLabel(schedule.cutoff)}`,
      });
      continue;
    }

    const paidOrders = await db.query.orders.findMany({
      where: (t, { eq: e, and: a, inArray: ia }) =>
        a(
          e(t.cookId, cook.id),
          e(t.serviceDate, serviceDate),
          e(t.mealType, mealType),
          ia(t.status, ["PAID", "COOKING"]),
        ),
    });

    const newlyLockedCount = paidOrders.filter((o) => o.status === "PAID").length;
    for (const o of paidOrders) {
      if (o.status === "PAID") {
        await transitionOrder(db, o.id, "COOKING");
      }
    }

    // Club same customer + address into one stop (extra same-day orders stay separate rows).
    const stopGroups = groupCookStops(paidOrders);
    const addresses = stopGroups
      .filter((g) => g.fulfillmentMode !== "PICKUP" && g.deliveryTargetAddress)
      .map((g) => ({
        label: g.orders.map((o) => o.publicId).join("+"),
        address: g.deliveryTargetAddress,
      }));
    const routeMapsUrl = buildMultiStopMapsUrl(addresses);
    const headcount = paidOrders.reduce((n, o) => n + o.qty, 0);
    const lessSpicy = paidOrders
      .filter((o) => o.spice === "LESS")
      .reduce((n, o) => n + o.qty, 0);

    const existingLock = await db.query.cutoffLocks.findFirst({
      where: (t, { eq: e, and: a }) =>
        a(e(t.cookId, cook.id), e(t.serviceDate, serviceDate), e(t.mealType, mealType)),
    });
    if (existingLock) {
      await db
        .update(cutoffLocks)
        .set({ headcount, routeMapsUrl, lockedAt: new Date() })
        .where(eq(cutoffLocks.id, existingLock.id));
    } else {
      await db.insert(cutoffLocks).values({
        cookId: cook.id,
        mealType,
        serviceDate,
        headcount,
        routeMapsUrl,
      });
    }

    if (routeMapsUrl) {
      for (const o of paidOrders) {
        await db
          .update(orders)
          .set({ routeMapsUrl, updatedAt: new Date() })
          .where(eq(orders.id, o.id));
      }
    }

    // Cut-off ticks every 15 min: only message the cook on the first lock, when new paid orders were
    // just locked, or when the cook/admin forces it — never re-send the same manifest each tick.
    if (existingLock && newlyLockedCount === 0 && !opts.force) {
      results.push({
        cookId: cook.id,
        slugHandle: cook.slugHandle,
        mealType,
        headcount,
        skipped: true,
        reason: "already locked",
      });
      continue;
    }

    const wa = getWhatsAppProvider();
    const stopLines = stopGroups.map((g, i) => {
      const lines = g.orders.map(
        (o) => `   · ${o.publicId} · ${o.qty}× ${o.itemName}${o.spice === "LESS" ? " · less spicy" : ""}`,
      );
      const modeTag = g.fulfillmentMode === "PICKUP" ? " · pickup" : "";
      const addr =
        g.fulfillmentMode === "PICKUP"
          ? "Pickup"
          : g.deliveryTargetAddress || "Address missing";
      const head =
        g.orders.length > 1
          ? `${i + 1}. Stop · ${g.totalQty} plates · ${g.orders.length} orders${modeTag}`
          : `${i + 1}. ${g.orders[0].publicId} · ${g.orders[0].qty}× ${g.orders[0].itemName}${modeTag}`;
      return [
        head,
        `   📍 ${addr}`,
        g.orders.length > 1 ? lines.join("\n") : null,
      ]
        .filter(Boolean)
        .join("\n");
    });
    await wa.send({
      to: cook.mobileNumber,
      body: [
        `🔒 ${mealLabel(mealType)} locked · ${headcount} plates · ${serviceDate}`,
        lessSpicy ? `Less spicy: ${lessSpicy}` : null,
        "",
        ...stopLines,
        routeMapsUrl ? `\nRoute: ${routeMapsUrl}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
      buttons: routeMapsUrl ? ["Open route map", "Mark packed"] : ["Mark packed"],
    });

    await enqueueOutbox(db, "CutoffReached", {
      cookId: cook.id,
      cookMobile: cook.mobileNumber,
      serviceDate,
      mealType,
      headcount,
      routeMapsUrl,
    });
    log.info(
      {
        event: LogEvent.CUTOFF_REACHED,
        cookId: cook.id,
        serviceDate,
        mealType,
        headcount,
      },
      "cutoff reached",
    );

    results.push({
      cookId: cook.id,
      slugHandle: cook.slugHandle,
      mealType,
      headcount,
      routeMapsUrl,
      cutoff: formatCutoffLabel(schedule.cutoff),
      lunchCutoff: formatCutoffLabel(schedule.cutoff),
    });
  }

  // After cut-off batch: also drop unpaid rows for earlier service dates.
  const { expireUnpaidOrdersPastServiceDate } = await import("./orders.js");
  const expired = await expireUnpaidOrdersPastServiceDate(db);

  return { serviceDate, mealType, results, unpaidExpired: expired };
}

export async function runLunchCutoff(
  db: Db,
  opts: { cookId?: string; force?: boolean } = {},
) {
  return runMealCutoff(db, "LUNCH", opts);
}

function earningsNote(commissionBps: number) {
  const keep =
    commissionBps > 0
      ? `You earn food minus a ${(commissionBps / 100).toFixed(commissionBps % 100 ? 2 : 0)}% LocalMeals commission.`
      : "You earn 100% of food.";
  return `${keep} Delivery fee and platform fee stay with LocalMeals.`;
}

function foodLinePaise(o: {
  foodPaise: number;
  qty: number;
  foodDiscountPaise?: number | null;
}) {
  return lineFoodNetPaise(o);
}

function payoutLabel(settlement: {
  status: string;
  netPaise: number;
  manualPaidAt: Date | null;
  manualUtr: string | null;
} | null) {
  if (!settlement) {
    return {
      status: "NONE" as const,
      label: "Payout after EOD · when plates are delivered",
      detail: null as string | null,
    };
  }
  if (settlement.manualPaidAt || settlement.status === "COMPLETED" || settlement.status === "TRANSFER_PROCESSED") {
    return {
      status: "PAID" as const,
      label: "Paid",
      detail: settlement.manualUtr
        ? `UTR ${settlement.manualUtr}`
        : `₹${(settlement.netPaise / 100).toFixed(0)} settled`,
    };
  }
  if (settlement.status === "AWAITING_MANUAL_PAY" || settlement.status === "PENDING_TRANSFER") {
    return {
      status: "PENDING" as const,
      label: "Awaiting payout",
      detail: `₹${(settlement.netPaise / 100).toFixed(0)} · Admin marks paid after EOD`,
    };
  }
  return {
    status: "OTHER" as const,
    // Never surface raw DB enum codes on the cook desk chip.
    label: "Payout processing",
    detail: `₹${(settlement.netPaise / 100).toFixed(0)}`,
  };
}

export async function getManifest(
  db: Db,
  cookSlug: string,
  serviceDate = serviceDateISO(),
  mealType: MealPeriod = "LUNCH",
) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, cookSlug),
  });
  if (!cook) throw new Error("Cook not found");
  await ensureCookMealSettings(db, cook.id);
  const schedule = await scheduleForCook(db, cook, mealType);
  const lock = await db.query.cutoffLocks.findFirst({
    where: (t, { eq: e, and: a }) =>
      a(e(t.cookId, cook.id), e(t.serviceDate, serviceDate), e(t.mealType, mealType)),
  });
  const orderRows = await db.query.orders.findMany({
    where: (t, { eq: e, and: a, inArray: ia }) =>
      a(
        e(t.cookId, cook.id),
        e(t.serviceDate, serviceDate),
        e(t.mealType, mealType),
        ia(t.status, [
          "PAID",
          "CANCEL_REQUESTED",
          "COOKING",
          "PACKED",
          "ASSIGNING_RIDER",
          "DISPATCHED",
          "DELAYED",
          "DELIVERED",
          "LOGISTICS_EXCEPTION",
        ]),
      ),
  });

  // Day-wide paid queue (all meals) — what cooks care about for earnings / EOD.
  const dayOrders = await db.query.orders.findMany({
    where: (t, { eq: e, and: a, inArray: ia }) =>
      a(
        e(t.cookId, cook.id),
        e(t.serviceDate, serviceDate),
        ia(t.status, [
          "PAID",
          "CANCEL_REQUESTED",
          "COOKING",
          "PACKED",
          "ASSIGNING_RIDER",
          "DISPATCHED",
          "DELAYED",
          "DELIVERED",
          "LOGISTICS_EXCEPTION",
        ]),
      ),
  });
  const settlement = await db.query.settlements.findFirst({
    where: (t, { eq: e, and: a }) =>
      a(e(t.cookId, cook.id), e(t.businessDate, serviceDate)),
  });

  const mealPlates = orderRows.reduce((n, o) => n + o.qty, 0);
  const mealFoodPaise = orderRows.reduce((n, o) => n + foodLinePaise(o), 0);
  const dayPlates = dayOrders.reduce((n, o) => n + o.qty, 0);
  const dayFoodPaise = dayOrders.reduce((n, o) => n + foodLinePaise(o), 0);
  const deliveredOrders = dayOrders.filter((o) => o.status === "DELIVERED" && !o.settlementHold);
  const deliveredFoodPaise = deliveredOrders.reduce((n, o) => n + foodLinePaise(o), 0);
  const deliveredDeliveryPaise = deliveredOrders.reduce((n, o) => n + cookDeliveryPayoutPaise(o), 0);
  const dayCommissionPaise = dayOrders.reduce(
    (n, o) => n + commissionPaise(foodLinePaise(o), o.commissionBps),
    0,
  );
  const { commissionBpsForCook } = await import("./platformSettings.js");
  const currentCommissionBps = await commissionBpsForCook(db, cook);
  const heldPlates = dayOrders
    .filter((o) => o.settlementHold)
    .reduce((n, o) => n + o.qty, 0);
  const payout = payoutLabel(settlement ?? null);
  const { sumPendingClawbackPaise } = await import("./cookClawback.js");
  const pendingClawbackPaise = await sumPendingClawbackPaise(db, cook.id);

  const { getFeatureFlags } = await import("./featureFlags.js");
  const { isFeatureEnabled } = await import("@localmeals/domain");
  const { partnerTrackingUrl } = await import("./partnerLogistics.js");
  const flags = await getFeatureFlags(db);
  const partnerActive =
    isFeatureEnabled(flags, "partner_delivery_enabled") && cook.deliveryType === "PARTNER";

  return {
    cook: {
      id: cook.id,
      kitchenName: cook.kitchenName,
      slugHandle: cook.slugHandle,
      mobileNumber: cook.mobileNumber,
      deliveryType: cook.deliveryType === "PARTNER" ? "PARTNER" : "SELF",
    },
    delivery: {
      type: cook.deliveryType === "PARTNER" ? "PARTNER" : "SELF",
      platformPartnerEnabled: isFeatureEnabled(flags, "partner_delivery_enabled"),
      partnerActive,
    },
    mealType,
    mealLabel: mealLabel(mealType),
    mealEnabled: schedule.enabled,
    lock,
    orders: orderRows.map((o) => ({
      ...o,
      partnerTrackingUrl:
        o.logisticsMode === "PARTNER"
          ? partnerTrackingUrl(o.partnerShipmentId, o.partnerTrackingUrl)
          : null,
    })),
    lunchCutoff: formatCutoffLabel(schedule.cutoff),
    cutoff: formatCutoffLabel(schedule.cutoff),
    deliveryWindow: formatDeliveryWindowLabel(schedule.deliveryWindow),
    deliveryWindowParts: schedule.deliveryWindow,
    earnings: {
      serviceDate,
      note: earningsNote(currentCommissionBps),
      commissionBps: currentCommissionBps,
      meal: {
        mealType,
        plates: mealPlates,
        foodPaise: mealFoodPaise,
      },
      day: {
        plates: dayPlates,
        foodPaise: dayFoodPaise,
        deliveredPlates: deliveredOrders.reduce((n, o) => n + o.qty, 0),
        deliveredFoodPaise,
        deliveredDeliveryPaise,
        heldPlates,
        commissionPaise: dayCommissionPaise,
        pendingClawbackPaise,
        clawbackPaise: settlement?.clawbackPaise ?? 0,
      },
      payout: {
        ...payout,
        netPaise: settlement?.netPaise ?? null,
        feesPaise: settlement?.feesPaise ?? 0,
        orderCount: settlement?.orderCount ?? null,
        manualPaidAt: settlement?.manualPaidAt ?? null,
        manualUtr: settlement?.manualUtr ?? null,
        settlementStatus: settlement?.status ?? null,
        clawbackPaise: settlement?.clawbackPaise ?? 0,
      },
    },
    whatsapp: {
      cookMobile: cook.mobileNumber,
      note:
        "Paid orders and cut-off digests are sent to this WhatsApp number (mock logs locally).",
    },
  };
}

/** Paid / in-kitchen statuses — same set as today's manifest (no unpaid holds). */
const UPCOMING_PAID_STATUSES = [
  "PAID",
  "CANCEL_REQUESTED",
  "COOKING",
  "PACKED",
  "ASSIGNING_RIDER",
  "DISPATCHED",
  "DELAYED",
  "DELIVERED",
  "LOGISTICS_EXCEPTION",
] as const;

export type CookUpcomingLine = {
  itemName: string;
  itemNameTa: string | null;
  qty: number;
  orderCount: number;
};

export type CookUpcomingDay = {
  serviceDate: string;
  dayLabel: string;
  mealType: MealPeriod;
  totalPlates: number;
  lines: CookUpcomingLine[];
};

/** Pure aggregator for upcoming paid plates (testable). */
export function aggregateCookUpcomingDays(
  rows: Array<{
    serviceDate: string;
    mealType: string;
    itemName: string;
    itemNameTa?: string | null;
    qty: number;
  }>,
): CookUpcomingDay[] {
  type Acc = {
    serviceDate: string;
    mealType: MealPeriod;
    byItem: Map<string, CookUpcomingLine>;
  };
  const byKey = new Map<string, Acc>();
  for (const row of rows) {
    const mealType = (row.mealType || "LUNCH") as MealPeriod;
    const key = `${row.serviceDate}|${mealType}`;
    let acc = byKey.get(key);
    if (!acc) {
      acc = { serviceDate: row.serviceDate, mealType, byItem: new Map() };
      byKey.set(key, acc);
    }
    const itemKey = row.itemName;
    const prev = acc.byItem.get(itemKey);
    if (prev) {
      prev.qty += row.qty;
      prev.orderCount += 1;
      if (!prev.itemNameTa && row.itemNameTa) prev.itemNameTa = row.itemNameTa;
    } else {
      acc.byItem.set(itemKey, {
        itemName: row.itemName,
        itemNameTa: row.itemNameTa ?? null,
        qty: row.qty,
        orderCount: 1,
      });
    }
  }

  const days: CookUpcomingDay[] = [...byKey.values()]
    .map((acc) => {
      const lines = [...acc.byItem.values()].sort((a, b) => b.qty - a.qty || a.itemName.localeCompare(b.itemName));
      return {
        serviceDate: acc.serviceDate,
        dayLabel: WEEKDAY_SHORT[dayOfWeekForServiceDate(acc.serviceDate)] ?? "",
        mealType: acc.mealType,
        totalPlates: lines.reduce((n, l) => n + l.qty, 0),
        lines,
      };
    })
    .sort(
      (a, b) =>
        a.serviceDate.localeCompare(b.serviceDate) ||
        a.mealType.localeCompare(b.mealType),
    );
  return days;
}

/**
 * Paid plates for future service dates — shopping / prep forecast.
 * Excludes today (Run tab) and unpaid holds.
 */
export async function listCookUpcomingOrders(
  db: Db,
  cookSlug: string,
  opts: { days?: number } = {},
) {
  const cook = await requireCookBySlug(db, cookSlug);
  const daysAhead = Math.min(Math.max(opts.days ?? 7, 1), 14);
  const today = serviceDateISO();
  const from = addDaysISO(today, 1);
  const to = addDaysISO(today, daysAhead);

  const rows = await db
    .select({
      serviceDate: orders.serviceDate,
      mealType: orders.mealType,
      itemName: orders.itemName,
      itemNameTa: orders.itemNameTa,
      qty: orders.qty,
    })
    .from(orders)
    .where(
      and(
        eq(orders.cookId, cook.id),
        gte(orders.serviceDate, from),
        lte(orders.serviceDate, to),
        inArray(orders.status, [...UPCOMING_PAID_STATUSES]),
      ),
    );

  return {
    from,
    to,
    days: aggregateCookUpcomingDays(rows),
  };
}

/** Recent cook-facing WhatsApp events (from outbox) for the desk feed. */
export async function getCookWhatsAppFeed(db: Db, cookSlug: string, limit = 20) {
  const cook = await requireCookBySlug(db, cookSlug);
  const rows = await db.query.outbox.findMany({
    orderBy: (t, { desc }) => [desc(t.id)],
    limit: 80,
  });
  const feed = rows
    .filter((r) => {
      const p = r.payload as Record<string, unknown>;
      return p.cookId === cook.id || p.cookMobile === cook.mobileNumber;
    })
    .slice(0, limit)
    .map((r) => {
      const p = r.payload as Record<string, unknown>;
      let preview = r.eventName;
      if (r.eventName === "OrderPaid") {
        preview = formatOrderPaidFeedPreview(p);
      } else if (r.eventName === "CutoffReached") {
        preview = `Manifest locked · ${p.headcount ?? "?"} plates${p.routeMapsUrl ? " · route ready" : ""}`;
      } else if (r.eventName === "SettlementBatchCompleted") {
        preview = `EOD settlement · net mentioned in WA to cook`;
      } else if (r.eventName === "LateOrderRequested") {
        preview = `Late request ${p.publicId ?? ""} · ${p.qty ?? 1}× ${p.itemName ?? ""} — accept on desk`;
      } else if (r.eventName === "LateOrderApproved") {
        preview = `Late accepted ${p.publicId ?? ""} · pay link sent`;
      } else if (r.eventName === "LateOrderDeclined") {
        preview = `Late declined ${p.publicId ?? ""}`;
      }
      return {
        id: r.id,
        eventName: r.eventName,
        preview: preview.trim(),
        to: cook.mobileNumber,
        processedAt: r.processedAt,
        createdAt: r.createdAt,
        payload: p,
      };
    });
  return { cookMobile: cook.mobileNumber, messages: feed };
}

/** Partner path: cook confirms rider found (mock or ops). */
export async function markPartnerRiderAssigned(db: Db, publicId: string, cookId: string) {
  const { confirmPartnerRiderAssigned } = await import("./partnerLogistics.js");
  const updated = await confirmPartnerRiderAssigned(db, publicId, { cookId });
  return updated;
}

/** Advance one order along the kitchen path (cook desk / WhatsApp). */
export async function advanceOrderKitchenStatus(
  db: Db,
  publicId: string,
  to: "COOKING" | "PACKED" | "DISPATCHED" | "DELIVERED",
  opts: {
    cookId?: string;
    channel?: "WHATSAPP_BOT" | "WEB_STOREFRONT" | "SYSTEM_CRON" | "ADMIN";
  } = {},
) {
  const order = await db.query.orders.findFirst({
    where: (t, { eq: e }) => e(t.publicId, publicId),
  });
  if (!order) throw new Error("Order not found");
  if (opts.cookId && order.cookId !== opts.cookId) {
    throw DomainError.forbidden("That order is not for your kitchen");
  }
  const activityChannel = opts.channel ?? "WEB_STOREFRONT";

  if (to === "DELIVERED" && order.logisticsMode === "PARTNER") {
    throw DomainError.conflict("Only a confirmed partner delivery can mark this order delivered");
  }

  if (
    to === "DISPATCHED" &&
    order.fulfillmentMode !== "PICKUP" &&
    order.fulfillmentMode !== "CUSTOMER_ARRANGE"
  ) {
    const cook = await db.query.cookProfiles.findFirst({
      where: (t, { eq: e }) => e(t.id, order.cookId),
    });
    if (!cook) throw new Error("Cook not found");
    const { cookUsesPartnerDelivery, dispatchViaPartner } = await import("./partnerLogistics.js");
    const usePartner = await cookUsesPartnerDelivery(db, cook.id);
    if (cook.deliveryType === "PARTNER" && !usePartner) {
      throw DomainError.conflict("Partner delivery is disabled; do not dispatch this order as self-delivery");
    }
    if (usePartner) {
      const res = await dispatchViaPartner(db, order, cook);
      return res.order;
    }
  }

  const updated = await transitionOrder(
    db,
    order.id,
    to,
    {
      ...(to === "DISPATCHED" ? { logisticsMode: "SELF" as const } : {}),
    },
    { channel: activityChannel },
  );
  await notifyOrderStatus(db, order, to);
  return updated;
}

/**
 * Partner delivery failed (LOGISTICS_EXCEPTION): the cook takes the plate out themselves.
 * Partner booking is cancelled; logistics becomes SELF. The customer already paid the partner
 * delivery fee to the platform — clear deliveryPaise so EOD does not pay that fee to the cook.
 */
export async function cookDeliversAfterPartnerFailure(
  db: Db,
  publicId: string,
  opts: { cookId?: string; channel: "WEB_STOREFRONT" | "WHATSAPP_BOT" | "ADMIN"; reason?: string },
) {
  const order = await db.query.orders.findFirst({ where: (t, { eq: e }) => e(t.publicId, publicId) });
  if (!order) throw DomainError.notFound("Order not found");
  if (opts.cookId && order.cookId !== opts.cookId) {
    throw DomainError.forbidden("That order is not for your kitchen");
  }
  if (order.status !== "LOGISTICS_EXCEPTION") {
    throw DomainError.conflict("Only orders whose partner delivery failed can switch to cook delivery");
  }
  if (order.partnerShipmentId) {
    const { cancelPartnerShipment } = await import("./partnerLogistics.js");
    await cancelPartnerShipment(db, order, "cook_delivers_after_partner_failure");
  }
  const updated = await transitionOrder(
    db,
    order.id,
    "DISPATCHED",
    { logisticsMode: "SELF", deliveryPaise: 0 },
    { channel: opts.channel },
  );
  await notifyOrderStatus(db, order, "DISPATCHED");
  if (opts.channel === "ADMIN") {
    const { logAdmin } = await import("./admin.js");
    await logAdmin(db, "ORDER_COOK_DELIVERS", "order", publicId, opts.reason ?? "partner delivery failed", {
      partnerShipmentId: order.partnerShipmentId,
    });
  }
  return updated;
}

type OpsChannel = "WHATSAPP_BOT" | "WEB_STOREFRONT" | "SYSTEM_CRON" | "ADMIN";

export async function markPacked(
  db: Db,
  cookSlug: string,
  serviceDate = serviceDateISO(),
  mealType: MealPeriod = "LUNCH",
  opts: { channel?: OpsChannel } = {},
) {
  const activityChannel = opts.channel ?? "WEB_STOREFRONT";
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, cookSlug),
  });
  if (!cook) throw new Error("Cook not found");
  const cooking = await db.query.orders.findMany({
    where: (t, { eq: e, and: a }) =>
      a(
        e(t.cookId, cook.id),
        e(t.serviceDate, serviceDate),
        e(t.mealType, mealType),
        e(t.status, "COOKING"),
      ),
  });
  for (const o of cooking) {
    await transitionOrder(db, o.id, "PACKED", undefined, { channel: activityChannel });
    await notifyOrderStatus(db, o, "PACKED");
  }
  return { packed: cooking.length, publicIds: cooking.map((o) => o.publicId) };
}

export async function markDispatched(
  db: Db,
  cookSlug: string,
  serviceDate = serviceDateISO(),
  mealType: MealPeriod = "LUNCH",
  opts: { channel?: OpsChannel } = {},
) {
  const activityChannel = opts.channel ?? "WEB_STOREFRONT";
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, cookSlug),
  });
  if (!cook) throw new Error("Cook not found");
  const packed = await db.query.orders.findMany({
    where: (t, { eq: e, and: a }) =>
      a(
        e(t.cookId, cook.id),
        e(t.serviceDate, serviceDate),
        e(t.mealType, mealType),
        e(t.status, "PACKED"),
      ),
  });
  // Pickup orders skip dispatch — cook marks picked up (→ DELIVERED) instead.
  const toDispatch = packed.filter(
    (o) => o.fulfillmentMode !== "PICKUP" && o.fulfillmentMode !== "CUSTOMER_ARRANGE",
  );
  const { cookUsesPartnerDelivery, dispatchViaPartner } = await import("./partnerLogistics.js");
  const usePartner = await cookUsesPartnerDelivery(db, cook.id);
  if (cook.deliveryType === "PARTNER" && !usePartner) {
    throw DomainError.conflict("Partner delivery is disabled; do not dispatch these orders as self-delivery");
  }

  const publicIds: string[] = [];
  let partnerAssigned = 0;
  for (const o of toDispatch) {
    if (usePartner) {
      const res = await dispatchViaPartner(db, o, cook);
      publicIds.push(res.order.publicId);
      partnerAssigned += 1;
    } else {
      await transitionOrder(
        db,
        o.id,
        "DISPATCHED",
        { logisticsMode: "SELF" },
        { channel: activityChannel },
      );
      await notifyOrderStatus(db, o, "DISPATCHED");
      publicIds.push(o.publicId);
    }
  }
  return {
    dispatched: publicIds.length,
    partnerAssigned,
    skippedPickup: packed.length - toDispatch.length,
    publicIds,
  };
}

export async function markStartCooking(
  db: Db,
  cookSlug: string,
  serviceDate = serviceDateISO(),
  mealType: MealPeriod = "LUNCH",
  opts: { channel?: OpsChannel } = {},
) {
  const activityChannel = opts.channel ?? "WEB_STOREFRONT";
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, cookSlug),
  });
  if (!cook) throw new Error("Cook not found");
  const paid = await db.query.orders.findMany({
    where: (t, { eq: e, and: a }) =>
      a(
        e(t.cookId, cook.id),
        e(t.serviceDate, serviceDate),
        e(t.mealType, mealType),
        e(t.status, "PAID"),
      ),
  });
  for (const o of paid) {
    await transitionOrder(db, o.id, "COOKING", undefined, { channel: activityChannel });
    await notifyOrderStatus(db, o, "COOKING");
  }
  return { cooking: paid.length, publicIds: paid.map((o) => o.publicId) };
}

export async function markDelivered(
  db: Db,
  orderPublicId: string,
  opts: {
    cookId?: string;
    channel?: "WHATSAPP_BOT" | "WEB_STOREFRONT" | "SYSTEM_CRON" | "ADMIN";
  } = {},
) {
  return advanceOrderKitchenStatus(db, orderPublicId, "DELIVERED", opts);
}

export async function findCookByMobile(db: Db, mobile: string) {
  const normalized = mobile.startsWith("+") ? mobile : `+${mobile.replace(/^\+/, "")}`;
  return db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.mobileNumber, normalized),
  });
}

/** Today’s kitchen queue summary for WhatsApp cook status. */
export async function getCookDayStatus(db: Db, cookSlug: string, serviceDate = serviceDateISO()) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, cookSlug),
  });
  if (!cook) throw new Error("Cook not found");
  const rows = await db.query.orders.findMany({
    where: (t, { eq: e, and: a, inArray: ia }) =>
      a(
        e(t.cookId, cook.id),
        e(t.serviceDate, serviceDate),
        ia(t.status, [
          "PAID",
          "CANCEL_REQUESTED",
          "COOKING",
          "PACKED",
          "ASSIGNING_RIDER",
          "DISPATCHED",
          "DELIVERED",
          "DELAYED",
          "LOGISTICS_EXCEPTION",
        ]),
      ),
    orderBy: (t, { asc }) => [asc(t.createdAt)],
  });
  return { cook, serviceDate, orders: rows };
}

export async function pauseCook(db: Db, cookId: string, reason: string) {
  const [updated] = await db
    .update(cookProfiles)
    .set({ isActive: false })
    .where(eq(cookProfiles.id, cookId))
    .returning();
  await db.insert(platformEventLedger).values({
    cookId,
    channel: "ADMIN",
    eventName: "COOK_PAUSED",
    rawPayload: { reason },
  });
  return updated;
}

async function requireCookBySlug(db: Db, cookSlug: string) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, cookSlug),
  });
  if (!cook) throw new Error("Cook not found");
  return cook;
}

function weekdayFromISO(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).getDay();
}

/** Dated items + weekly templates for cook desk. */
export async function listCookDailyMenu(
  db: Db,
  cookSlug: string,
  opts: { serviceDate?: string; view?: "day" | "week"; mealType?: MealPeriod } = {},
) {
  const cook = await requireCookBySlug(db, cookSlug);
  const serviceDate = opts.serviceDate ?? serviceDateISO();
  const view = opts.view ?? "day";
  const mealType = opts.mealType ?? "LUNCH";

  const all = (
    await db.query.dailyMenus.findMany({
      where: (t, { eq: e }) => e(t.cookId, cook.id),
    })
  ).filter((m) => (m.mealType ?? "LUNCH") === mealType);

  if (view === "week") {
    const weekly = all
      .filter((m) => m.serviceDate == null && m.dayOfWeek != null)
      .sort((a, b) => (a.dayOfWeek ?? 0) - (b.dayOfWeek ?? 0) || a.id - b.id);
    return {
      cook: { id: cook.id, kitchenName: cook.kitchenName, slugHandle: cook.slugHandle },
      serviceDate,
      mealType,
      mealLabel: mealLabel(mealType),
      view: "week" as const,
      menus: weekly,
      byDay: Object.fromEntries(
        [0, 1, 2, 3, 4, 5, 6].map((d) => [
          String(d),
          weekly.filter((m) => m.dayOfWeek === d),
        ]),
      ),
    };
  }

  const dow = weekdayFromISO(serviceDate);
  const dated = all.filter((m) => m.serviceDate === serviceDate);
  const weeklyForDay = all.filter(
    (m) => m.serviceDate == null && m.dayOfWeek === dow && m.isAvailable,
  );
  return {
    cook: { id: cook.id, kitchenName: cook.kitchenName, slugHandle: cook.slugHandle },
    serviceDate,
    mealType,
    mealLabel: mealLabel(mealType),
    dayOfWeek: dow,
    view: "day" as const,
    menus: dated,
    weeklyForDay,
  };
}

function normalizePortionNote(raw: string | null | undefined): string | null {
  return raw?.trim().slice(0, 120) || null;
}

/** Publish a plate for a specific date and/or weekly weekday template. */
export async function addCookMenuItem(
  db: Db,
  cookSlug: string,
  input: {
    itemName: string;
    itemNameTa?: string | null;
    /** Rupees; converted to paise. Prefer pricePaise if both sent. */
    priceRupees?: number;
    pricePaise?: number;
    isVeg?: boolean;
    portionNote?: string | null;
    allergens?: string[];
    totalStockAvailable?: number;
    /** Specific calendar day (YYYY-MM-DD). Omit when posting weekly-only. */
    serviceDate?: string | null;
    /** 0=Sun … 6=Sat. When set without serviceDate → weekly recurring plate. */
    dayOfWeek?: number | null;
    imageUrl?: string | null;
    mealType?: "BREAKFAST" | "LUNCH" | "DINNER";
    /** Also upsert into cook saved-plates library for quick re-post. */
    saveToLibrary?: boolean;
  },
) {
  const cook = await requireCookBySlug(db, cookSlug);
  const itemName = input.itemName.trim();
  if (!itemName) throw DomainError.badRequest("itemName is required");
  // Common dishes get a Tamil name even when posted in English (e.g. from WhatsApp).
  const { getFeatureFlags } = await import("./featureFlags.js");
  const tamilSuggestOn = (await getFeatureFlags(db)).tamil_dish_suggest_enabled === true;
  const itemNameTa = input.itemNameTa?.trim() || (tamilSuggestOn ? suggestTamilDishName(itemName) : null);
  const portionNote = normalizePortionNote(input.portionNote);

  const pricePaise =
    input.pricePaise ??
    (input.priceRupees != null ? Math.round(Number(input.priceRupees) * 100) : undefined);
  if (pricePaise == null || !Number.isFinite(pricePaise) || pricePaise <= 0) {
    throw DomainError.badRequest("priceRupees or pricePaise is required");
  }

  const weeklyOnly = input.dayOfWeek != null && (input.serviceDate === null || input.serviceDate === "");
  if (weeklyOnly && (input.dayOfWeek! < 0 || input.dayOfWeek! > 6)) {
    throw DomainError.badRequest("dayOfWeek must be 0–6 (Sun–Sat)");
  }

  const serviceDate = weeklyOnly
    ? null
    : input.serviceDate === undefined
      ? serviceDateISO()
      : input.serviceDate;
  const dayOfWeek =
    input.dayOfWeek != null
      ? input.dayOfWeek
      : serviceDate
        ? weekdayFromISO(serviceDate)
        : null;

  const mealType = input.mealType ?? "LUNCH";
  await assertNoDuplicateMenuPlate(db, {
    cookId: cook.id,
    mealType,
    itemName,
    weeklyOnly,
    serviceDate,
    dayOfWeek,
  });

  const [row] = await db
    .insert(dailyMenus)
    .values({
      cookId: cook.id,
      itemName,
      itemNameTa,
      pricePaise,
      isVeg: input.isVeg ?? true,
      portionNote,
      allergens: input.allergens ?? [],
      serviceDate,
      dayOfWeek,
      mealType,
      totalStockAvailable: input.totalStockAvailable ?? -1,
      isAvailable: true,
      itemType: "HOT_MEAL",
      imageUrl: input.imageUrl ?? null,
    })
    .returning();

  if (input.saveToLibrary) {
    await upsertCookSavedPlate(db, cook.id, {
      itemName,
      itemNameTa,
      pricePaise,
      isVeg: input.isVeg ?? true,
      portionNote,
      imageUrl: input.imageUrl ?? null,
      mealType,
    });
  }

  await db.insert(platformEventLedger).values({
    cookId: cook.id,
    channel: "ADMIN",
    eventName: "COOK_MENU_ITEM_ADDED",
    rawPayload: {
      menuItemId: row.id,
      serviceDate,
      dayOfWeek,
      itemName,
      weekly: weeklyOnly,
      savedToLibrary: Boolean(input.saveToLibrary),
    },
  });

  await enqueueOutbox(db, "KitchenMenuPosted", {
      cookId: cook.id,
      cookSlug: cook.slugHandle,
      kitchenName: cook.kitchenName,
      menuItemId: row.id,
      itemName,
      pricePaise,
      isVeg: row.isVeg,
      serviceDate,
      dayOfWeek,
      mealType: row.mealType,
      weekly: weeklyOnly,
    });

  return row;
}

export async function updateCookMenuItem(
  db: Db,
  cookSlug: string,
  menuItemId: number,
  patch: {
    itemName?: string;
    itemNameTa?: string | null;
    priceRupees?: number;
    pricePaise?: number;
    isVeg?: boolean;
    portionNote?: string | null;
    allergens?: string[];
    totalStockAvailable?: number;
    isAvailable?: boolean;
    imageUrl?: string | null;
    dayOfWeek?: number | null;
    serviceDate?: string | null;
  },
) {
  const cook = await requireCookBySlug(db, cookSlug);
  const existing = await db.query.dailyMenus.findFirst({
    where: (t, { eq: e, and: a }) => a(e(t.id, menuItemId), e(t.cookId, cook.id)),
  });
  if (!existing) throw new Error("Menu item not found");

  const pricePaise =
    patch.pricePaise ??
    (patch.priceRupees != null ? Math.round(Number(patch.priceRupees) * 100) : undefined);

  const nextName = patch.itemName != null ? patch.itemName.trim() : existing.itemName;
  const nextServiceDate =
    patch.serviceDate !== undefined ? patch.serviceDate : existing.serviceDate;
  const nextDayOfWeek =
    patch.dayOfWeek !== undefined ? patch.dayOfWeek : existing.dayOfWeek;
  const weeklyOnly = nextServiceDate == null && nextDayOfWeek != null;
  if (
    patch.itemName != null ||
    patch.serviceDate !== undefined ||
    patch.dayOfWeek !== undefined
  ) {
    await assertNoDuplicateMenuPlate(db, {
      cookId: cook.id,
      mealType: (existing.mealType ?? "LUNCH") as MealPeriod,
      itemName: nextName,
      weeklyOnly,
      serviceDate: nextServiceDate,
      dayOfWeek: nextDayOfWeek,
      excludeId: existing.id,
    });
  }

  const [row] = await db
    .update(dailyMenus)
    .set({
      ...(patch.itemName != null ? { itemName: nextName } : {}),
      ...(patch.itemNameTa !== undefined
        ? { itemNameTa: patch.itemNameTa?.trim() || null }
        : {}),
      ...(pricePaise != null ? { pricePaise } : {}),
      ...(patch.isVeg != null ? { isVeg: patch.isVeg } : {}),
      ...(patch.portionNote !== undefined
        ? { portionNote: normalizePortionNote(patch.portionNote) }
        : {}),
      ...(patch.allergens != null ? { allergens: patch.allergens } : {}),
      ...(patch.totalStockAvailable != null
        ? { totalStockAvailable: patch.totalStockAvailable }
        : {}),
      ...(patch.isAvailable != null ? { isAvailable: patch.isAvailable } : {}),
      ...(patch.imageUrl !== undefined ? { imageUrl: patch.imageUrl } : {}),
      ...(patch.dayOfWeek !== undefined ? { dayOfWeek: patch.dayOfWeek } : {}),
      ...(patch.serviceDate !== undefined ? { serviceDate: patch.serviceDate } : {}),
    })
    .where(and(eq(dailyMenus.id, menuItemId), eq(dailyMenus.cookId, cook.id)))
    .returning();

  return row;
}

/** Permanently remove a plate (dated or weekly template) from this kitchen. */
export async function deleteCookMenuItem(db: Db, cookSlug: string, menuItemId: number) {
  const cook = await requireCookBySlug(db, cookSlug);
  const existing = await db.query.dailyMenus.findFirst({
    where: (t, { eq: e, and: a }) => a(e(t.id, menuItemId), e(t.cookId, cook.id)),
  });
  if (!existing) throw new Error("Menu item not found");
  // Orders keep itemName snapshots; clear FK so delete is allowed.
  await db
    .update(orders)
    .set({ menuItemId: null })
    .where(eq(orders.menuItemId, menuItemId));
  await db
    .delete(dailyMenus)
    .where(and(eq(dailyMenus.id, menuItemId), eq(dailyMenus.cookId, cook.id)));
  return { ok: true as const, id: menuItemId };
}

async function upsertCookSavedPlate(
  db: Db,
  cookId: string,
  plate: {
    itemName: string;
    itemNameTa?: string | null;
    pricePaise: number;
    isVeg?: boolean;
    portionNote?: string | null;
    imageUrl?: string | null;
    mealType?: MealPeriod;
  },
) {
  const itemName = plate.itemName.trim();
  const portionNote = normalizePortionNote(plate.portionNote);
  const mealType = plate.mealType ?? "LUNCH";
  const existing = await db.query.cookSavedPlates.findFirst({
    where: (t, { eq: e, and: a }) =>
      a(e(t.cookId, cookId), e(t.mealType, mealType), e(t.itemName, itemName)),
  });
  if (existing) {
    const [row] = await db
      .update(cookSavedPlates)
      .set({
        itemNameTa: plate.itemNameTa?.trim() || null,
        pricePaise: plate.pricePaise,
        isVeg: plate.isVeg ?? true,
        portionNote,
        imageUrl: plate.imageUrl ?? null,
        updatedAt: new Date(),
      })
      .where(eq(cookSavedPlates.id, existing.id))
      .returning();
    return row;
  }
  const [row] = await db
    .insert(cookSavedPlates)
    .values({
      cookId,
      itemName,
      itemNameTa: plate.itemNameTa?.trim() || null,
      pricePaise: plate.pricePaise,
      isVeg: plate.isVeg ?? true,
      portionNote,
      imageUrl: plate.imageUrl ?? null,
      mealType,
    })
    .returning();
  return row;
}

async function assertMenuTemplatesOn(db: Db) {
  const { assertFeatureEnabled } = await import("./featureFlags.js");
  await assertFeatureEnabled(
    db,
    "menu_templates_enabled",
    "Menu templates and saved plates are temporarily paused",
  );
}

export async function listCookSavedPlates(
  db: Db,
  cookSlug: string,
  mealType: MealPeriod = "LUNCH",
) {
  await assertMenuTemplatesOn(db);
  const cook = await requireCookBySlug(db, cookSlug);
  const rows = await db.query.cookSavedPlates.findMany({
    where: (t, { eq: e, and: a }) => a(e(t.cookId, cook.id), e(t.mealType, mealType)),
    orderBy: (t, { asc }) => [asc(t.itemName)],
  });
  return {
    cookSlug,
    mealType,
    plates: rows.map((r) => ({
      id: r.id,
      itemName: r.itemName,
      itemNameTa: r.itemNameTa,
      pricePaise: r.pricePaise,
      isVeg: r.isVeg,
      portionNote: r.portionNote,
      imageUrl: r.imageUrl,
      mealType: r.mealType,
      updatedAt: r.updatedAt,
    })),
  };
}

export async function saveCookSavedPlate(
  db: Db,
  cookSlug: string,
  input: {
    itemName?: string;
    itemNameTa?: string | null;
    priceRupees?: number;
    pricePaise?: number;
    isVeg?: boolean;
    portionNote?: string | null;
    imageUrl?: string | null;
    mealType?: MealPeriod;
    /** Copy fields from an existing live menu row. */
    fromMenuId?: number;
  },
) {
  await assertMenuTemplatesOn(db);
  const cook = await requireCookBySlug(db, cookSlug);
  let itemName = input.itemName?.trim() ?? "";
  let itemNameTa = input.itemNameTa?.trim() || null;
  let pricePaise =
    input.pricePaise ??
    (input.priceRupees != null ? Math.round(Number(input.priceRupees) * 100) : undefined);
  let isVeg = input.isVeg ?? true;
  let portionNote = input.portionNote ?? null;
  let imageUrl = input.imageUrl ?? null;
  let mealType: MealPeriod = input.mealType ?? "LUNCH";

  if (input.fromMenuId != null) {
    const menu = await db.query.dailyMenus.findFirst({
      where: (t, { eq: e, and: a }) => a(e(t.id, input.fromMenuId!), e(t.cookId, cook.id)),
    });
    if (!menu) throw new Error("Menu item not found");
    itemName = menu.itemName;
    itemNameTa = menu.itemNameTa;
    pricePaise = menu.pricePaise;
    isVeg = menu.isVeg;
    portionNote = menu.portionNote;
    imageUrl = menu.imageUrl;
    mealType = (menu.mealType as MealPeriod) || "LUNCH";
  }

  if (!itemName) throw DomainError.badRequest("itemName is required");
  if (pricePaise == null || !Number.isFinite(pricePaise) || pricePaise <= 0) {
    throw DomainError.badRequest("priceRupees or pricePaise is required");
  }

  return upsertCookSavedPlate(db, cook.id, {
    itemName,
    itemNameTa,
    pricePaise,
    isVeg,
    portionNote,
    imageUrl,
    mealType,
  });
}

export async function deleteCookSavedPlate(db: Db, cookSlug: string, savedId: number) {
  await assertMenuTemplatesOn(db);
  const cook = await requireCookBySlug(db, cookSlug);
  const existing = await db.query.cookSavedPlates.findFirst({
    where: (t, { eq: e, and: a }) => a(e(t.id, savedId), e(t.cookId, cook.id)),
  });
  if (!existing) throw new Error("Saved plate not found");
  await db
    .delete(cookSavedPlates)
    .where(and(eq(cookSavedPlates.id, savedId), eq(cookSavedPlates.cookId, cook.id)));
  return { ok: true as const, id: savedId };
}

/** One-tap: copy a saved plate onto a date or as a weekly template. */
export async function postCookSavedPlate(
  db: Db,
  cookSlug: string,
  savedId: number,
  opts: {
    serviceDate?: string | null;
    weekly?: boolean;
    dayOfWeek?: number | null;
  } = {},
) {
  await assertMenuTemplatesOn(db);
  const cook = await requireCookBySlug(db, cookSlug);
  const saved = await db.query.cookSavedPlates.findFirst({
    where: (t, { eq: e, and: a }) => a(e(t.id, savedId), e(t.cookId, cook.id)),
  });
  if (!saved) throw new Error("Saved plate not found");

  const weekly = Boolean(opts.weekly);
  const anchorDate = opts.serviceDate || serviceDateISO();
  const serviceDate = weekly ? null : anchorDate;
  const dayOfWeek = weekly
    ? (opts.dayOfWeek ?? weekdayFromISO(anchorDate))
    : undefined;

  if (weekly && (dayOfWeek == null || dayOfWeek < 0 || dayOfWeek > 6)) {
    throw DomainError.badRequest("dayOfWeek required for weekly post");
  }

  return addCookMenuItem(db, cookSlug, {
    itemName: saved.itemName,
    itemNameTa: saved.itemNameTa,
    pricePaise: saved.pricePaise,
    isVeg: saved.isVeg,
    portionNote: saved.portionNote,
    imageUrl: saved.imageUrl,
    mealType: saved.mealType as MealPeriod,
    serviceDate,
    dayOfWeek: weekly ? dayOfWeek : undefined,
    saveToLibrary: false,
  });
}

function normalizeTemplateItems(raw: unknown): CookMenuTemplateItem[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw DomainError.badRequest("Add at least one plate to the template");
  }
  if (raw.length > MENU_TEMPLATE_MAX_ITEMS) {
    throw DomainError.badRequest(`Templates are limited to ${MENU_TEMPLATE_MAX_ITEMS} plates`);
  }
  const seen = new Set<string>();
  return raw.map((item, i) => {
    const row = item as Partial<CookMenuTemplateItem>;
    const itemName = String(row.itemName ?? "").trim();
    if (!itemName) throw DomainError.badRequest(`Plate ${i + 1} needs a name`);
    const key = normalizePlateNameKey(itemName);
    if (seen.has(key)) {
      throw DomainError.conflict("This plan lists the same plate twice — remove the duplicate");
    }
    seen.add(key);
    const pricePaise = Number(row.pricePaise);
    if (!Number.isFinite(pricePaise) || pricePaise < 1) {
      throw DomainError.badRequest(`Plate ${i + 1} needs a price`);
    }
    return {
      itemName: itemName.slice(0, 100),
      itemNameTa: row.itemNameTa?.trim()?.slice(0, 100) || null,
      pricePaise: Math.round(pricePaise),
      isVeg: row.isVeg !== false,
      imageUrl: row.imageUrl?.trim() || null,
    };
  });
}

export async function listCookMenuTemplates(
  db: Db,
  cookSlug: string,
  mealType: MealPeriod = "LUNCH",
) {
  await assertMenuTemplatesOn(db);
  const cook = await requireCookBySlug(db, cookSlug);
  const rows = await db.query.cookMenuTemplates.findMany({
    where: (t, { eq: e, and: a }) => a(e(t.cookId, cook.id), e(t.mealType, mealType)),
    orderBy: (t, { asc }) => [asc(t.name)],
  });
  return {
    templates: rows.map((r) => ({
      id: r.id,
      name: r.name,
      mealType: r.mealType,
      items: (r.items ?? []) as CookMenuTemplateItem[],
      itemCount: Array.isArray(r.items) ? r.items.length : 0,
      updatedAt: r.updatedAt,
    })),
  };
}

export async function saveCookMenuTemplate(
  db: Db,
  cookSlug: string,
  input: {
    name: string;
    mealType?: MealPeriod;
    /** `isVeg` may be omitted — normalizeTemplateItems defaults it to veg. */
    items?: Array<Omit<CookMenuTemplateItem, "isVeg"> & { isVeg?: boolean }>;
    /** Snapshot current day menu into the template. */
    fromServiceDate?: string | null;
  },
) {
  await assertMenuTemplatesOn(db);
  const cook = await requireCookBySlug(db, cookSlug);
  const mealType = input.mealType ?? "LUNCH";
  const name = input.name.trim().slice(0, 80);
  if (name.length < 2) throw DomainError.badRequest("Template name must be at least 2 characters");

  let items: CookMenuTemplateItem[];
  if (input.fromServiceDate) {
    const serviceDate = input.fromServiceDate;
    const menus = await db.query.dailyMenus.findMany({
      where: (t, { eq: e, and: a }) =>
        a(e(t.cookId, cook.id), e(t.mealType, mealType), e(t.serviceDate, serviceDate)),
    });
    items = normalizeTemplateItems(
      menus.map((m) => ({
        itemName: m.itemName,
        itemNameTa: m.itemNameTa,
        pricePaise: m.pricePaise,
        isVeg: m.isVeg,
        imageUrl: m.imageUrl,
      })),
    );
  } else {
    items = normalizeTemplateItems(input.items);
  }

  const existing = await db.query.cookMenuTemplates.findFirst({
    where: (t, { eq: e, and: a }) =>
      a(e(t.cookId, cook.id), e(t.mealType, mealType), e(t.name, name)),
  });
  if (existing) {
    const [updated] = await db
      .update(cookMenuTemplates)
      .set({ items, updatedAt: new Date() })
      .where(eq(cookMenuTemplates.id, existing.id))
      .returning();
    return updated;
  }
  const [created] = await db
    .insert(cookMenuTemplates)
    .values({ cookId: cook.id, name, mealType, items })
    .returning();
  return created;
}

export async function deleteCookMenuTemplate(db: Db, cookSlug: string, templateId: number) {
  await assertMenuTemplatesOn(db);
  const cook = await requireCookBySlug(db, cookSlug);
  const existing = await db.query.cookMenuTemplates.findFirst({
    where: (t, { eq: e, and: a }) => a(e(t.id, templateId), e(t.cookId, cook.id)),
  });
  if (!existing) throw new Error("Template not found");
  await db
    .delete(cookMenuTemplates)
    .where(and(eq(cookMenuTemplates.id, templateId), eq(cookMenuTemplates.cookId, cook.id)));
  return { ok: true as const, id: templateId };
}

/** One-tap: post every plate in a named template to a date or weekly day. */
export async function postCookMenuTemplate(
  db: Db,
  cookSlug: string,
  templateId: number,
  opts: {
    serviceDate?: string | null;
    weekly?: boolean;
    dayOfWeek?: number | null;
  } = {},
) {
  await assertMenuTemplatesOn(db);
  const cook = await requireCookBySlug(db, cookSlug);
  const template = await db.query.cookMenuTemplates.findFirst({
    where: (t, { eq: e, and: a }) => a(e(t.id, templateId), e(t.cookId, cook.id)),
  });
  if (!template) throw new Error("Template not found");
  const items = (template.items ?? []) as CookMenuTemplateItem[];
  if (!items.length) throw DomainError.badRequest("Template has no plates");

  const weekly = Boolean(opts.weekly);
  const anchorDate = opts.serviceDate || serviceDateISO();
  const serviceDate = weekly ? null : anchorDate;
  const dayOfWeek = weekly
    ? (opts.dayOfWeek ?? weekdayFromISO(anchorDate))
    : undefined;
  if (weekly && (dayOfWeek == null || dayOfWeek < 0 || dayOfWeek > 6)) {
    throw DomainError.badRequest("dayOfWeek required for weekly post");
  }

  const posted = [];
  let skipped = 0;
  for (const item of items) {
    try {
      posted.push(
        await addCookMenuItem(db, cookSlug, {
          itemName: item.itemName,
          itemNameTa: item.itemNameTa,
          pricePaise: item.pricePaise,
          isVeg: item.isVeg,
          imageUrl: item.imageUrl,
          mealType: template.mealType as MealPeriod,
          serviceDate,
          dayOfWeek: weekly ? dayOfWeek : undefined,
          saveToLibrary: false,
        }),
      );
    } catch (e) {
      // Post all: skip plates already on this day instead of failing mid-plan.
      if (isDomainError(e) && e.message === MENU_PLATE_DUPLICATE_MSG) {
        skipped += 1;
        continue;
      }
      throw e;
    }
  }
  if (!posted.length && skipped > 0) {
    throw DomainError.conflict(MENU_PLATE_DUPLICATE_MSG);
  }
  return { ok: true as const, count: posted.length, skipped, items: posted };
}

function maskUpi(upi: string | null) {
  if (!upi) return null;
  const [name = "", handle = ""] = upi.split("@");
  return `${name.slice(0, 2)}${"•".repeat(Math.max(1, name.length - 2))}@${handle}`;
}

/** Cook desk: current payout rails (shown to the signed-in cook only). */
export async function getCookPayoutDetails(db: Db, cookSlug: string) {
  const cook = await requireCookBySlug(db, cookSlug);
  return {
    payoutUpiId: cook.payoutUpiId ?? null,
    payoutAccountNote: cook.payoutAccountNote ?? null,
    linkedAccount: Boolean(cook.payoutBeneficiaryRef),
  };
}

/**
 * Cook updates their own UPI / bank note. Audited, and a WhatsApp alert goes to the
 * kitchen's registered mobile so an unexpected change is noticed before the next payout.
 */
export async function updateCookPayoutDetails(
  db: Db,
  cookSlug: string,
  input: { payoutUpiId?: string | null; payoutAccountNote?: string | null },
) {
  const cook = await requireCookBySlug(db, cookSlug);
  const { isLikelyUpiVpa, parseBankNote } = await import("@localmeals/domain");
  const upi =
    input.payoutUpiId === undefined ? cook.payoutUpiId : input.payoutUpiId?.trim().toLowerCase() || null;
  const note =
    input.payoutAccountNote === undefined ? cook.payoutAccountNote : input.payoutAccountNote?.trim() || null;
  if (upi && !isLikelyUpiVpa(upi)) throw DomainError.badRequest("UPI ID should look like name@bank");
  // New bank details must be structured; an unchanged older free-text note is kept as is.
  if (note && note !== cook.payoutAccountNote && !parseBankNote(note)) {
    throw DomainError.badRequest("Bank details need the account holder name, account number and IFSC");
  }
  if (!upi && !note && !cook.payoutBeneficiaryRef) {
    throw DomainError.badRequest("Keep a UPI ID or bank note so we can pay you");
  }
  if (upi === cook.payoutUpiId && note === cook.payoutAccountNote) {
    return getCookPayoutDetails(db, cookSlug);
  }
  await db
    .update(cookProfiles)
    .set({ payoutUpiId: upi, payoutAccountNote: note })
    .where(eq(cookProfiles.id, cook.id));
  const { logAdmin } = await import("./admin.js");
  await logAdmin(
    db,
    "COOK_PAYOUT_DETAILS_SELF",
    "cook",
    cook.id,
    "Changed by cook from the desk",
    {
      upiBefore: maskUpi(cook.payoutUpiId),
      upiAfter: maskUpi(upi),
      bankNoteChanged: note !== cook.payoutAccountNote,
    },
    `cook:${cook.slugHandle}`.slice(0, 40),
  );
  try {
    const { getWhatsAppProvider } = await import("@localmeals/adapters");
    await getWhatsAppProvider().send({
      to: cook.mobileNumber,
      body: `🔐 Payout details for ${cook.kitchenName} were changed${upi ? ` (UPI ${maskUpi(upi)})` : ""}.\nIf this wasn’t you, reply Help right away so we can hold payouts.`,
      buttons: ["Help"],
    });
  } catch (err) {
    console.warn("[payout-details] alert WhatsApp failed", err);
  }
  return getCookPayoutDetails(db, cookSlug);
}

/** Cook's own earnings statement: one row per business day, newest first, with totals. */
export async function getCookEarnings(db: Db, cookSlug: string, range: { from?: string; to?: string }) {
  const cook = await requireCookBySlug(db, cookSlug);
  const to = range.to ?? serviceDateISO();
  const from = range.from ?? addDaysISO(to, -30);
  if (from > to) throw DomainError.badRequest("Start date must be on or before the end date");
  if (addDaysISO(from, 366) < to) throw DomainError.badRequest("Pick up to one year at a time");
  const rows = await db.query.settlements.findMany({
    where: (t, { eq: e, and: a, gte: g, lte: l }) => a(e(t.cookId, cook.id), g(t.businessDate, from), l(t.businessDate, to)),
    orderBy: (t, { desc: d }) => [d(t.businessDate)],
    limit: 400,
  });
  const days = rows.map((r) => ({
    businessDate: r.businessDate,
    orderCount: r.orderCount,
    grossPaise: r.grossPaise,
    feesPaise: r.feesPaise,
    clawbackPaise: r.clawbackPaise,
    netPaise: r.netPaise,
    paidPaise: r.paidPaise,
    openPaise: Math.max(0, r.netPaise - r.paidPaise),
    status: r.status,
    reference: r.manualUtr ?? r.gatewayBatchId ?? null,
  }));
  const sum = (k: "orderCount" | "grossPaise" | "feesPaise" | "clawbackPaise" | "netPaise" | "paidPaise" | "openPaise") =>
    days.reduce((n, d) => n + d[k], 0);
  return {
    from,
    to,
    days,
    totals: {
      orderCount: sum("orderCount"),
      grossPaise: sum("grossPaise"),
      feesPaise: sum("feesPaise"),
      clawbackPaise: sum("clawbackPaise"),
      netPaise: sum("netPaise"),
      paidPaise: sum("paidPaise"),
      openPaise: sum("openPaise"),
    },
  };
}
