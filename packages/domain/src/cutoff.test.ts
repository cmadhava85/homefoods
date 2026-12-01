import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assertLateOrderTiming,
  assertMealCutoff,
  assertMealDeliveryWindow,
  assertValidCutoff,
  assertValidDeliveryWindow,
  cutoffConfigForCook,
  defaultCutoffConfig,
  defaultDeliveryWindow,
  defaultMealSchedule,
  deliveryWindowForCook,
  formatCutoffLabel,
  formatDeliveryWindowLabel,
  isAtOrPastCutoff,
  appZoneDateTime,
  isBeforeCutoff,
  isLateOrderWindowOpen,
  mealDeliveryBand,
  mealLabel,
  MEAL_PERIODS,
  resolveMealSchedule,
  serviceDateISO,
  dayOfWeekForServiceDate,
  isValidServiceDate,
  parseServiceDate,
} from "./cutoff.js";

describe("cutoff", () => {
  it("rejects impossible calendar dates instead of normalizing them", () => {
    assert.equal(isValidServiceDate("2028-02-29"), true);
    for (const date of ["2027-02-29", "2027-02-30", "2026-04-31", "2026-13-01", "0000-01-01"]) {
      assert.equal(isValidServiceDate(date), false, date);
      assert.throws(() => parseServiceDate(date), /Invalid service date/);
      assert.throws(() => dayOfWeekForServiceDate(date), /Invalid service date/);
    }
    assert.equal(parseServiceDate("0099-01-01").toISOString(), "0098-12-31T18:30:00.000Z");
  });

  it("exposes all meal periods", () => {
    assert.deepEqual(MEAL_PERIODS, ["BREAKFAST", "LUNCH", "DINNER"]);
  });

  it("formats and validates cook cut-off", () => {
    assert.equal(formatCutoffLabel({ hour: 8, minute: 0 }), "08:00");
    assert.equal(formatCutoffLabel({ hour: 9, minute: 30 }), "09:30");
    assert.equal(formatCutoffLabel({ hour: 0, minute: 0 }), "00:00");
    assert.throws(() => assertValidCutoff(-1, 0), /0–23|0-23/);
    assert.throws(() => assertValidCutoff(24, 0), /0–23|0-23/);
    assert.throws(() => assertValidCutoff(8, 60), /0–59|0-59/);
    assert.throws(() => assertValidCutoff(8, -1), /0–59|0-59/);
    assertValidCutoff(0, 0);
    assertValidCutoff(23, 59);
  });

  it("falls back to platform default for cook without preference", () => {
    const prevH = process.env.LUNCH_CUTOFF_HOUR;
    const prevM = process.env.LUNCH_CUTOFF_MINUTE;
    process.env.LUNCH_CUTOFF_HOUR = "7";
    process.env.LUNCH_CUTOFF_MINUTE = "15";
    try {
      assert.deepEqual(defaultCutoffConfig(), { hour: 7, minute: 15 });
      assert.deepEqual(cutoffConfigForCook({}), { hour: 7, minute: 15 });
    } finally {
      process.env.LUNCH_CUTOFF_HOUR = prevH;
      process.env.LUNCH_CUTOFF_MINUTE = prevM;
    }
  });

  it("uses cook-desired time over platform default", () => {
    const cfg = cutoffConfigForCook({ lunchCutoffHour: 10, lunchCutoffMinute: 45 });
    assert.deepEqual(cfg, { hour: 10, minute: 45 });
  });

  it("isBeforeCutoff / isAtOrPastCutoff agree for all meals", () => {
    const cfg = { hour: 8, minute: 0 };
    const date = "2026-11-04";
    const before = appZoneDateTime(date, 7, 59);
    const after = appZoneDateTime(date, 8, 0);
    assert.equal(isBeforeCutoff("LUNCH", before, date, cfg), true);
    assert.equal(isAtOrPastCutoff("LUNCH", before, date, cfg), false);
    assert.equal(isBeforeCutoff("BREAKFAST", after, date, cfg), false);
    assert.equal(isAtOrPastCutoff("DINNER", after, date, cfg), true);
  });

  it("evening cut-off before morning/noon delivery is the night before", () => {
    const cfg = { hour: 23, minute: 59 };
    const breakfastWin = { startHour: 8, startMinute: 0, endHour: 9, endMinute: 0 };
    const lunchWin = { startHour: 12, startMinute: 0, endHour: 13, endMinute: 0 };
    const service = "2026-11-30";
    const afternoon = appZoneDateTime(service, 14, 0);
    assert.equal(isBeforeCutoff("BREAKFAST", afternoon, service, cfg, breakfastWin), false);
    assert.equal(isBeforeCutoff("LUNCH", afternoon, service, cfg, lunchWin), false);
    const eveBefore = appZoneDateTime("2026-11-29", 23, 58);
    assert.equal(isBeforeCutoff("BREAKFAST", eveBefore, service, cfg, breakfastWin), true);
    assert.equal(isBeforeCutoff("LUNCH", eveBefore, service, cfg, lunchWin), true);
    // Same-morning cut-off (08:00) before noon delivery stays on service day
    const morningCfg = { hour: 8, minute: 0 };
    assert.equal(
      isBeforeCutoff("LUNCH", appZoneDateTime(service, 7, 59), service, morningCfg, lunchWin),
      true,
    );
    assert.equal(
      isBeforeCutoff("LUNCH", appZoneDateTime(service, 8, 0), service, morningCfg, lunchWin),
      false,
    );
  });

  it("lunch closes after its dabba; dinner can still be open the same afternoon", () => {
    const service = "2026-11-30";
    const afternoon = appZoneDateTime(service, 14, 0);
    const lunchWin = { startHour: 12, startMinute: 0, endHour: 13, endMinute: 0 };
    const dinnerWin = { startHour: 19, startMinute: 0, endHour: 20, endMinute: 0 };
    // Lunch cut-off 08:00 — dabba already gone by 14:00
    assert.equal(
      isBeforeCutoff("LUNCH", afternoon, service, { hour: 8, minute: 0 }, lunchWin),
      false,
    );
    // Hard stop at delivery start (belt-and-suspenders if cut-off were later same morning)
    assert.equal(
      isBeforeCutoff("LUNCH", appZoneDateTime(service, 12, 0), service, { hour: 11, minute: 30 }, lunchWin),
      false,
    );
    assert.equal(
      isBeforeCutoff("LUNCH", appZoneDateTime(service, 11, 0), service, { hour: 11, minute: 30 }, lunchWin),
      true,
    );
    // Dinner is a separate once-a-day drop — still open until 16:00
    assert.equal(
      isBeforeCutoff("DINNER", afternoon, service, { hour: 16, minute: 0 }, dinnerWin),
      true,
    );
  });

  it("cut-off uses Asia/Kolkata even when process TZ is UTC", () => {
    const cfg = { hour: 8, minute: 0 };
    const date = "2026-11-23";
    // 12:30 IST = 07:00 UTC — still past 08:00 IST cut-off
    const duringDeliveryUtc = new Date("2026-11-23T07:00:00.000Z");
    assert.equal(isBeforeCutoff("LUNCH", duringDeliveryUtc, date, cfg), false);
    // 07:30 IST = 02:00 UTC — still before cut-off
    const morningUtc = new Date("2026-11-23T02:00:00.000Z");
    assert.equal(isBeforeCutoff("LUNCH", morningUtc, date, cfg), true);
  });

  it("default meal schedules differ by period", () => {
    const breakfast = defaultMealSchedule("BREAKFAST");
    assert.equal(breakfast.mealType, "BREAKFAST");
    assert.equal(breakfast.enabled, false);
    assert.deepEqual(breakfast.cutoff, { hour: 6, minute: 30 });
    assert.deepEqual(breakfast.deliveryWindow, {
      startHour: 7,
      startMinute: 30,
      endHour: 8,
      endMinute: 30,
    });

    const dinner = defaultMealSchedule("DINNER");
    assert.equal(dinner.mealType, "DINNER");
    assert.equal(dinner.enabled, false);
    assert.deepEqual(dinner.cutoff, { hour: 16, minute: 0 });
    assert.deepEqual(dinner.deliveryWindow, {
      startHour: 19,
      startMinute: 0,
      endHour: 20,
      endMinute: 0,
    });

    const lunch = defaultMealSchedule("LUNCH");
    assert.equal(lunch.mealType, "LUNCH");
    assert.equal(lunch.enabled, true);
    assert.equal(typeof lunch.cutoff.hour, "number");
    assert.equal(typeof lunch.deliveryWindow.startHour, "number");
    assert.deepEqual(defaultDeliveryWindow(), lunch.deliveryWindow);
  });

  it("honours lunch delivery env overrides", () => {
    const keys = [
      "LUNCH_DELIVERY_START_HOUR",
      "LUNCH_DELIVERY_START_MINUTE",
      "LUNCH_DELIVERY_END_HOUR",
      "LUNCH_DELIVERY_END_MINUTE",
    ] as const;
    const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    process.env.LUNCH_DELIVERY_START_HOUR = "11";
    process.env.LUNCH_DELIVERY_START_MINUTE = "30";
    process.env.LUNCH_DELIVERY_END_HOUR = "12";
    process.env.LUNCH_DELIVERY_END_MINUTE = "45";
    try {
      assert.deepEqual(defaultMealSchedule("LUNCH").deliveryWindow, {
        startHour: 11,
        startMinute: 30,
        endHour: 12,
        endMinute: 45,
      });
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    }
  });

  it("resolveMealSchedule prefers row over defaults", () => {
    const s = resolveMealSchedule("DINNER", [
      {
        mealType: "DINNER",
        enabled: true,
        cutoffHour: 17,
        cutoffMinute: 15,
        deliveryStartHour: 19,
        deliveryStartMinute: 30,
        deliveryEndHour: 20,
        deliveryEndMinute: 30,
      },
    ]);
    assert.equal(s.enabled, true);
    assert.equal(s.cutoff.hour, 17);
    assert.equal(s.deliveryWindow.startMinute, 30);
  });

  it("resolveMealSchedule falls back and forces LUNCH enabled from row", () => {
    assert.equal(resolveMealSchedule("BREAKFAST", []).mealType, "BREAKFAST");
    assert.equal(resolveMealSchedule("BREAKFAST", []).enabled, false);

    const lunchLegacy = resolveMealSchedule("LUNCH", undefined, {
      lunchCutoffHour: 9,
      lunchCutoffMinute: 15,
      deliveryWindowStartHour: 12,
      deliveryWindowStartMinute: 10,
      deliveryWindowEndHour: 13,
      deliveryWindowEndMinute: 20,
    });
    assert.equal(lunchLegacy.enabled, true);
    assert.deepEqual(lunchLegacy.cutoff, { hour: 9, minute: 15 });
    assert.deepEqual(lunchLegacy.deliveryWindow, {
      startHour: 12,
      startMinute: 10,
      endHour: 13,
      endMinute: 20,
    });

    const lunchRow = resolveMealSchedule("LUNCH", [
      {
        mealType: "LUNCH",
        enabled: false,
        cutoffHour: 8,
        cutoffMinute: 0,
        deliveryStartHour: 12,
        deliveryStartMinute: 0,
        deliveryEndHour: 13,
        deliveryEndMinute: 0,
      },
    ]);
    assert.equal(lunchRow.enabled, true);
    assert.equal(lunchRow.mealType, "LUNCH");
  });

  it("serviceDateISO is YYYY-MM-DD in Asia/Kolkata", () => {
    assert.equal(serviceDateISO(new Date("2026-11-04T03:00:00.000Z")), "2026-11-04");
    // 23:30 UTC = next calendar day in IST
    assert.equal(serviceDateISO(new Date("2026-11-04T19:00:00.000Z")), "2026-11-05");
  });

  it("late orders close 4h before delivery start", () => {
    // Cut-off 06:00, delivery 12:00–13:00 → late open 06:00–08:00 (closes 4h before 12:00)
    const cutoff = { hour: 6, minute: 0 };
    const window = {
      startHour: 12,
      startMinute: 0,
      endHour: 13,
      endMinute: 0,
    };
    const date = "2026-11-23";

    // Before cut-off → normal order path, not late
    assert.throws(
      () =>
        assertLateOrderTiming(
          "LUNCH",
          appZoneDateTime(date, 5, 30),
          date,
          cutoff,
          window,
        ),
      /Cut-off not reached/,
    );

    // After cut-off, still ≥4h before delivery → allowed
    assert.doesNotThrow(() =>
      assertLateOrderTiming(
        "LUNCH",
        appZoneDateTime(date, 7, 0),
        date,
        cutoff,
        window,
      ),
    );
    assert.equal(
      isLateOrderWindowOpen(
        "LUNCH",
        appZoneDateTime(date, 7, 59),
        date,
        cutoff,
        window,
      ),
      true,
    );

    // At/after 08:00 (4h before 12:00) → closed (includes during/after delivery)
    assert.throws(
      () =>
        assertLateOrderTiming(
          "LUNCH",
          appZoneDateTime(date, 8, 0),
          date,
          cutoff,
          window,
        ),
      /Late orders closed at 08:00/,
    );
    assert.throws(
      () =>
        assertLateOrderTiming(
          "LUNCH",
          appZoneDateTime(date, 14, 0),
          date,
          cutoff,
          window,
        ),
      /Late orders closed/,
    );
    assert.equal(
      isLateOrderWindowOpen(
        "LUNCH",
        appZoneDateTime(date, 10, 0),
        date,
        cutoff,
        window,
      ),
      false,
    );
  });

  it("labels meals and delivery windows", () => {
    assert.equal(mealLabel("BREAKFAST"), "Breakfast");
    assert.equal(mealLabel("LUNCH"), "Lunch");
    assert.equal(mealLabel("DINNER"), "Dinner");
    assert.equal(
      formatDeliveryWindowLabel({
        startHour: 12,
        startMinute: 0,
        endHour: 13,
        endMinute: 30,
      }),
      "12:00–13:30",
    );
    assertValidDeliveryWindow({
      startHour: 12,
      startMinute: 0,
      endHour: 13,
      endMinute: 0,
    });
    assert.throws(
      () =>
        assertValidDeliveryWindow({
          startHour: 13,
          startMinute: 0,
          endHour: 12,
          endMinute: 0,
        }),
      /after start/,
    );
    assert.deepEqual(
      deliveryWindowForCook({
        deliveryWindowStartHour: 11,
        deliveryWindowStartMinute: 15,
        deliveryWindowEndHour: 12,
        deliveryWindowEndMinute: 45,
      }),
      { startHour: 11, startMinute: 15, endHour: 12, endMinute: 45 },
    );
  });

  it("dayOfWeekForServiceDate is process-TZ independent", () => {
    // 2024-01-01 was a Monday (1) in the civil calendar.
    assert.equal(dayOfWeekForServiceDate("2024-01-01"), 1);
    assert.equal(dayOfWeekForServiceDate("2024-01-07"), 0);
  });
});

