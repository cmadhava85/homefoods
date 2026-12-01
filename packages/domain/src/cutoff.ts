import { DomainError } from "./errors.js";

export type MealPeriod = "BREAKFAST" | "LUNCH" | "DINNER";

export const MEAL_PERIODS: MealPeriod[] = ["BREAKFAST", "LUNCH", "DINNER"];

/** All cook cut-offs / delivery windows are Asia/Kolkata wall clocks (no DST). */
export const APP_TIME_ZONE = "Asia/Kolkata";
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function isValidServiceDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [year, month, day] = iso.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}

function assertServiceDate(iso: string): void {
  if (!isValidServiceDate(iso)) throw DomainError.badRequest("Invalid service date");
}

export type AppZoneParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

/** Read calendar + clock parts in the app zone (independent of process TZ). */
export function appZoneParts(now: Date, timeZone = APP_TIME_ZONE): AppZoneParts {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const bag: Record<string, string> = {};
  for (const p of fmt.formatToParts(now)) {
    if (p.type !== "literal") bag[p.type] = p.value;
  }
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour: Number(bag.hour),
    minute: Number(bag.minute),
    second: Number(bag.second),
  };
}

/**
 * Absolute instant for a service-date wall clock in Asia/Kolkata.
 * India has no DST — fixed UTC+05:30.
 */
export function appZoneDateTime(
  serviceDate: string,
  hour: number,
  minute: number,
  second = 0,
): Date {
  assertServiceDate(serviceDate);
  const [y, m, d] = serviceDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, hour, minute, second));
  if (y < 100) dt.setUTCFullYear(y);
  return new Date(dt.getTime() - IST_OFFSET_MS);
}

export type CutoffConfig = {
  hour: number;
  minute: number;
};

export type DeliveryWindow = {
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
};

export type MealSchedule = {
  mealType: MealPeriod;
  enabled: boolean;
  cutoff: CutoffConfig;
  deliveryWindow: DeliveryWindow;
};

/** Default schedules when cook has not customized a meal. */
export function defaultMealSchedule(meal: MealPeriod): MealSchedule {
  if (meal === "BREAKFAST") {
    return {
      mealType: "BREAKFAST",
      enabled: false,
      cutoff: { hour: 6, minute: 30 },
      deliveryWindow: { startHour: 7, startMinute: 30, endHour: 8, endMinute: 30 },
    };
  }
  if (meal === "DINNER") {
    return {
      mealType: "DINNER",
      enabled: false,
      cutoff: { hour: 16, minute: 0 },
      deliveryWindow: { startHour: 19, startMinute: 0, endHour: 20, endMinute: 0 },
    };
  }
  return {
    mealType: "LUNCH",
    enabled: true,
    cutoff: {
      hour: Number(process.env.LUNCH_CUTOFF_HOUR ?? 8),
      minute: Number(process.env.LUNCH_CUTOFF_MINUTE ?? 0),
    },
    deliveryWindow: {
      startHour: Number(process.env.LUNCH_DELIVERY_START_HOUR ?? 12),
      startMinute: Number(process.env.LUNCH_DELIVERY_START_MINUTE ?? 0),
      endHour: Number(process.env.LUNCH_DELIVERY_END_HOUR ?? 13),
      endMinute: Number(process.env.LUNCH_DELIVERY_END_MINUTE ?? 0),
    },
  };
}

/** @deprecated Prefer defaultMealSchedule("LUNCH").cutoff */
export function defaultCutoffConfig(): CutoffConfig {
  return defaultMealSchedule("LUNCH").cutoff;
}

/** @deprecated Prefer defaultMealSchedule("LUNCH").deliveryWindow */
export function defaultDeliveryWindow(): DeliveryWindow {
  return defaultMealSchedule("LUNCH").deliveryWindow;
}

