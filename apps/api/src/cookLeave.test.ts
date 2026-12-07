import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { closeDb, cookCapacityOverrides, cookProfiles, createDb, orders } from "@localmeals/db";
import { addDaysISO, serviceDateISO } from "@localmeals/domain";
import { buildApp } from "./app.js";
import { customerWithAddress, enableFeatureFlags, loginCook, OPEN_LUNCH_MEAL_SETTINGS } from "./testHelpers.js";

process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.MOCK_AUTH = "true";

const SLUG = "csk-homemade-delights";

describe("cook leave (holiday range)", () => {
  const db = createDb();
  const app = buildApp(db);
  let headers: { authorization: string };

  let restoreFlags: () => Promise<void> = async () => {};

  before(async () => {
    await app.ready();
    restoreFlags = await enableFeatureFlags(db, ["cook_leave_enabled", "delivery_note_enabled", "cook_capacity_plan_enabled", "cook_payout_self_service_enabled", "cook_earnings_enabled"]);
    headers = (await loginCook(app, SLUG)).headers;
    const cut = await app.inject({
      method: "PATCH",
      url: `/cooks/${SLUG}/meal-settings/LUNCH`,
      headers,
      payload: OPEN_LUNCH_MEAL_SETTINGS,
    });
    assert.equal(cut.statusCode, 200, cut.body);
  });

  after(async () => {
    await db.update(cookProfiles).set({ leaveFrom: null, leaveTo: null }).where(eq(cookProfiles.slugHandle, SLUG));
    const csk = await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.slugHandle, SLUG) });
    if (csk) await db.delete(cookCapacityOverrides).where(eq(cookCapacityOverrides.cookId, csk.id));
    await app.close();
    await restoreFlags();
    await closeDb(db);
  });

  it("closes the leave days for ordering and reopens them when cleared", async () => {
    const from = addDaysISO(serviceDateISO(), 1);
    const to = addDaysISO(serviceDateISO(), 2);
    const leave = (body: object) =>
      app.inject({ method: "PUT", url: `/cooks/${SLUG}/leave`, headers, payload: body });

    assert.equal((await leave({ from: to, to: from })).statusCode, 400, "end before start");
    assert.equal((await leave({ from, to: addDaysISO(from, 200) })).statusCode, 400, "too far ahead");

    const set = await leave({ from, to });
    assert.equal(set.statusCode, 200, set.body);
    assert.equal(set.json().leaveTo, to);

    const week = await app.inject({ method: "GET", url: `/kitchens/${SLUG}/week?days=7&meal=LUNCH` });
    const days = week.json().plan as Array<{ serviceDate: string; orderingOpen: boolean }>;
    for (const d of days.filter((x) => x.serviceDate >= from && x.serviceDate <= to)) {
      assert.equal(d.orderingOpen, false, d.serviceDate);
    }

    const menu = await app.inject({ method: "GET", url: `/kitchens/${SLUG}/menu?date=${from}` });
    assert.equal(menu.json().cook.leaveTo, to);
    const menuItemId = menu.json().menus?.[0]?.id;
    if (menuItemId) {
      const { mobile, addressId, headers: ch } = await customerWithAddress(app);
      const order = await app.inject({
        method: "POST",
        url: "/orders",
        headers: ch,
        payload: { customerMobile: mobile, cookSlug: SLUG, menuItemId, qty: 1, spice: "NORMAL", addressId, serviceDate: from },
      });
      assert.ok(order.statusCode >= 400, order.body);
      assert.match(order.json().error, /on leave until/);
    }

    const cleared = await leave({ from: null, to: null });
    assert.equal(cleared.json().leaveFrom, null);
  });

  it("stores the customer's delivery note on the order", async () => {
    const date = addDaysISO(serviceDateISO(), 1);
    const menu = await app.inject({ method: "GET", url: `/kitchens/${SLUG}/menu?date=${date}` });
    const menuItemId = menu.json().menus?.[0]?.id;
    assert.ok(menuItemId, menu.body);
    const { mobile, addressId, headers: ch } = await customerWithAddress(app);
    const res = await app.inject({
      method: "POST",
      url: "/orders",
      headers: ch,
      payload: {
        customerMobile: mobile,
        cookSlug: SLUG,
        menuItemId,
        qty: 1,
        spice: "NORMAL",
        addressId,
        serviceDate: date,
        deliveryNote: "  Blue gate,\n call on arrival  ",
      },
    });
    assert.ok(res.statusCode < 300, res.body);
    const publicId = res.json().publicId ?? res.json().order?.publicId;
    const row = await db.query.orders.findFirst({ where: eq(orders.publicId, publicId) });
    assert.equal(row?.deliveryNote, "Blue gate, call on arrival");
  });

  it("per-date meal limit blocks orders; today's trim leaves other days alone", async () => {
    const date = addDaysISO(serviceDateISO(), 1);
    const menu = await app.inject({ method: "GET", url: `/kitchens/${SLUG}/menu?date=${date}` });
    const item = menu.json().menus?.[0] as { id: number; mealType: string };
    assert.ok(item, menu.body);
    const list = await app.inject({ method: "GET", url: `/cooks/${SLUG}/capacity?days=3`, headers });
    assert.equal(list.statusCode, 200, list.body);
    const day = list.json().days.find((d: { serviceDate: string }) => d.serviceDate === date);
    const used = day.meals.find((m: { mealType: string }) => m.mealType === item.mealType).used as number;
    const set = (payload: object) => app.inject({ method: "PUT", url: `/cooks/${SLUG}/capacity`, headers, payload });
    assert.equal((await set({ serviceDate: "2020-01-01", scope: "DAY", maxPlates: 5 })).statusCode, 400, "past date");
    const capped = await set({ serviceDate: date, scope: item.mealType, maxPlates: used });
    assert.equal(capped.statusCode, 200, capped.body);

    const { mobile, addressId, headers: ch } = await customerWithAddress(app);
    const order = () =>
      app.inject({
        method: "POST",
        url: "/orders",
        headers: ch,
        payload: { customerMobile: mobile, cookSlug: SLUG, menuItemId: item.id, qty: 1, spice: "NORMAL", addressId, serviceDate: date },
      });
    const full = await order();
    assert.equal(full.statusCode, 409, full.body);
    assert.match(full.json().error, /full for this day/);
    await set({ serviceDate: date, scope: item.mealType, maxPlates: null });

    const before = (await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.slugHandle, SLUG) }))!;
    const trim = await app.inject({ method: "PATCH", url: `/cooks/${SLUG}/capacity-today`, headers, payload: { remaining: 3 } });
    assert.equal(trim.statusCode, 200, trim.body);
    const after = (await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.slugHandle, SLUG) }))!;
    assert.equal(after.maxDailyCapacity, before.maxDailyCapacity, "usual capacity unchanged");
    const days = (await app.inject({ method: "GET", url: `/cooks/${SLUG}/capacity?days=2`, headers })).json().days;
    assert.equal(days[0].dayOverridden, true);
    assert.equal(days[1].maxPlates, before.maxDailyCapacity);
  });

  it("cook updates own payout details (validated, audited)", async () => {
    const before = await app.inject({ method: "GET", url: `/cooks/${SLUG}/payout-details`, headers });
    assert.equal(before.statusCode, 200, before.body);
    const original = before.json();
    try {
      const bad = await app.inject({ method: "PUT", url: `/cooks/${SLUG}/payout-details`, headers, payload: { payoutUpiId: "not-a-upi" } });
      assert.equal(bad.statusCode, 400, bad.body);
      const ok = await app.inject({ method: "PUT", url: `/cooks/${SLUG}/payout-details`, headers, payload: { payoutUpiId: "CSK.Kitchen@okhdfc" } });
      assert.equal(ok.statusCode, 200, ok.body);
      assert.equal(ok.json().payoutUpiId, "csk.kitchen@okhdfc");
      const log = await db.query.adminActionLog.findFirst({
        where: (t, { eq: e }) => e(t.action, "COOK_PAYOUT_DETAILS_SELF"),
        orderBy: (t, { desc }) => [desc(t.id)],
      });
      assert.match(JSON.stringify(log?.payload), /cs•+@okhdfc/);
      const freeText = await app.inject({ method: "PUT", url: `/cooks/${SLUG}/payout-details`, headers, payload: { payoutAccountNote: "SBI account 1234" } });
      assert.equal(freeText.statusCode, 400, freeText.body);
      const bank = await app.inject({
        method: "PUT",
        url: `/cooks/${SLUG}/payout-details`,
        headers,
        payload: { payoutAccountNote: "Lakshmi R · A/c 123456789012 · IFSC SBIN0001234" },
      });
      assert.equal(bank.statusCode, 200, bank.body);
      const anon = await app.inject({ method: "GET", url: `/cooks/${SLUG}/payout-details` });
      assert.ok(anon.statusCode === 401 || anon.statusCode === 403);
    } finally {
      await app.inject({
        method: "PUT",
        url: `/cooks/${SLUG}/payout-details`,
        headers,
        payload: { payoutUpiId: original.payoutUpiId, payoutAccountNote: original.payoutAccountNote },
      });
    }
  });

  it("earnings statement returns days with totals and validates the range", async () => {
    const res = await app.inject({ method: "GET", url: `/cooks/${SLUG}/earnings`, headers });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json();
    const sum = body.days.reduce((n: number, d: { netPaise: number }) => n + d.netPaise, 0);
    assert.equal(body.totals.netPaise, sum);
    const bad = await app.inject({ method: "GET", url: `/cooks/${SLUG}/earnings?from=2026-12-10&to=2026-12-01`, headers });
    assert.equal(bad.statusCode, 400);
    assert.equal((await app.inject({ method: "GET", url: `/cooks/${SLUG}/earnings` })).statusCode >= 401, true);
  });
});

