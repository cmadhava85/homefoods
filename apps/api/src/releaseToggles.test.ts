import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { closeDb, cookProfiles, createDb, dailyMenus } from "@localmeals/db";
import { addDaysISO, serviceDateISO, type FeatureFlagKey } from "@localmeals/domain";
import { buildApp } from "./app.js";
import { getFeatureFlags, setFeatureFlag } from "./services/featureFlags.js";
import { customerWithAddress, loginCook, OPEN_LUNCH_MEAL_SETTINGS, testMobile } from "./testHelpers.js";

process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";

const SLUG = "csk-homemade-delights";

/** Dec 2026 upgrades ship dark: each must be invisible until Admin → Features turns it on. */
const RELEASE_TOGGLES: FeatureFlagKey[] = [
  "area_name_search_enabled",
  "location_search_enabled",
  "cook_service_areas_enabled",
  "discover_meal_switch_enabled",
  "discover_filters_enabled",
  "delivery_note_enabled",
  "address_edit_enabled",
  "pay_again_enabled",
  "cook_leave_enabled",
  "cook_capacity_plan_enabled",
  "cook_earnings_enabled",
  "cook_payout_self_service_enabled",
  "cook_new_order_alerts_enabled",
  "cook_print_sheet_enabled",
  "tamil_dish_suggest_enabled",
  "wa_tamil_commands_enabled",
];

describe("release toggles: new features stay hidden while their flag is off", () => {
  const db = createDb();
  const app = buildApp(db);
  let before_: Record<string, boolean> = {};
  let cook: { authorization: string };
  const date = addDaysISO(serviceDateISO(), 1);

  before(async () => {
    await app.ready();
    before_ = { ...(await getFeatureFlags(db)) };
    for (const key of RELEASE_TOGGLES) await setFeatureFlag(db, { key, enabled: false, actor: "test" });
    cook = (await loginCook(app, SLUG)).headers;
    await app.inject({ method: "PATCH", url: `/cooks/${SLUG}/meal-settings/LUNCH`, headers: cook, payload: OPEN_LUNCH_MEAL_SETTINGS });
  });

  after(async () => {
    for (const key of RELEASE_TOGGLES) await setFeatureFlag(db, { key, enabled: before_[key] === true, actor: "test" });
    await app.close();
    await closeDb(db);
  });

  it("all release toggles default to off", async () => {
    const { FEATURE_FLAG_DEFS } = await import("@localmeals/domain");
    for (const key of RELEASE_TOGGLES) {
      assert.equal(FEATURE_FLAG_DEFS.find((d) => d.key === key)?.defaultEnabled, false, key);
    }
  });

  it("search: PIN works; area names, near-me and breakfast/dinner are refused", async () => {
    const get = (url: string) => app.inject({ method: "GET", url });
    assert.equal((await get("/kitchens?pin=600119")).statusCode, 200);
    assert.equal((await get("/areas?q=medavakkam")).statusCode, 403);
    assert.equal((await get("/areas/nearest?lat=12.9&lng=80.2")).statusCode, 403);
    assert.equal((await get("/kitchens?lat=12.905&lng=80.23")).statusCode, 403);
    assert.equal((await get("/kitchens?pin=600119&meal=DINNER")).statusCode, 403);
  });

  it("served areas don't list a kitchen outside its own PIN", async () => {
    const csk = (await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.slugHandle, SLUG) }))!;
    await db.update(cookProfiles).set({ serviceAreas: [{ name: "Medavakkam", pinCode: "600100" }] }).where(eq(cookProfiles.id, csk.id));
    try {
      const { soloKitchenSlug } = await import("./soloKitchen.js");
      if (!soloKitchenSlug()) {
        const list = (await app.inject({ method: "GET", url: "/kitchens?pin=600100" })).json() as Array<{ slugHandle: string }>;
        assert.ok(!list.some((k) => k.slugHandle === SLUG));
      }
      const put = await app.inject({
        method: "PUT",
        url: `/cooks/${SLUG}/location`,
        headers: cook,
        payload: { serviceAreas: "Medavakkam" },
      });
      assert.equal(put.statusCode, 403, put.body);
    } finally {
      await db.update(cookProfiles).set({ serviceAreas: csk.serviceAreas }).where(eq(cookProfiles.id, csk.id));
    }
  });

  it("cook desk endpoints for leave, plate limits, earnings and payout are closed", async () => {
    const call = (method: "GET" | "PUT", path: string, payload?: object) =>
      app.inject({ method, url: `/cooks/${SLUG}/${path}`, headers: cook, ...(payload ? { payload } : {}) });
    assert.equal((await call("PUT", "leave", { from: date, to: date })).statusCode, 403);
    assert.equal((await call("GET", "capacity")).statusCode, 403);
    assert.equal((await call("PUT", "capacity", { serviceDate: date, scope: "DAY", maxPlates: 5 })).statusCode, 403);
    assert.equal((await call("GET", "earnings")).statusCode, 403);
    assert.equal((await call("GET", "payout-details")).statusCode, 403);
  });

  it("customer: delivery note is not stored; saved addresses can't be removed", async () => {
    const menu = await app.inject({ method: "GET", url: `/kitchens/${SLUG}/menu?date=${date}` });
    const menuItemId = menu.json().menus?.[0]?.id;
    assert.ok(menuItemId, menu.body);
    const { mobile, addressId, headers } = await customerWithAddress(app);
    const order = await app.inject({
      method: "POST",
      url: "/orders",
      headers,
      payload: { customerMobile: mobile, cookSlug: SLUG, menuItemId, qty: 1, spice: "NORMAL", addressId, serviceDate: date, deliveryNote: "Blue gate" },
    });
    assert.ok(order.statusCode < 300, order.body);
    const row = await db.query.orders.findFirst({ where: (t, { eq: e }) => e(t.publicId, order.json().publicId) });
    assert.equal(row?.deliveryNote, null);
    const del = await app.inject({ method: "DELETE", url: `/me/addresses/${addressId}`, headers });
    assert.equal(del.statusCode, 403, del.body);
    const patch = await app.inject({
      method: "PATCH",
      url: `/me/addresses/${addressId}`,
      headers,
      payload: { line1: "Should stay blocked" },
    });
    assert.equal(patch.statusCode, 403, patch.body);
  });

  it("no Tamil name is invented for an English dish", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/cooks/${SLUG}/menu`,
      headers: cook,
      payload: { itemName: "Lemon Rice", pricePaise: 6000, serviceDate: addDaysISO(serviceDateISO(), 3), mealType: "LUNCH", saveToLibrary: false },
    });
    assert.equal(res.statusCode, 201, res.body);
    try {
      assert.equal(res.json().itemNameTa ?? null, null);
    } finally {
      await db.delete(dailyMenus).where(eq(dailyMenus.id, res.json().id));
    }
  });

  it("WhatsApp: asks for a PIN, ignores area names and Tamil command words", async () => {
    const from = testMobile("93").replace("+", "");
    const post = async (text: string) => {
      const res = await app.inject({ method: "POST", url: "/webhooks/whatsapp", payload: { from, text, locale: "en" } });
      assert.equal(res.statusCode, 200, res.body);
      return res.json() as { intent?: string; replies?: Array<{ body?: string }> };
    };
    const byName = await post("Area Medavakkam");
    const ask = byName.replies?.map((r) => r.body ?? "").join("\n") ?? "";
    assert.match(ask, /6-digit PIN/);
    assert.doesNotMatch(ask, /area name|share your location/i);
    await post("Area 600119");
    const cancel = await post("ரத்து");
    assert.notEqual(cancel.intent, "CANCEL");
  });
});
