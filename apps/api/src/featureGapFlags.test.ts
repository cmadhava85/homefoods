/**
 * Gap-fill Admin → Features keys: each capability returns 4xx while its flag is OFF.
 */
import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { closeDb, cookProfiles, createDb, orders, type Db } from "@localmeals/db";
import { addDaysISO, serviceDateISO, type FeatureFlagKey } from "@localmeals/domain";
import { buildApp } from "./app.js";
import {
  customerWithAddress,
  loginCook,
  openLunchMenu,
  openLunchMenuPair,
  OPEN_LUNCH_MEAL_SETTINGS,
  testMobile,
} from "./testHelpers.js";
import { clearFeatureFlagCache, setFeatureFlag } from "./services/featureFlags.js";
import { markOrderPaid } from "./services/orders.js";

process.env.LUNCH_CUTOFF_HOUR = "23";
process.env.LUNCH_CUTOFF_MINUTE = "59";
process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.MOCK_AUTH = "true";
delete process.env.SOLO_KITCHEN_SLUG;
delete process.env.NEXT_PUBLIC_SOLO_KITCHEN_SLUG;

const SLUG = "csk-homemade-delights";

const GAP_FLAGS = [
  "favorites_enabled",
  "cancel_after_cutoff_enabled",
  "order_concerns_enabled",
  "order_address_change_enabled",
  "customer_arrange_enabled",
  "week_cart_enabled",
  "account_deletion_enabled",
  "cook_apply_enabled",
  "cook_intake_pause_enabled",
  "menu_templates_enabled",
  "cook_identity_enabled",
  "cook_tickets_enabled",
] as const satisfies readonly FeatureFlagKey[];

