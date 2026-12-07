import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import { addDaysISO, isBeforeCutoff, serviceDateISO, type FeatureFlagKey } from "@localmeals/domain";
import { createDb, type Db } from "@localmeals/db";

/** Clear Postgres rate-limit buckets so OTP login tests are not flaky across suites. */
export async function clearRateLimitBuckets() {
  const db = createDb();
  try {
    await db.execute(sql`DELETE FROM rate_limit_buckets`);
  } finally {
    // leave pooled connection; createDb is lightweight shared client in tests
  }
}

/**
 * Seed kitchens default to 40 plates/day. Full API suites + local Playwright leave
 * soft holds (AWAITING_PAYMENT / kitchen states) that exhaust that quickly.
 * Re-apply on login helpers so suites that restore capacity to 40 don't flake later.
 */
const TEST_KITCHEN_CAPACITY = 100_000;

export async function ensureTestKitchenCapacity() {
  const db = createDb();
  await db.execute(
    sql`UPDATE cook_profiles SET max_daily_capacity = ${TEST_KITCHEN_CAPACITY}
        WHERE max_daily_capacity < ${TEST_KITCHEN_CAPACITY}`,
  );
}

/**
 * Switch release toggles on for one test file. Call the returned function in `after()`
 * (before closing `db`) so later files see the original values.
 */
export async function enableFeatureFlags(db: Db, keys: readonly FeatureFlagKey[]): Promise<() => Promise<void>> {
  const { getFeatureFlags, setFeatureFlag } = await import("./services/featureFlags.js");
  const before = { ...(await getFeatureFlags(db)) };
  for (const key of keys) await setFeatureFlag(db, { key, enabled: true, actor: "test" });
  return async () => {
    for (const key of keys) await setFeatureFlag(db, { key, enabled: before[key], actor: "test" });
  };
}

export function testMobile(prefix = "99") {
  // Prefer entropy over Date.now() — mock.timers freezes Date in late-order tests and
  // would otherwise collapse many customers onto ~10 mobiles.
  const entropy = `${process.hrtime.bigint()}${Math.floor(Math.random() * 1e6)}`.replace(/\D/g, "");
  return `+91${prefix}${entropy}`.slice(0, 15);
}

/**
 * Keep LUNCH orderable under MEAL_DELIVERY_BANDS (11:00–15:30).
 *
 * A late wall-clock cut-off (23:50) with a noon delivery window means the cut-off
 * falls on the **previous calendar night** — so *today* closes after that, while
 * *tomorrow* stays open until tonight 23:50. Prefer {@link nextOpenLunchServiceDate}
 * (or omit serviceDate so createOrder picks the next open slot).
 */
export const OPEN_LUNCH_MEAL_SETTINGS = {
  cutoffHour: 23,
  cutoffMinute: 50,
  deliveryWindow: {
    startHour: 12,
    startMinute: 0,
    endHour: 13,
    endMinute: 0,
  },
} as const;

/** Next LUNCH service date still open under {@link OPEN_LUNCH_MEAL_SETTINGS}. */
export function nextOpenLunchServiceDate(now = new Date()): string {
  const today = serviceDateISO(now);
  const cutoff = {
    hour: OPEN_LUNCH_MEAL_SETTINGS.cutoffHour,
    minute: OPEN_LUNCH_MEAL_SETTINGS.cutoffMinute,
  };
  const window = OPEN_LUNCH_MEAL_SETTINGS.deliveryWindow;
  for (let i = 0; i <= 7; i++) {
    const d = addDaysISO(today, i);
    if (isBeforeCutoff("LUNCH", now, d, cutoff, window)) return d;
  }
  throw new Error("No open lunch service date in the next week under OPEN_LUNCH_MEAL_SETTINGS");
}

/**
 * Menu + service date for an orderable lunch day.
 * Uses the kitchen menu default (next open day with plates) so tests do not
 * depend on a specific calendar date being seeded.
 */
export async function openLunchMenu(
  app: FastifyInstance,
  slug: string,
): Promise<{ serviceDate: string; menuItemId: number }> {
  const res = await app.inject({
    method: "GET",
    url: `/kitchens/${slug}/menu`,
  });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { serviceDate?: string; menus?: Array<{ id: number }>; orderingOpen?: boolean };
  assert.ok(body.orderingOpen !== false, `Lunch ordering closed for ${slug} (${body.serviceDate})`);
  const menuItemId = body.menus?.[0]?.id;
  assert.ok(menuItemId && body.serviceDate, `No open lunch menu for ${slug}`);
  return { serviceDate: body.serviceDate, menuItemId };
}