/** Legacy lunch columns on cook_profiles → lunch schedule fallback. */
export function lunchScheduleFromLegacyCook(cook: {
  lunchCutoffHour?: number | null;
  lunchCutoffMinute?: number | null;
  deliveryWindowStartHour?: number | null;
  deliveryWindowStartMinute?: number | null;
  deliveryWindowEndHour?: number | null;
  deliveryWindowEndMinute?: number | null;
}): MealSchedule {
  const base = defaultMealSchedule("LUNCH");
  return {
    mealType: "LUNCH",
    enabled: true,
    cutoff: {
      hour: cook.lunchCutoffHour ?? base.cutoff.hour,
      minute: cook.lunchCutoffMinute ?? base.cutoff.minute,
    },
    deliveryWindow: {
      startHour: cook.deliveryWindowStartHour ?? base.deliveryWindow.startHour,
      startMinute: cook.deliveryWindowStartMinute ?? base.deliveryWindow.startMinute,
      endHour: cook.deliveryWindowEndHour ?? base.deliveryWindow.endHour,
      endMinute: cook.deliveryWindowEndMinute ?? base.deliveryWindow.endMinute,
    },
  };
}

export type MealSettingsRow = {
  mealType: MealPeriod;
  enabled: boolean;
  cutoffHour: number;
  cutoffMinute: number;
  deliveryStartHour: number;
  deliveryStartMinute: number;
  deliveryEndHour: number;
  deliveryEndMinute: number;
};

export function mealScheduleFromRow(row: MealSettingsRow): MealSchedule {
  return {
    mealType: row.mealType,
    enabled: row.mealType === "LUNCH" ? true : row.enabled,
    cutoff: { hour: row.cutoffHour, minute: row.cutoffMinute },
    deliveryWindow: {
      startHour: row.deliveryStartHour,
      startMinute: row.deliveryStartMinute,
      endHour: row.deliveryEndHour,
      endMinute: row.deliveryEndMinute,
    },
  };
}

/** Resolve schedule for a meal from settings rows + optional legacy cook lunch fields. */
export function resolveMealSchedule(
  meal: MealPeriod,
  rows: MealSettingsRow[] | null | undefined,
  legacyCook?: Parameters<typeof lunchScheduleFromLegacyCook>[0],
): MealSchedule {
  const row = rows?.find((r) => r.mealType === meal);
  if (row) return mealScheduleFromRow(row);
  if (meal === "LUNCH" && legacyCook) return lunchScheduleFromLegacyCook(legacyCook);
  return defaultMealSchedule(meal);
}

/** @deprecated Prefer resolveMealSchedule("LUNCH", rows, cook).cutoff */
export function cutoffConfigForCook(cook: {
  lunchCutoffHour?: number | null;
  lunchCutoffMinute?: number | null;
}): CutoffConfig {
  return lunchScheduleFromLegacyCook(cook).cutoff;
}

/** @deprecated Prefer resolveMealSchedule(...).deliveryWindow */
export function deliveryWindowForCook(cook: {
  deliveryWindowStartHour?: number | null;
  deliveryWindowStartMinute?: number | null;
  deliveryWindowEndHour?: number | null;
  deliveryWindowEndMinute?: number | null;
}): DeliveryWindow {
  return lunchScheduleFromLegacyCook(cook).deliveryWindow;
}

export function formatCutoffLabel(config: CutoffConfig): string {
  const h = String(config.hour).padStart(2, "0");
  const m = String(config.minute).padStart(2, "0");
  return `${h}:${m}`;
}

export function assertValidCutoff(hour: number, minute: number): void {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error("cutoffHour must be 0–23");
  }
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error("cutoffMinute must be 0–59");
  }
}

/**
 * Absolute cut-off instant for a meal on serviceDate (Asia/Kolkata).
 *
 * Cut-off must be before delivery. An evening clock (e.g. 23:59) with a noon/morning
 * delivery window means **the night before** — not 23:59 on the service day (which
 * would keep "Ordering open" after the dabba left). If the cut-off clock on the
 * service day would fall at/after delivery start, apply it on the previous day.
 */
export function cutoffAt(
  meal: MealPeriod,
  serviceDate: string,
  config: CutoffConfig = defaultCutoffConfig(),
  deliveryWindow?: DeliveryWindow,
): Date {
  const window = deliveryWindow ?? defaultMealSchedule(meal).deliveryWindow;
  const cutoffMins = config.hour * 60 + config.minute;
  const deliveryMins = window.startHour * 60 + window.startMinute;
  const date =
    cutoffMins >= deliveryMins ? addDaysISO(serviceDate, -1) : serviceDate;
  return appZoneDateTime(date, config.hour, config.minute);
}

/**
 * True if normal orders for this meal/serviceDate are still open.
 * Home cooks deliver **once** per meal window — close at the earlier of
 * (configured cut-off) and (delivery window start). Never accept after the dabba left.
 */