describe("feature gap flags (Admin → Features)", () => {
  const db: Db = createDb();
  const app = buildApp(db);
  let cookHeaders: { authorization: string };
  let customer: { headers: { authorization: string }; mobile: string; addressId: number };

  async function setGap(enabled: boolean) {
    for (const key of GAP_FLAGS) {
      await setFeatureFlag(db, { key, enabled, actor: "test" });
    }
    clearFeatureFlagCache();
  }

  before(async () => {
    await app.ready();
    cookHeaders = (await loginCook(app, SLUG)).headers;
    await app.inject({
      method: "PATCH",
      url: `/cooks/${SLUG}/meal-settings/LUNCH`,
      headers: cookHeaders,
      payload: OPEN_LUNCH_MEAL_SETTINGS,
    });
    const cook = (await db.query.cookProfiles.findFirst({
      where: eq(cookProfiles.slugHandle, SLUG),
    }))!;
    await db
      .update(cookProfiles)
      .set({ maxDailyCapacity: 100_000, offerCookDelivery: true })
      .where(eq(cookProfiles.id, cook.id));
    customer = await customerWithAddress(app, testMobile("81"));
    await setGap(false);
  });

  after(async () => {
    await setGap(true);
    await setFeatureFlag(db, { key: "customer_arrange_enabled", enabled: false, actor: "test" });
    clearFeatureFlagCache();
    await app.close();
    await closeDb(db);
  });

  it("blocks each new capability while its flag is off", async () => {
    const fav = await app.inject({
      method: "GET",
      url: "/me/favorites",
      headers: customer.headers,
    });
    assert.equal(fav.statusCode, 403, fav.body);

    const favPost = await app.inject({
      method: "POST",
      url: `/me/kitchens/${SLUG}/favorite`,
      headers: customer.headers,
    });
    assert.equal(favPost.statusCode, 403, favPost.body);

    const del = await app.inject({
      method: "POST",
      url: "/me/account/delete",
      headers: customer.headers,
      payload: { confirm: "DELETE" },
    });
    assert.equal(del.statusCode, 403, del.body);

    const apply = await app.inject({
      method: "POST",
      url: "/cooks/apply",
      payload: {
        mobile: testMobile("82"),
        kitchenName: "Flag Off Kitchen",
        pinCode: "600119",
        payoutUpiId: "flagoff@upi",
        acceptedKitchenStandards: true,
      },
    });
    assert.equal(apply.statusCode, 403, apply.body);

    const pause = await app.inject({
      method: "PATCH",
      url: `/cooks/${SLUG}/intake-pause`,
      headers: cookHeaders,
      payload: { paused: true },
    });
    assert.equal(pause.statusCode, 403, pause.body);

    const templates = await app.inject({
      method: "GET",
      url: `/cooks/${SLUG}/menu-templates?meal=LUNCH`,
      headers: cookHeaders,
    });
    assert.equal(templates.statusCode, 403, templates.body);

    const identity = await app.inject({
      method: "PATCH",
      url: `/cooks/${SLUG}/identity`,
      headers: cookHeaders,
      payload: { bio: "Should be blocked" },
    });
    assert.equal(identity.statusCode, 403, identity.body);

    const ticket = await app.inject({
      method: "POST",
      url: `/cooks/${SLUG}/tickets`,
      headers: cookHeaders,
      payload: { summary: "This should be blocked by the feature flag" },
    });
    assert.equal(ticket.statusCode, 403, ticket.body);

    const arrange = await app.inject({
      method: "PATCH",
      url: `/cooks/${SLUG}/fulfillment`,
      headers: cookHeaders,
      payload: { customerArrange: true },
    });
    assert.equal(arrange.statusCode, 403, arrange.body);

    const { day0, day1 } = await openLunchMenuPair(app, SLUG);
    const week = await app.inject({
      method: "POST",
      url: "/orders/batch",
      headers: customer.headers,
      payload: {
        customerMobile: customer.mobile,
        cookSlug: SLUG,
        addressId: customer.addressId,
        useCredit: false,
        lines: [
          { menuItemId: day0.menuItemId, serviceDate: day0.serviceDate, qty: 1, spice: "NORMAL" },
          { menuItemId: day1.menuItemId, serviceDate: day1.serviceDate, qty: 1, spice: "NORMAL" },
        ],
      },
    });
    assert.equal(week.statusCode, 403, week.body);

    // Address change / cancel-after-cutoff / concerns need an order; place one with flags briefly on.
    await setFeatureFlag(db, { key: "ordering_enabled", enabled: true, actor: "test" });
    await setFeatureFlag(db, { key: "week_cart_enabled", enabled: true, actor: "test" });
    clearFeatureFlagCache();
    const lunch = await openLunchMenu(app, SLUG);
    const placed = await app.inject({
      method: "POST",
      url: "/orders",
      headers: customer.headers,
      payload: {
        customerMobile: customer.mobile,
        cookSlug: SLUG,
        menuItemId: lunch.menuItemId,
        serviceDate: lunch.serviceDate,
        qty: 1,
        spice: "NORMAL",
        addressId: customer.addressId,
        useCredit: false,
      },
    });
    assert.equal(placed.statusCode, 200, placed.body);
    const publicId = placed.json().publicId as string;

    await setFeatureFlag(db, { key: "order_address_change_enabled", enabled: false, actor: "test" });
    await setFeatureFlag(db, { key: "order_concerns_enabled", enabled: false, actor: "test" });
    await setFeatureFlag(db, { key: "cancel_after_cutoff_enabled", enabled: false, actor: "test" });
    clearFeatureFlagCache();

    const addr = await app.inject({
      method: "PATCH",
      url: `/orders/${publicId}/address`,
      headers: customer.headers,
      payload: { addressId: customer.addressId },
    });
    assert.equal(addr.statusCode, 403, addr.body);

    const concern = await app.inject({
      method: "POST",
      url: `/orders/${publicId}/concern`,
      headers: customer.headers,
      payload: { category: "PAYMENT", summary: "Payment never confirmed on this unpaid order" },
    });
    assert.equal(concern.statusCode, 403, concern.body);

    await markOrderPaid(db, {
      gatewayTxnId: placed.json().gatewayTxnId,
      paymentId: `pay_${publicId}`,
    });
    // Past cut-off: move service date to yesterday so cancel-request would apply if flag were on.
    await db
      .update(orders)
      .set({ serviceDate: addDaysISO(serviceDateISO(), -1) })
      .where(eq(orders.publicId, publicId));

    const cancelReq = await app.inject({
      method: "POST",
      url: `/orders/${publicId}/cancel`,
      headers: customer.headers,
    });
    // Flag off → not cancelRequestable; expect conflict/4xx rather than cancel_requested.
    assert.ok(cancelReq.statusCode >= 400, cancelReq.body);
    assert.notEqual(cancelReq.json()?.mode, "cancel_requested");
  });

  it("exposes cook_apply_enabled false on /meta/features when solo env is set", async () => {
    await setFeatureFlag(db, { key: "cook_apply_enabled", enabled: true, actor: "test" });
    clearFeatureFlagCache();
    process.env.SOLO_KITCHEN_SLUG = SLUG;
    try {
      const meta = await app.inject({ method: "GET", url: "/meta/features" });
      assert.equal(meta.statusCode, 200, meta.body);
      assert.equal(meta.json().flags.cook_apply_enabled, false);
    } finally {
      delete process.env.SOLO_KITCHEN_SLUG;
    }
  });
});