/** Two distinct open lunch days with plates (for batch / week-cart tests). */
export async function openLunchMenuPair(
  app: FastifyInstance,
  slug: string,
): Promise<{
  day0: { serviceDate: string; menuItemId: number };
  day1: { serviceDate: string; menuItemId: number };
}> {
  const day0 = await openLunchMenu(app, slug);
  for (let i = 1; i <= 7; i++) {
    const serviceDate = addDaysISO(day0.serviceDate, i);
    const res = await app.inject({
      method: "GET",
      url: `/kitchens/${slug}/menu?date=${serviceDate}`,
    });
    assert.equal(res.statusCode, 200, res.body);
    const menuItemId = res.json().menus?.[0]?.id as number | undefined;
    if (menuItemId) {
      return { day0, day1: { serviceDate, menuItemId } };
    }
  }
  throw new Error(`No second lunch menu day for ${slug} after ${day0.serviceDate}`);
}

/** Mock OTP login as CUSTOMER; returns bearer headers + mobile. */
export async function loginCustomer(
  app: FastifyInstance,
  mobile = testMobile(),
): Promise<{ mobile: string; token: string; headers: { authorization: string } }> {
  await clearRateLimitBuckets();
  const req = await app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { mobile, role: "CUSTOMER" },
  });
  assert.equal(req.statusCode, 200, req.body);
  const code = req.json().mockCode ?? "123456";
  const verify = await app.inject({
    method: "POST",
    url: "/auth/otp/verify",
    payload: { mobile, role: "CUSTOMER", code },
  });
  assert.equal(verify.statusCode, 200, verify.body);
  const token = verify.json().token as string;
  return { mobile, token, headers: { authorization: `Bearer ${token}` } };
}

/** Ensure customer has a HOME address; returns its id. */
export async function ensureHomeAddress(
  app: FastifyInstance,
  headers: { authorization: string },
  line1 = "Test Tower, Flat 101, OMR",
  pinCode = "600119",
): Promise<number> {
  const listed = await app.inject({ method: "GET", url: "/me/addresses", headers });
  assert.equal(listed.statusCode, 200, listed.body);
  const existing = (listed.json().addresses as Array<{ id: number; label: string }>).find(
    (a) => a.label === "HOME",
  );
  if (existing) return existing.id;

  const created = await app.inject({
    method: "POST",
    url: "/me/addresses",
    headers,
    payload: { label: "HOME", line1, pinCode, isDefault: true },
  });
  assert.equal(created.statusCode, 200, created.body);
  return created.json().id as number;
}

/** Login + HOME address for web checkout payloads. */
export async function customerWithAddress(app: FastifyInstance, mobile = testMobile()) {
  await ensureTestKitchenCapacity();
  const auth = await loginCustomer(app, mobile);
  const addressId = await ensureHomeAddress(app, auth.headers);
  return { ...auth, addressId };
}

const COOK_MOBILES: Record<string, string> = {
  "csk-homemade-delights": "+919876543210",
  "amma-priya": "+919876543211",
  "millet-box": "+919876543212",
};

/** Mock OTP login as ADMIN (default ADMIN_MOBILES includes +919900000001). */
export async function loginAdmin(
  app: FastifyInstance,
  mobile = "+919900000001",
): Promise<{ mobile: string; token: string; headers: { authorization: string } }> {
  await clearRateLimitBuckets();
  const req = await app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { mobile, role: "ADMIN" },
  });
  assert.equal(req.statusCode, 200, req.body);
  const code = req.json().mockCode ?? "123456";
  const verify = await app.inject({
    method: "POST",
    url: "/auth/otp/verify",
    payload: { mobile, role: "ADMIN", code },
  });
  assert.equal(verify.statusCode, 200, verify.body);
  const token = verify.json().token as string;
  return { mobile, token, headers: { authorization: `Bearer ${token}` } };
}

/** Mock OTP login as COOK for a kitchen slug. */
export async function loginCook(
  app: FastifyInstance,
  slug = "csk-homemade-delights",
): Promise<{ mobile: string; token: string; headers: { authorization: string }; slug: string }> {
  await ensureTestKitchenCapacity();
  await clearRateLimitBuckets();
  const mobile = COOK_MOBILES[slug] ?? COOK_MOBILES["csk-homemade-delights"]!;
  const req = await app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { mobile, role: "COOK" },
  });
  assert.equal(req.statusCode, 200, req.body);
  const code = req.json().mockCode ?? "123456";
  const verify = await app.inject({
    method: "POST",
    url: "/auth/otp/verify",
    payload: { mobile, role: "COOK", code },
  });
  assert.equal(verify.statusCode, 200, verify.body);
  const token = verify.json().token as string;
  return { mobile, token, headers: { authorization: `Bearer ${token}` }, slug };
}
