/**
 * P2 growth features: each is off by default and only works when its Admin → Features flag is on.
 */
import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { closeDb, cookProfiles, createDb, cutoffLocks, orders, referrals, type Db } from "@localmeals/db";
import { serviceDateISO } from "@localmeals/domain";
import { buildApp } from "./app.js";
import { customerWithAddress, enableFeatureFlags, loginAdmin, loginCook, loginCustomer, OPEN_LUNCH_MEAL_SETTINGS, testMobile } from "./testHelpers.js";
import { setFeatureFlag } from "./services/featureFlags.js";
import { markOrderPaid, transitionOrder } from "./services/orders.js";
import { creditBalancePaise } from "./services/credits.js";
import { grantDeliveryRewards } from "./services/growth.js";

process.env.LUNCH_CUTOFF_HOUR = "23";
process.env.LUNCH_CUTOFF_MINUTE = "59";
process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.MOCK_AUTH = "true";

const SLUG = "csk-homemade-delights";
const FLAGS = [
  "repeat_plans_enabled",
  "multi_kitchen_cart_enabled",
  "area_waitlist_enabled",
  "recommendations_enabled",
  "referrals_enabled",
  "loyalty_enabled",
] as const;

describe("P2 growth features (flag-gated)", () => {
  const db = createDb();
  const app = buildApp(db);
  let menuItemId = 0;

  async function setFlags(enabled: boolean) {
    for (const key of FLAGS) await setFeatureFlag(db, { key, enabled, actor: "test" });
  }

  async function deliveredOrder(c: { headers: { authorization: string }; mobile: string; addressId: number }) {
    const res = await app.inject({
      method: "POST",
      url: "/orders",
      headers: c.headers,
      payload: { customerMobile: c.mobile, cookSlug: SLUG, menuItemId, qty: 1, spice: "NORMAL", addressId: c.addressId, useCredit: false },
    });
    assert.equal(res.statusCode, 200, res.body);
    const order = res.json();
    await markOrderPaid(db, { gatewayTxnId: order.gatewayTxnId, paymentId: `pay_${order.publicId}` });
    for (const to of ["COOKING", "PACKED", "DISPATCHED", "DELIVERED"] as const) {
      await transitionOrder(db, order.id, to);
    }
    return order;
  }

  let restoreFlags: () => Promise<void> = async () => {};

  before(async () => {
    await app.ready();
    restoreFlags = await enableFeatureFlags(db, ["location_search_enabled"]);
    await app.inject({
      method: "PATCH",
      url: `/cooks/${SLUG}/meal-settings/LUNCH`,
      headers: (await loginCook(app, SLUG)).headers,
      payload: OPEN_LUNCH_MEAL_SETTINGS,
    });
    await db.delete(cutoffLocks).where(eq(cutoffLocks.serviceDate, serviceDateISO()));
    const cook = (await db.query.cookProfiles.findFirst({ where: eq(cookProfiles.slugHandle, SLUG) }))!;
    await db.update(cookProfiles).set({ maxDailyCapacity: 100_000 }).where(eq(cookProfiles.id, cook.id));
    menuItemId = (await app.inject({ method: "GET", url: `/kitchens/${SLUG}/menu` })).json().menus[0].id;
    await setFeatureFlag(db, { key: "wallet_credit_enabled", enabled: true, actor: "test" });
  });

  after(async () => {
    await setFlags(false);
    delete process.env.LOYALTY_EVERY_DELIVERED;
    await app.close();
    await restoreFlags();
    await closeDb(db);
  });

  it("every P2 endpoint is closed while its flag is off (default)", async () => {
    await setFlags(false);
    const c = await loginCustomer(app, testMobile("61"));
    for (const [method, url, payload] of [
      ["GET", "/me/repeat-plans", undefined],
      ["PUT", "/me/repeat-plans", { cookSlug: SLUG, daysOfWeek: [1] }],
      ["POST", "/me/area-waitlist", { pinCode: "600001" }],
      ["GET", "/me/recommendations", undefined],
      ["GET", "/me/referral", undefined],
      ["GET", "/me/loyalty", undefined],
    ] as const) {
      const res = await app.inject({ method, url, headers: c.headers, ...(payload ? { payload } : {}) });
      assert.equal(res.statusCode, 404, `${method} ${url}: ${res.body}`);
    }
  });

  it("repeat plan saves days, pre-fills next week's cart without ordering, pauses and deletes", async () => {
    await setFlags(true);
    const c = await loginCustomer(app, testMobile("62"));
    const allDays = [0, 1, 2, 3, 4, 5, 6];
    const saved = await app.inject({
      method: "PUT",
      url: "/me/repeat-plans",
      headers: c.headers,
      payload: { cookSlug: SLUG, daysOfWeek: allDays, qty: 2, spice: "LESS" },
    });
    assert.equal(saved.statusCode, 200, saved.body);
    const plan = saved.json().plans[0];
    assert.equal(plan.nextDates.length, 7);

    for (const qty of [0, 11, 50]) {
      const invalid = await app.inject({
        method: "PUT",
        url: "/me/repeat-plans",
        headers: c.headers,
        payload: { cookSlug: SLUG, daysOfWeek: allDays, qty },
      });
      assert.equal(invalid.statusCode, 400, invalid.body);
    }
    const unchanged = await app.inject({ method: "GET", url: "/me/repeat-plans", headers: c.headers });
    assert.equal(unchanged.json().plans[0].qty, 2);

    const badDate = await app.inject({
      method: "POST",
      url: `/me/repeat-plans/${plan.id}/pause`,
      headers: c.headers,
      payload: { pausedUntil: "2027-02-30" },
    });
    assert.equal(badDate.statusCode, 400, badDate.body);
    const badId = await app.inject({ method: "DELETE", url: "/me/repeat-plans/9999999999", headers: c.headers });
    assert.equal(badId.statusCode, 400, badId.body);

    const cart = await app.inject({ method: "GET", url: `/me/repeat-plans/${plan.id}/cart`, headers: c.headers });
    assert.equal(cart.statusCode, 200, cart.body);
    assert.equal(cart.json().lines.length + cart.json().unavailable.length, 7);
    assert.ok(cart.json().lines.every((l: { qty: number; spice: string }) => l.qty === 2 && l.spice === "LESS"));
    assert.equal((await db.select().from(orders).where(eq(orders.customerMobile, c.mobile))).length, 0);

    const paused = await app.inject({
      method: "POST",
      url: `/me/repeat-plans/${plan.id}/pause`,
      headers: c.headers,
      payload: { pausedUntil: "2099-01-01" },
    });
    assert.equal(paused.json().plans[0].nextDates.length, 0);

    const other = await loginCustomer(app, testMobile("63"));
    const stolen = await app.inject({ method: "DELETE", url: `/me/repeat-plans/${plan.id}`, headers: other.headers });
    assert.equal(stolen.statusCode, 404, "another customer cannot touch this plan");
    const deleted = await app.inject({ method: "DELETE", url: `/me/repeat-plans/${plan.id}`, headers: c.headers });
    assert.deepEqual(deleted.json().plans, []);
  });

  it("waitlist records demand by PIN once per customer", async () => {
    await setFlags(true);
    const admin = await loginAdmin(app);
    const demand = async () =>
      ((await app.inject({ method: "GET", url: "/admin/area-waitlist", headers: admin.headers })).json().pins.find(
        (p: { pinCode: string }) => p.pinCode === "641001",
      )?.customers ?? 0) as number;
    const before = await demand();
    const c = await loginCustomer(app, testMobile("64"));
    for (let i = 0; i < 2; i += 1) {
      const res = await app.inject({ method: "POST", url: "/me/area-waitlist", headers: c.headers, payload: { pinCode: "641001" } });
      assert.equal(res.statusCode, 200, res.body);
    }
    assert.equal(await demand(), before + 1, "joining twice counts once");
    // Coimbatore has no live kitchen → shows as unmet demand; CSK's PIN shows its supply.
    const rows = (await app.inject({ method: "GET", url: "/admin/area-waitlist", headers: admin.headers })).json().pins;
    assert.equal(rows.find((p: { pinCode: string }) => p.pinCode === "641001")?.kitchens, 0);
    await app.inject({ method: "POST", url: "/me/area-waitlist", headers: c.headers, payload: { pinCode: "600119" } });
    const csk = (await app.inject({ method: "GET", url: "/admin/area-waitlist", headers: admin.headers }))
      .json()
      .pins.find((p: { pinCode: string }) => p.pinCode === "600119");
    assert.ok(csk.kitchens >= 1, JSON.stringify(csk));
    await app.inject({ method: "POST", url: "/me/area-waitlist/leave", headers: c.headers, payload: { pinCode: "600119" } });
    const asCustomer = await app.inject({ method: "GET", url: "/admin/area-waitlist", headers: c.headers });
    assert.ok(asCustomer.statusCode === 401 || asCustomer.statusCode === 403);
  });

  it("referral credit goes to both customers once, after the new customer's first delivery", async () => {
    await setFlags(true);
    const inviter = await loginCustomer(app, testMobile("65"));
    const code = (await app.inject({ method: "GET", url: "/me/referral", headers: inviter.headers })).json().code;
    const self = await app.inject({ method: "POST", url: "/me/referral/apply", headers: inviter.headers, payload: { code } });
    assert.equal(self.statusCode, 400, self.body);

    const friend = await customerWithAddress(app, testMobile("66"));
    const applied = await app.inject({
      method: "POST",
      url: "/me/referral/apply",
      headers: friend.headers,
      payload: { code: code.toLowerCase() },
    });
    assert.equal(applied.statusCode, 200, applied.body);
    const again = await app.inject({ method: "POST", url: "/me/referral/apply", headers: friend.headers, payload: { code } });
    assert.equal(again.statusCode, 409, again.body);

    assert.equal(await creditBalancePaise(db, friend.mobile), 0, "nothing before delivery");
    await deliveredOrder(friend);
    const reward = applied.json().rewardPaise as number;
    assert.equal(await creditBalancePaise(db, friend.mobile), reward);
    assert.equal(await creditBalancePaise(db, inviter.mobile), reward);
    await deliveredOrder(friend);
    assert.equal(await creditBalancePaise(db, inviter.mobile), reward, "rewarded once only");
  });

  it("loyalty credit lands on each Nth delivered meal", async () => {
    await setFlags(true);
    await setFeatureFlag(db, { key: "referrals_enabled", enabled: false, actor: "test" });
    process.env.LOYALTY_EVERY_DELIVERED = "2";
    try {
      const c = await customerWithAddress(app, testMobile("67"));
      await deliveredOrder(c);
      assert.equal(await creditBalancePaise(db, c.mobile), 0);
      await deliveredOrder(c);
      const summary = (await app.inject({ method: "GET", url: "/me/loyalty", headers: c.headers })).json();
      assert.equal(summary.delivered, 2);
      assert.equal(summary.untilNext, 2);
      assert.equal(await creditBalancePaise(db, c.mobile), summary.creditPaise);
    } finally {
      delete process.env.LOYALTY_EVERY_DELIVERED;
    }
  });

  it("a failed referral payout rolls back and is retried on the next delivery", async () => {
    await setFlags(true);
    await setFeatureFlag(db, { key: "loyalty_enabled", enabled: false, actor: "test" });
    const inviter = await loginCustomer(app, testMobile("69"));
    const code = (await app.inject({ method: "GET", url: "/me/referral", headers: inviter.headers })).json().code;
    const friend = await customerWithAddress(app, testMobile("70"));
    await app.inject({ method: "POST", url: "/me/referral/apply", headers: friend.headers, payload: { code } });

    // Fail the second credit insert (the inviter's) inside the reward transaction.
    const failing = new Proxy(db, {
      get(target, key) {
        if (key !== "transaction") return Reflect.get(target, key);
        return (fn: (tx: unknown) => Promise<unknown>) =>
          target.transaction((tx) => {
            let inserts = 0;
            const wrapped = new Proxy(tx, {
              get(t, k) {
                if (k === "insert") {
                  return (...args: Parameters<typeof tx.insert>) => {
                    inserts += 1;
                    if (inserts === 2) throw new Error("connection lost");
                    return t.insert(...args);
                  };
                }
                const v = Reflect.get(t, k);
                return typeof v === "function" ? v.bind(t) : v;
              },
            });
            return fn(wrapped);
          });
      },
    }) as Db;
    const placed = await app.inject({
      method: "POST",
      url: "/orders",
      headers: friend.headers,
      payload: { customerMobile: friend.mobile, cookSlug: SLUG, menuItemId, qty: 1, spice: "NORMAL", addressId: friend.addressId, useCredit: false },
    });
    const order = { id: placed.json().id as number, customerMobile: friend.mobile, updatedAt: new Date() };
    await assert.rejects(grantDeliveryRewards(failing, order), /connection lost/);
    assert.equal(await creditBalancePaise(db, friend.mobile), 0, "no partial credit");
    const pending = await db.query.referrals.findFirst({ where: eq(referrals.refereeMobile, friend.mobile) });
    assert.equal(pending?.rewardedAt, null, "still pending, so it can be retried");

    await deliveredOrder(friend);
    assert.ok((await creditBalancePaise(db, friend.mobile)) > 0);
    assert.ok((await creditBalancePaise(db, inviter.mobile)) > 0);
  });

  it("two orders delivered at the same moment do not skip a loyalty milestone", async () => {
    await setFlags(true);
    await setFeatureFlag(db, { key: "referrals_enabled", enabled: false, actor: "test" });
    process.env.LOYALTY_EVERY_DELIVERED = "2";
    try {
      const c = await customerWithAddress(app, testMobile("71"));
      await deliveredOrder(c);
      const make = async () => {
        const res = await app.inject({
          method: "POST",
          url: "/orders",
          headers: c.headers,
          payload: { customerMobile: c.mobile, cookSlug: SLUG, menuItemId, qty: 1, spice: "NORMAL", addressId: c.addressId, useCredit: false },
        });
        return res.json();
      };
      const [a, b] = [await make(), await make()];
      // Both commit DELIVERED before either reward runs — a live total would read 3 for both.
      const delivered = [];
      for (const o of [a, b]) {
        const [row] = await db
          .update(orders)
          .set({ status: "DELIVERED", updatedAt: new Date() })
          .where(eq(orders.id, o.id))
          .returning();
        delivered.push(row);
      }
      for (const row of delivered) await grantDeliveryRewards(db, row);
      const credit = (await app.inject({ method: "GET", url: "/me/loyalty", headers: c.headers })).json().creditPaise;
      assert.equal(await creditBalancePaise(db, c.mobile), credit, "the 2nd-delivery milestone is paid once");
    } finally {
      delete process.env.LOYALTY_EVERY_DELIVERED;
    }
  });

  it("recommendations leave out kitchens the customer already saved", async () => {
    await setFlags(true);
    const c = await loginCustomer(app, testMobile("68"));
    await app.inject({ method: "POST", url: `/me/kitchens/${SLUG}/favorite`, headers: c.headers, payload: {} });
    const res = await app.inject({ method: "GET", url: "/me/recommendations", headers: c.headers });
    assert.equal(res.statusCode, 200, res.body);
    assert.ok(!res.json().kitchens.some((k: { slugHandle: string }) => k.slugHandle === SLUG));
  });

  it("recommendations follow the area or location being browsed", async () => {
    await setFlags(true);
    const c = await loginCustomer(app, testMobile("69"));
    const slugs = async (qs: string) => {
      const res = await app.inject({ method: "GET", url: `/me/recommendations?${qs}`, headers: c.headers });
      assert.equal(res.statusCode, 200, res.body);
      return (res.json().kitchens as Array<{ slugHandle: string }>).map((k) => k.slugHandle);
    };
    assert.ok((await slugs("lat=12.905&lng=80.23")).includes(SLUG), "near the kitchen");
    assert.ok(!(await slugs("lat=9.924&lng=78.113")).includes(SLUG), "Madurai location");
    assert.ok(!(await slugs("pin=625001")).includes(SLUG), "Madurai PIN");
  });
});
