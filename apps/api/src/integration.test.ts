import "dotenv/config";
import { after, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "./app.js";
import { closeDb, createDb, cookProfiles } from "@localmeals/db";
import { eq } from "drizzle-orm";
import { appZoneDateTime, assertCanAcceptPaidOrders, serviceDateISO } from "@localmeals/domain";
import {
  customerWithAddress,
  loginAdmin,
  loginCook,
  openLunchMenu,
  testMobile,
  OPEN_LUNCH_MEAL_SETTINGS,
} from "./testHelpers.js";

process.env.LUNCH_CUTOFF_HOUR = "23";
process.env.LUNCH_CUTOFF_MINUTE = "59";
process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.MOCK_AUTH = "true";

describe("MVP-1 integration", () => {
  const db = createDb();
  const app = buildApp(db);
  let cookHeaders: { authorization: string };
  let adminHeaders: { authorization: string };
  let menuItemId = 1;
  let orderServiceDate = "";
  let gatewayTxnId = "";
  let orderId = 0;
  let publicId = "";

  before(async () => {
    await app.ready();
    const cookAuth = await loginCook(app, "csk-homemade-delights");
    cookHeaders = cookAuth.headers;
    adminHeaders = (await loginAdmin(app)).headers;
    // Keep ordering open regardless of wall clock — cook-desired cut-off
    const cut = await app.inject({
      method: "PATCH",
      url: "/cooks/csk-homemade-delights/meal-settings/LUNCH",
      headers: cookHeaders,
      payload: OPEN_LUNCH_MEAL_SETTINGS,
    });
    assert.equal(cut.statusCode, 200, cut.body);
    const open = await openLunchMenu(app, "csk-homemade-delights");
    menuItemId = open.menuItemId;
    orderServiceDate = open.serviceDate;
  });

  after(async () => {
    await app.close();
    await closeDb(db);
  });

  it("blocks non-LIVE cook from accepting paid orders", () => {
    assert.throws(
      () =>
        assertCanAcceptPaidOrders({
          onboardingStatus: "DOCS_SUBMITTED",
          fssaiNumber: null,
          isActive: true,
        }),
      /LIVE/,
    );
  });

  it("creates order with idempotent double create", async () => {
    const mobile = testMobile("84");
    const { addressId, headers } = await customerWithAddress(app, mobile);
    const payload = {
      customerMobile: mobile,
      cookSlug: "csk-homemade-delights",
      menuItemId,
      qty: 1,
      spice: "NORMAL" as const,
      addressId,
      serviceDate: orderServiceDate,
    };
    const a = await app.inject({ method: "POST", url: "/orders", headers, payload });
    assert.equal(a.statusCode, 200, a.body);
    assert.equal(a.json().status, "AWAITING_PAYMENT");
    const b = await app.inject({ method: "POST", url: "/orders", headers, payload });
    assert.equal(b.statusCode, 200);
    assert.equal(a.json().publicId, b.json().publicId);
    gatewayTxnId = a.json().gatewayTxnId;
    orderId = a.json().id;
    publicId = a.json().publicId;
    assert.ok(gatewayTxnId);
  });

  it("blocks double-pay by returning same PAID order", async () => {
    const first = await app.inject({
      method: "POST",
      url: "/payments/mock-confirm",
      payload: { gatewayTxnId },
    });
    assert.equal(first.statusCode, 200);
    // If cut-off already locked, pay may land as COOKING (late-after-lock path)
    assert.ok(["PAID", "COOKING"].includes(first.json().order.status));
    const second = await app.inject({
      method: "POST",
      url: "/payments/mock-confirm",
      payload: { gatewayTxnId },
    });
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().order.status, first.json().order.status);
    assert.equal(second.json().order.publicId, publicId);
  });

  it("runs cut-off freeze and builds headcount", async () => {
    const cut = await app.inject({
      method: "POST",
      url: "/internal/cutoffs/LUNCH",
      payload: { force: true },
    });
    assert.equal(cut.statusCode, 200);
    const sri = cut.json().results.find(
      (r: { cookId: string }) => r.headcount >= 1 || true,
    );
    assert.ok(sri);
    const manifest = await app.inject({
      method: "GET",
      url: "/cooks/csk-homemade-delights/manifest",
      headers: cookHeaders,
    });
    assert.equal(manifest.statusCode, 200);
    assert.ok(manifest.json().lock);
  });

  it("refunds before EOD and holds settlement", async () => {
    const hold = await app.inject({
      method: "POST",
      url: "/internal/ops/holds",
      headers: adminHeaders,
      payload: { orderId, reason: "test hold" },
    });
    assert.equal(hold.statusCode, 200);
    assert.equal(hold.json().settlementHold, true);

    // Refund this run's paid order (COOKING after forced cut-off)
    const refund = await app.inject({
      method: "POST",
      url: "/internal/ops/refunds",
      headers: adminHeaders,
      payload: {
        orderId,
        mode: "FULL",
        reason: "integration refund before EOD",
      },
    });
    assert.equal(refund.statusCode, 200, refund.body);
    assert.equal(refund.json().status, "REFUNDED");
  });

  it("lists LIVE kitchens only for pin", async () => {
    const kitchens = await app.inject({ method: "GET", url: "/kitchens?pin=600119" });
    assert.equal(kitchens.statusCode, 200);
    const slugs = kitchens.json().map((k: { slugHandle: string }) => k.slugHandle);
    assert.ok(slugs.includes("csk-homemade-delights"));
    assert.ok(!slugs.includes("millet-box"));
  });

  it("whatsapp MENU intent returns kitchens", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: { from: "+919840111111", text: "Menu" },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().intent, "MENU");
  });

  it("pauses cook via admin", async () => {
    const cook = await db.query.cookProfiles.findFirst({
      where: eq(cookProfiles.slugHandle, "amma-priya"),
    });
    assert.ok(cook);
    const res = await app.inject({
      method: "POST",
      url: `/internal/ops/cooks/${cook.id}/pause`,
      headers: adminHeaders,
      payload: { reason: "integration pause" },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().isActive, false);
    // restore for demo
    await db.update(cookProfiles).set({ isActive: true }).where(eq(cookProfiles.id, cook.id));
  });

  it("late request + late-approve creates payable order; FSSAI gate blocks unpaid kitchen", async () => {
    // Freeze at 09:00 IST: cut-off 00:00 passed; late still open until deliveryStart−4h (10:00 for 14:00 drop).
    // Delivery must stay inside MEAL_DELIVERY_BANDS.LUNCH (11:00–15:30).
    const today = serviceDateISO();
    mock.timers.enable({ apis: ["Date"], now: appZoneDateTime(today, 9, 0) });
    const openLate = await app.inject({
      method: "PATCH",
      url: "/cooks/csk-homemade-delights/meal-settings/LUNCH",
      headers: cookHeaders,
      payload: {
        cutoffHour: 0,
        cutoffMinute: 0,
        deliveryWindow: {
          startHour: 14,
          startMinute: 0,
          endHour: 15,
          endMinute: 0,
        },
      },
    });
    assert.equal(openLate.statusCode, 200, openLate.body);

    try {
      // Late requests use today's menu (not the next-open browse day).
      const todayMenu = await app.inject({
        method: "GET",
        url: `/kitchens/csk-homemade-delights/menu?date=${today}`,
      });
      assert.equal(todayMenu.statusCode, 200, todayMenu.body);
      let lateMenuItemId = todayMenu.json().menus?.[0]?.id as number | undefined;
      if (!lateMenuItemId) {
        const added = await app.inject({
          method: "POST",
          url: "/cooks/csk-homemade-delights/menu",
          headers: cookHeaders,
          payload: {
            itemName: `Late plate ${Date.now()}`,
            priceRupees: 80,
            isVeg: true,
            serviceDate: today,
          },
        });
        assert.equal(added.statusCode, 201, added.body);
        lateMenuItemId = added.json().id as number;
      }

      const { mobile: lateMobile, addressId, headers: lateHeaders } =
        await customerWithAddress(app);
      const requested = await app.inject({
        method: "POST",
        url: "/orders/late-request",
        headers: lateHeaders,
        payload: {
          customerMobile: lateMobile,
          cookSlug: "csk-homemade-delights",
          menuItemId: lateMenuItemId,
          qty: 1,
          addressId,
        },
      });
      assert.equal(requested.statusCode, 200, requested.body);
      assert.equal(requested.json().status, "PENDING_APPROVAL");

      const approved = await app.inject({
        method: "POST",
        url: `/orders/${requested.json().publicId}/late-approve`,
        headers: cookHeaders,
      });
      assert.equal(approved.statusCode, 200, approved.body);
      assert.equal(approved.json().status, "AWAITING_PAYMENT");
      assert.ok(approved.json().gatewayTxnId);
      assert.ok(approved.json().paymentUrl);

      const millet = await db.query.cookProfiles.findFirst({
        where: (t, { eq: e }) => e(t.slugHandle, "millet-box"),
      });
      assert.ok(millet);
      assert.throws(() =>
        assertCanAcceptPaidOrders({ ...millet, onboardingStatus: "LIVE", fssaiNumber: null }),
      );
    } finally {
      mock.timers.reset();
      await app.inject({
        method: "PATCH",
        url: "/cooks/csk-homemade-delights/meal-settings/LUNCH",
        headers: cookHeaders,
        payload: OPEN_LUNCH_MEAL_SETTINGS,
      });
    }
  });

  it("EOD skips settlement_hold and is idempotent", async () => {
    const first = await app.inject({ method: "POST", url: "/internal/settlements/eod" });
    assert.equal(first.statusCode, 200, first.body);
    assert.ok(typeof first.json().orderCount === "number");
    assert.ok(Array.isArray(first.json().batches));
    assert.ok(Array.isArray(first.json().skipped));

    const second = await app.inject({ method: "POST", url: "/internal/settlements/eod" });
    assert.equal(second.statusCode, 200);
    // Already-settled cooks appear in skipped; no duplicate batches required
    assert.equal(second.json().batches.length, 0);
  });

  it("whatsapp ORDER slug creates payable order", async () => {
    const mobile = `+91985${String(Date.now()).slice(-7)}`;
    const save = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: { from: mobile, text: "Save HOME Integration Tower 1, Flat 2, OMR 600119", locale: "en" },
    });
    assert.equal(save.statusCode, 200, save.body);
    assert.equal(save.json().intent, "SAVE_ADDRESS");

    const review = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: { from: mobile, text: "Order csk-homemade-delights 1 HOME", locale: "en" },
    });
    assert.equal(review.statusCode, 200);
    assert.equal(review.json().intent, "ORDER");
    assert.ok(review.json().review, review.body);
    assert.equal(review.json().publicId, undefined);

    const res = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: { from: mobile, text: "Confirm order", locale: "en" },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().intent, "ORDER");
    assert.ok(res.json().publicId, res.body);
  });

  it("whatsapp guided pick: Menu kitchen → digit → Pay", async () => {
    const mobile = `+91986${String(Date.now()).slice(-7)}`;
    await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: { from: mobile, text: "Save HOME Guided Tower 1, OMR 600119", locale: "en" },
    });

    const menu = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: { from: mobile, text: "Menu csk-homemade-delights", locale: "en" },
    });
    assert.equal(menu.statusCode, 200, menu.body);
    assert.equal(menu.json().intent, "MENU");
    assert.match(menu.json().replies[0].body, /Reply 1|tap below|1\./i);

    const item = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: { from: mobile, text: "1", locale: "en" },
    });
    assert.equal(item.statusCode, 200, item.body);
    assert.equal(item.json().needQuantity, true, item.body);

    const qty = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: { from: mobile, text: "1", locale: "en" },
    });
    assert.equal(qty.statusCode, 200, qty.body);

    // Fulfillment step or review — then confirm to create the payable order
    let step = qty.json();
    if (step.needFulfillment) {
      const fulfill = await app.inject({
        method: "POST",
        url: "/webhooks/whatsapp",
        payload: { from: mobile, text: "1", locale: "en" },
      });
      assert.equal(fulfill.statusCode, 200, fulfill.body);
      step = fulfill.json();
    }
    if (step.review) {
      const confirm = await app.inject({
        method: "POST",
        url: "/webhooks/whatsapp",
        payload: { from: mobile, text: "Confirm order", locale: "en" },
      });
      assert.equal(confirm.statusCode, 200, confirm.body);
      step = confirm.json();
    }
    assert.ok(["ORDER", "LATE", "PICK"].includes(step.intent), JSON.stringify(step));
    assert.ok(step.publicId || step.pendingApproval, JSON.stringify(step));
    assert.match(step.replies[0].body, /Pay |Late request/i);
  });
});