export function isBeforeCutoff(
  meal: MealPeriod,
  now: Date,
  serviceDate: string,
  config: CutoffConfig = defaultCutoffConfig(),
  deliveryWindow?: DeliveryWindow,
): boolean {
  const window = deliveryWindow ?? defaultMealSchedule(meal).deliveryWindow;
  const cutoff = cutoffAt(meal, serviceDate, config, window);
  const deliveryStart = deliveryWindowStartAt(serviceDate, window);
  const closesAt = cutoff.getTime() <= deliveryStart.getTime() ? cutoff : deliveryStart;
  return now.getTime() < closesAt.getTime();
}

export function isAtOrPastCutoff(
  meal: MealPeriod,
  now: Date,
  serviceDate: string,
  config: CutoffConfig,
  deliveryWindow?: DeliveryWindow,
): boolean {
  return !isBeforeCutoff(meal, now, serviceDate, config, deliveryWindow);
}

export function serviceDateISO(d = new Date()): string {
  const p = appZoneParts(d);
  const m = String(p.month).padStart(2, "0");
  const day = String(p.day).padStart(2, "0");
  return `${p.year}-${m}-${day}`;
}

export function parseServiceDate(iso: string): Date {
  // Midnight Asia/Kolkata for that calendar day.
  return appZoneDateTime(iso, 0, 0);
}

export function addDaysISO(iso: string, days: number): string {
  const dt = parseServiceDate(iso);
  dt.setDate(dt.getDate() + days);
  return serviceDateISO(dt);
}

export function dayOfWeekForServiceDate(iso: string): number {
  assertServiceDate(iso);
  const [y, m, d] = iso.split("-").map(Number);
  // Civil calendar weekday — independent of process TZ (unlike Date#getDay).
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (y < 100) dt.setUTCFullYear(y);
  return dt.getUTCDay();
}