describe("meal delivery bands", () => {
  it("exposes morning / midday / evening bands", () => {
    assert.deepEqual(mealDeliveryBand("BREAKFAST"), {
      startHour: 5,
      startMinute: 0,
      endHour: 10,
      endMinute: 30,
    });
    assert.deepEqual(mealDeliveryBand("LUNCH"), {
      startHour: 11,
      startMinute: 0,
      endHour: 15,
      endMinute: 30,
    });
    assert.deepEqual(mealDeliveryBand("DINNER"), {
      startHour: 17,
      startMinute: 0,
      endHour: 22,
      endMinute: 30,
    });
  });

  it("accepts default windows and rejects out-of-band breakfast afternoon", () => {
    for (const meal of MEAL_PERIODS) {
      assertMealDeliveryWindow(meal, defaultMealSchedule(meal).deliveryWindow);
    }
    assert.throws(
      () =>
        assertMealDeliveryWindow("BREAKFAST", {
          startHour: 14,
          startMinute: 0,
          endHour: 15,
          endMinute: 0,
        }),
      /BREAKFAST delivery must be within/,
    );
    assert.throws(
      () =>
        assertMealDeliveryWindow("LUNCH", {
          startHour: 8,
          startMinute: 0,
          endHour: 9,
          endMinute: 0,
        }),
      /LUNCH delivery must be within/,
    );
    assertMealDeliveryWindow("DINNER", {
      startHour: 19,
      startMinute: 0,
      endHour: 20,
      endMinute: 30,
    });
  });

  it("rejects windows longer than 3 hours", () => {
    assert.throws(
      () =>
        assertMealDeliveryWindow("LUNCH", {
          startHour: 11,
          startMinute: 0,
          endHour: 15,
          endMinute: 0,
        }),
      /3 hours or less/,
    );
  });

  it("requires cut-off ≥ 30 minutes before delivery start", () => {
    const lunchWindow = defaultMealSchedule("LUNCH").deliveryWindow;
    assertMealCutoff("LUNCH", { hour: 8, minute: 0 }, lunchWindow);
    assert.throws(
      () => assertMealCutoff("LUNCH", { hour: 11, minute: 45 }, lunchWindow),
      /30 minutes before delivery/,
    );
    // Same wall clock as delivery start → previous-day cutoff, still ≥ 30m lead.
    assertMealCutoff("BREAKFAST", { hour: 7, minute: 0 }, {
      startHour: 7,
      startMinute: 30,
      endHour: 8,
      endMinute: 30,
    });
  });
});
