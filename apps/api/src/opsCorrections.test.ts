import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { closeDb, createDb, dailyMenus, orders } from "@localmeals/db";
import { addDaysISO, serviceDateISO } from "@localmeals/domain";
import { buildApp } from "./app.js";
import { clearRateLimitBuckets, customerWithAddress, loginAdmin, loginCook, OPEN_LUNCH_MEAL_SETTINGS } from "./testHelpers.js";

process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";

const SLUG = "csk-homemade-delights";

describe("ops corrections (order delivery text, plate off sale)", () => {
  const db = createDb();
  const app = buildApp(db);
  let admin: { authorization: string };
  let cookHeaders: { authorization: string };
  let menuId = 0;
  const date = addDaysISO(serviceDateISO(), 1);

  before(async () => {
    await app.ready();
    const cook = await loginCook(app, SLUG);
    cookHeaders = cook.headers;
    await app.inject({ method: "PATCH", url: `/cooks/${SLUG}/meal-settings/LUNCH`, headers: cook.headers, payload: OPEN_LUNCH_MEAL_SETTINGS });
    admin = (await loginAdmin(app)).headers;
    const menu = await app.inject({ method: "GET", url: `/kitchens/${SLUG}/menu?date=${date}` });
    menuId = menu.json().menus?.[0]?.id;
    assert.ok(menuId, menu.body);
  });

  after(async () => {
    await db.update(dailyMenus).set({ isAvailable: true }).where(eq(dailyMenus.id, menuId));
    await app.close();
    await closeDb(db);
  });

  it("ops fix an open order's address text and note; audited; needs a reason", async () => {
    const { mobile, addressId, headers } = await customerWithAddress(app);
    const placed = await app.inject({
      method: "POST",
      url: "/orders",
      headers,
      payload: { customerMobile: mobile, cookSlug: SLUG, menuItemId: menuId, qty: 1, spice: "NORMAL", addressId, serviceDate: date },
    });
    assert.ok(placed.statusCode < 300, placed.body);
    const publicId = placed.json().publicId as string;
    const fix = (payload: object, h: object = admin) =>
      app.inject({ method: "PATCH", url: `/admin/orders/${publicId}/delivery`, headers: h, payload });

    const asCustomer = (await fix({ deliveryNote: "x", reason: "ok" }, headers)).statusCode;
    assert.ok(asCustomer === 401 || asCustomer === 403, "customers can't");
    assert.equal((await fix({ deliveryNote: "x" })).statusCode, 400, "reason required");
    const ok = await fix({ deliveryTargetAddress: "Flat 12B, Test Tower, OMR", deliveryNote: "Blue gate", reason: "Customer called" });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(ok.json().changed, true);
    const row = await db.query.orders.findFirst({ where: (t, { eq: e }) => e(t.publicId, publicId) });
    assert.equal(row?.deliveryTargetAddress, "Flat 12B, Test Tower, OMR");
    assert.equal(row?.deliveryNote, "Blue gate");
    const log = await db.query.adminActionLog.findFirst({
      where: (t, { and: a, eq: e }) => a(e(t.action, "ORDER_DELIVERY_CORRECTED"), e(t.entityId, publicId)),
    });
    assert.equal(log?.reason, "Customer called");
    assert.equal((await fix({ deliveryNote: "Blue gate", reason: "again" })).json().changed, false);
  });

  it("ops take a plate off sale: customers can't order it, then restore", async () => {
    const list = await app.inject({ method: "GET", url: `/admin/cooks/${(await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.slugHandle, SLUG) }))!.id}/menus`, headers: admin });
    assert.equal(list.statusCode, 200, list.body);
    assert.ok(list.json().menus.some((m: { id: number }) => m.id === menuId));

    const hide = await app.inject({ method: "POST", url: `/admin/menus/${menuId}/availability`, headers: admin, payload: { available: false, reason: "Wrong photo" } });
    assert.equal(hide.statusCode, 200, hide.body);
    const { mobile, addressId, headers } = await customerWithAddress(app);
    const blocked = await app.inject({
      method: "POST",
      url: "/orders",
      headers,
      payload: { customerMobile: mobile, cookSlug: SLUG, menuItemId: menuId, qty: 1, spice: "NORMAL", addressId, serviceDate: date },
    });
    assert.ok(blocked.statusCode >= 400, blocked.body);
    const restore = await app.inject({ method: "POST", url: `/admin/menus/${menuId}/availability`, headers: admin, payload: { available: true, reason: "Fixed" } });
    assert.equal(restore.json().isAvailable, true);
  });

  it("partner delivery failed → cook delivers it (self delivery), only from LOGISTICS_EXCEPTION", async () => {
    const { mobile, addressId, headers } = await customerWithAddress(app);
    const placed = await app.inject({
      method: "POST",
      url: "/orders",
      headers,
      payload: { customerMobile: mobile, cookSlug: SLUG, menuItemId: menuId, qty: 1, spice: "NORMAL", addressId, serviceDate: date },
    });
    const publicId = placed.json().publicId as string;
    const go = () => app.inject({ method: "POST", url: `/orders/${publicId}/cook-delivers`, headers: cookHeaders, payload: {} });
    assert.equal((await go()).statusCode, 409, "not a failed partner delivery");
    await db
      .update(orders)
      .set({ status: "LOGISTICS_EXCEPTION", logisticsMode: "PARTNER" })
      .where(eq(orders.publicId, publicId));
    const res = await go();
    assert.equal(res.statusCode, 200, res.body);
    const row = await db.query.orders.findFirst({ where: (t, { eq: e }) => e(t.publicId, publicId) });
    assert.equal(row?.status, "DISPATCHED");
    assert.equal(row?.logisticsMode, "SELF");
  });

  it("ops change a cook's mobile: old desk session ends, new number signs in; restored after", async () => {
    const cook = (await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.slugHandle, SLUG) }))!;
    const old = await loginCook(app, SLUG);
    const fresh = `+9170${String(Date.now()).slice(-8)}`;
    const patch = (mobileNumber: string) =>
      app.inject({ method: "PATCH", url: `/admin/cooks/${cook.id}`, headers: admin, payload: { mobileNumber, reason: "Cook lost old phone" } });
    try {
      assert.equal((await patch("12345")).statusCode, 400);
      const res = await patch(fresh.slice(3));
      assert.equal(res.statusCode, 200, res.body);
      await new Promise((r) => setTimeout(r, 1100)); // revocation is second-granular
      const desk = await app.inject({ method: "GET", url: `/cooks/${SLUG}/capacity-today`, headers: old.headers });
      assert.equal(desk.statusCode, 401, "old session revoked");
      await clearRateLimitBuckets();
      await app.inject({ method: "POST", url: "/auth/otp/request", payload: { mobile: fresh, role: "COOK" } });
      const verify = await app.inject({ method: "POST", url: "/auth/otp/verify", payload: { mobile: fresh, role: "COOK", code: "123456" } });
      assert.equal(verify.statusCode, 200, verify.body);
    } finally {
      await patch(cook.mobileNumber);
    }
  });
});