export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function hhmm(hour: number, minute: number) {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function formatDeliveryWindowLabel(window: DeliveryWindow): string {
  return `${hhmm(window.startHour, window.startMinute)}–${hhmm(window.endHour, window.endMinute)}`;
}

export function assertValidDeliveryWindow(window: DeliveryWindow): void {
  assertValidCutoff(window.startHour, window.startMinute);
  assertValidCutoff(window.endHour, window.endMinute);
  const start = window.startHour * 60 + window.startMinute;
  const end = window.endHour * 60 + window.endMinute;
  if (end <= start) {
    throw new Error("Delivery window end must be after start");
  }
}

/** Inclusive delivery-window bounds per meal (Asia/Kolkata). */
export type MealDeliveryBand = {
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
};

export const MEAL_DELIVERY_BANDS: Record<MealPeriod, MealDeliveryBand> = {
  BREAKFAST: { startHour: 5, startMinute: 0, endHour: 10, endMinute: 30 },
  LUNCH: { startHour: 11, startMinute: 0, endHour: 15, endMinute: 30 },
  DINNER: { startHour: 17, startMinute: 0, endHour: 22, endMinute: 30 },
};

/** Max delivery window length (minutes). */
export const MAX_DELIVERY_WINDOW_MINUTES = 3 * 60;

/** Cut-off must be this many minutes before delivery start (effective instant). */
export const MIN_CUTOFF_LEAD_MINUTES = 30;

export function mealDeliveryBand(meal: MealPeriod): MealDeliveryBand {
  return MEAL_DELIVERY_BANDS[meal];
}

function minutesOfDay(hour: number, minute: number): number {
  return hour * 60 + minute;
}

function formatBandLabel(band: MealDeliveryBand): string {
  return `${hhmm(band.startHour, band.startMinute)}–${hhmm(band.endHour, band.endMinute)}`;
}

/**
 * Delivery window must fit the meal’s typical daypart, end after start, and be ≤ 3 hours.
 */
export function assertMealDeliveryWindow(meal: MealPeriod, window: DeliveryWindow): void {
  assertValidDeliveryWindow(window);
  const band = mealDeliveryBand(meal);
  const bandStart = minutesOfDay(band.startHour, band.startMinute);
  const bandEnd = minutesOfDay(band.endHour, band.endMinute);
  const start = minutesOfDay(window.startHour, window.startMinute);
  const end = minutesOfDay(window.endHour, window.endMinute);
  if (start < bandStart || end > bandEnd) {
    throw new Error(
      `${meal} delivery must be within ${formatBandLabel(band)} (got ${formatDeliveryWindowLabel(window)})`,
    );
  }
  if (end - start > MAX_DELIVERY_WINDOW_MINUTES) {
    throw new Error("Delivery window must be 3 hours or less");
  }
}

/**
 * Cut-off clock must be valid; effective cut-off instant ≥ 30 minutes before delivery start.
 * Uses `cutoffAt` so previous-calendar-day cutoffs remain allowed when the wall clock is “late”.
 */
export function assertMealCutoff(
  meal: MealPeriod,
  cutoff: CutoffConfig,
  window: DeliveryWindow,
  sampleServiceDate = "2099-01-15",
): void {
  assertValidCutoff(cutoff.hour, cutoff.minute);
  assertMealDeliveryWindow(meal, window);
  const cutoffInstant = cutoffAt(meal, sampleServiceDate, cutoff, window);
  const deliveryStart = deliveryWindowStartAt(sampleServiceDate, window);
  const leadMs = deliveryStart.getTime() - cutoffInstant.getTime();
  if (leadMs < MIN_CUTOFF_LEAD_MINUTES * 60_000) {
    throw new Error(
      `Cut-off must be at least ${MIN_CUTOFF_LEAD_MINUTES} minutes before delivery start`,
    );
  }
}

/**
 * Late asks must close this many hours before delivery start
 * (cook needs lead time — not during/after the drop window).
 */
export const LATE_ORDER_CLOSE_HOURS_BEFORE_DELIVERY = 4;

export function deliveryWindowStartAt(
  serviceDate: string,
  window: DeliveryWindow,
): Date {
  return appZoneDateTime(serviceDate, window.startHour, window.startMinute);
}

export function deliveryWindowEndAt(
  serviceDate: string,
  window: DeliveryWindow,
): Date {
  return appZoneDateTime(serviceDate, window.endHour, window.endMinute);
}

/**
 * Late-order timing (after normal cut-off):
 * - Must be at/after cut-off
 * - Must be before (delivery start − 4h) — closed once within 4h of delivery
 */
export function assertLateOrderTiming(
  meal: MealPeriod,
  now: Date,
  serviceDate: string,
  cutoff: CutoffConfig,
  deliveryWindow: DeliveryWindow,
  closeHoursBeforeDelivery = LATE_ORDER_CLOSE_HOURS_BEFORE_DELIVERY,
): void {
  if (isBeforeCutoff(meal, now, serviceDate, cutoff, deliveryWindow)) {
    throw new Error(
      `Cut-off not reached yet (${formatCutoffLabel(cutoff)}) — place a normal order`,
    );
  }

  const deliveryStart = deliveryWindowStartAt(serviceDate, deliveryWindow);
  const lateClosesAt = new Date(
    deliveryStart.getTime() - closeHoursBeforeDelivery * 60 * 60 * 1000,
  );
  const windowLabel = formatDeliveryWindowLabel(deliveryWindow);
  // Label in Asia/Kolkata — not process TZ (CI runners are UTC).
  const closeParts = appZoneParts(lateClosesAt);
  const closeLabel = `${String(closeParts.hour).padStart(2, "0")}:${String(closeParts.minute).padStart(2, "0")}`;

  if (now.getTime() >= lateClosesAt.getTime()) {
    throw new Error(
      `Late orders closed at ${closeLabel} (${closeHoursBeforeDelivery}h before delivery ${windowLabel})`,
    );
  }
}

/** True when a late request is allowed right now for this meal/service date. */
export function isLateOrderWindowOpen(
  meal: MealPeriod,
  now: Date,
  serviceDate: string,
  cutoff: CutoffConfig,
  deliveryWindow: DeliveryWindow,
  closeHoursBeforeDelivery = LATE_ORDER_CLOSE_HOURS_BEFORE_DELIVERY,
): boolean {
  try {
    assertLateOrderTiming(
      meal,
      now,
      serviceDate,
      cutoff,
      deliveryWindow,
      closeHoursBeforeDelivery,
    );
    return true;
  } catch {
    return false;
  }
}

export function mealLabel(meal: MealPeriod): string {
  if (meal === "BREAKFAST") return "Breakfast";
  if (meal === "DINNER") return "Dinner";
  return "Lunch";
}
