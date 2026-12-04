import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "./app.js";
import { closeDb, cookMealSettings, cookProfiles, createDb, localities } from "@localmeals/db";
import { and, eq, inArray, like } from "drizzle-orm";
import { clearRateLimitBuckets, enableFeatureFlags, loginAdmin, loginCook } from "./testHelpers.js";
import { normalizeAreaName } from "@localmeals/domain";

process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.MOCK_AUTH = "true";

const CSK = "csk-homemade-delights";
// Seeded CSK kitchen sits at 12.901, 80.227 (PIN 600119).
const NEAR_CSK = { lat: 12.905, lng: 80.23 };
const FAR = { lat: 13.09, lng: 80.28 };

describe("area search + nearby kitchens", () => {
  const db = createDb();
  const app = buildApp(db);
  const mobile = `+9196${String(Date.now()).slice(-8)}`;
  let cookId = "";
  let cskCoords: {
    lat: string | null;
    lng: string | null;
    areaName: string | null;
    serviceAreas: Array<{ name: string | null; pinCode: string }>;
  } | null = null;

  let restoreFlags: () => Promise<void> = async () => {};

  before(async () => {
    await app.ready();
    restoreFlags = await enableFeatureFlags(db, ["area_name_search_enabled", "location_search_enabled", "discover_meal_switch_enabled", "cook_service_areas_enabled"]);
    await db.delete(localities).where(like(localities.nameKey, "lmtest%"));
    await db.insert(localities).values([
      { name: "Lmtest Nagar", nameKey: normalizeAreaName("Lmtest Nagar"), pinCode: "600119", lat: "12.9000000", lng: "80.2300000" },
      { name: "Lmtest Colony", nameKey: normalizeAreaName("Lmtest Colony"), pinCode: "600119" },
      { name: "Lmtest Faraway", nameKey: normalizeAreaName("Lmtest Faraway"), pinCode: "625001", lat: "9.9244470", lng: "78.1132070" },
    ]);
    const csk = await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.slugHandle, CSK) });
    cskCoords = { lat: csk!.lat, lng: csk!.lng, areaName: csk!.areaName, serviceAreas: csk!.serviceAreas };
  });

  after(async () => {
    await db.delete(localities).where(like(localities.nameKey, "lmtest%"));
    if (cookId) await db.delete(cookProfiles).where(eq(cookProfiles.id, cookId));
    if (cskCoords) await db.update(cookProfiles).set(cskCoords).where(eq(cookProfiles.slugHandle, CSK));
    await app.close();
    await restoreFlags();
    await closeDb(db);
  });

  it("finds areas by partial name, exact match first, filling missing coords from the PIN", async () => {
    const res = await app.inject({ method: "GET", url: "/areas?q=lm%20test" });
    assert.equal(res.statusCode, 200, res.body);
    const areas = res.json().areas as Array<{ name: string; pinCode: string; lat: number | null }>;
    assert.deepEqual(areas.map((a) => a.name), ["Lmtest Colony", "Lmtest Faraway", "Lmtest Nagar"]);
    assert.ok(areas[0]!.lat != null, "colony has no coords of its own → PIN centre");

    const exact = await app.inject({ method: "GET", url: "/areas?q=Lmtest%20Nagar" });
    assert.equal(exact.json().areas[0].name, "Lmtest Nagar");
    assert.equal((await app.inject({ method: "GET", url: "/areas?q=z" })).json().areas.length, 0);
    assert.equal((await app.inject({ method: "GET", url: "/areas" })).statusCode, 400);
  });

  it("resolves a device location to the nearest area", async () => {
    const near = await app.inject({ method: "GET", url: "/areas/nearest?lat=12.9001&lng=80.2301" });
    assert.equal(near.statusCode, 200, near.body);
    assert.equal(near.json().area.name, "Lmtest Nagar");
    const none = await app.inject({ method: "GET", url: "/areas/nearest?lat=28.6&lng=77.2" });
    assert.equal(none.json().area, null);
  });

  it("lists kitchens by distance, with coarse distance only", async () => {
    const near = await app.inject({
      method: "GET",
      url: `/kitchens?lat=${NEAR_CSK.lat}&lng=${NEAR_CSK.lng}&pin=600119`,
    });
    assert.equal(near.statusCode, 200, near.body);
    const csk = near.json().find((k: { slugHandle: string }) => k.slugHandle === CSK);
    assert.ok(csk, "CSK within 5 km");
    assert.equal(csk.distanceKm % 0.5, 0);
    assert.equal(csk.lat, "12.90", "public coords are ~1 km precision");

    const far = await app.inject({ method: "GET", url: `/kitchens?lat=${FAR.lat}&lng=${FAR.lng}&pin=600001` });
    assert.equal(far.json().some((k: { slugHandle: string }) => k.slugHandle === CSK), false);

    const half = await app.inject({ method: "GET", url: "/kitchens?lat=12.9" });
    assert.equal(half.statusCode, 400);
  });

  it("lists kitchens per meal; breakfast/dinner only for kitchens offering it", async () => {
    const dinner = await app.inject({ method: "GET", url: "/kitchens?pin=600119&meal=dinner" });
    assert.equal(dinner.statusCode, 200, dinner.body);
    for (const k of dinner.json()) assert.equal(k.mealType, "DINNER");
    assert.equal((await app.inject({ method: "GET", url: "/kitchens?meal=brunch" })).statusCode, 400);

    const csk = await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.slugHandle, CSK) });
    const prev = await db.query.cookMealSettings.findFirst({
      where: (t, { eq: e, and: a }) => a(e(t.cookId, csk!.id), e(t.mealType, "BREAKFAST")),
    });
    await db
      .insert(cookMealSettings)
      .values({
        cookId: csk!.id,
        mealType: "BREAKFAST",
        enabled: false,
        cutoffHour: 6,
        deliveryStartHour: 8,
        deliveryEndHour: 9,
      })
      .onConflictDoUpdate({ target: [cookMealSettings.cookId, cookMealSettings.mealType], set: { enabled: false } });
    try {
      const breakfast = await app.inject({ method: "GET", url: "/kitchens?pin=600119&meal=BREAKFAST" });
      assert.equal(breakfast.json().some((k: { slugHandle: string }) => k.slugHandle === CSK), false);
      const lunch = await app.inject({ method: "GET", url: "/kitchens?pin=600119" });
      assert.equal(lunch.json().find((k: { slugHandle: string }) => k.slugHandle === CSK)?.mealType, "LUNCH");
    } finally {
      if (prev) {
        await db.update(cookMealSettings).set({ enabled: prev.enabled }).where(eq(cookMealSettings.id, prev.id));
      } else {
        await db.delete(cookMealSettings).where(
          and(eq(cookMealSettings.cookId, csk!.id), eq(cookMealSettings.mealType, "BREAKFAST")),
        );
      }
    }
  });

  it("falls back to PIN for kitchens without a location", async () => {
    await db.update(cookProfiles).set({ lat: null, lng: null }).where(eq(cookProfiles.slugHandle, CSK));
    const samePin = await app.inject({ method: "GET", url: `/kitchens?lat=${FAR.lat}&lng=${FAR.lng}&pin=600119` });
    const csk = samePin.json().find((k: { slugHandle: string }) => k.slugHandle === CSK);
    assert.ok(csk);
    assert.equal(csk.distanceKm, null);
    const otherPin = await app.inject({ method: "GET", url: `/kitchens?lat=${FAR.lat}&lng=${FAR.lng}&pin=600001` });
    assert.equal(otherPin.json().some((k: { slugHandle: string }) => k.slugHandle === CSK), false);
    await db.update(cookProfiles).set(cskCoords!).where(eq(cookProfiles.slugHandle, CSK));
  });

  it("cook desk sets kitchen location; rejects one far from the PIN", async () => {
    const { headers } = await loginCook(app, CSK);
    const bad = await app.inject({
      method: "PUT",
      url: `/cooks/${CSK}/location`,
      headers,
      payload: { lat: 11.0, lng: 77.0 },
    });
    assert.equal(bad.statusCode, 400, bad.body);
    const ok = await app.inject({
      method: "PUT",
      url: `/cooks/${CSK}/location`,
      headers,
      payload: { lat: 12.9012, lng: 80.2268, areaName: "Lmtest Gardens" },
    });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.deepEqual(ok.json(), { pinCode: "600119", areaName: "Lmtest Gardens", hasLocation: true, serviceAreas: [] });
    const area = await db.query.localities.findFirst({ where: (t, { eq: e }) => e(t.nameKey, normalizeAreaName("Lmtest Gardens")) });
    assert.equal(area?.source, "COOK");
    assert.equal(area?.lat, "12.9000000", "cook-added area centre is coarse");
    const anon = await app.inject({ method: "GET", url: `/cooks/${CSK}/location` });
    assert.ok(anon.statusCode === 401 || anon.statusCode === 403);
  });

  it("enrollment stores area + location; approval makes the area searchable", async () => {
    await clearRateLimitBuckets();
    const res = await app.inject({
      method: "POST",
      url: "/cooks/apply",
      payload: {
        mobile,
        kitchenName: "Lmtest Amma Kitchen",
        pinCode: "600119",
        fssaiNumber: "12345678901234",
        payoutUpiId: "amma@upi",
        areaName: "  Lmtest   Puram ",
        lat: 12.899,
        lng: 80.229,
        serviceAreas: "Lmtest Nagar, Lmtest Veedu 600119",
        acceptedKitchenStandards: true,
      },
    });
    assert.equal(res.statusCode, 200, res.body);
    cookId = res.json().id;
    const row = await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.id, cookId) });
    assert.equal(row?.areaName, "Lmtest Puram");
    assert.equal(row?.lat, "12.8990000");
    assert.deepEqual(row?.serviceAreas, [
      { name: "Lmtest Nagar", pinCode: "600119" },
      { name: "Lmtest Veedu", pinCode: "600119" },
    ]);

    const before = await app.inject({ method: "GET", url: "/areas?q=lmtestpuram" });
    assert.equal(before.json().areas.length, 0, "not searchable until LIVE");

    const { headers } = await loginAdmin(app);
    const approve = await app.inject({
      method: "POST",
      url: `/admin/cooks/${cookId}/approve`,
      headers,
      payload: { fssaiChecked: true },
    });
    assert.equal(approve.statusCode, 200, approve.body);
    const found = await app.inject({ method: "GET", url: "/areas?q=lmtest%20puram" });
    assert.equal(found.json().areas[0]?.pinCode, "600119");
  });

  it("cook lists served areas: names resolve to PINs and those customers find the kitchen", async () => {
    const { headers } = await loginCook(app, CSK);
    const needPin = await app.inject({
      method: "PUT",
      url: `/cooks/${CSK}/location`,
      headers,
      payload: { serviceAreas: "Lmtest Nagar, Lmtest Unknownpuram" },
    });
    assert.equal(needPin.statusCode, 400, needPin.body);
    assert.match(needPin.json().error, /Add the PIN for: Lmtest Unknownpuram/);

    const tooFar = await app.inject({
      method: "PUT",
      url: `/cooks/${CSK}/location`,
      headers,
      payload: { serviceAreas: "Lmtest Faraway" },
    });
    assert.equal(tooFar.statusCode, 400, tooFar.body);

    const unknownPin = await app.inject({
      method: "PUT",
      url: `/cooks/${CSK}/location`,
      headers,
      payload: { serviceAreas: "Nowhere 909090" },
    });
    assert.equal(unknownPin.statusCode, 400, unknownPin.body);
    assert.match(unknownPin.json().error, /area directory|PIN 909090/i);

    const ok = await app.inject({
      method: "PUT",
      url: `/cooks/${CSK}/location`,
      headers,
      payload: { serviceAreas: "lmtest nagar, Lmtest Kudil 600100, 600100" },
    });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.deepEqual(ok.json().serviceAreas, [
      { name: "Lmtest Nagar", pinCode: "600119" },
      { name: "Lmtest Kudil", pinCode: "600100" },
      { name: null, pinCode: "600100" },
    ]);
    const menu = await app.inject({ method: "GET", url: `/kitchens/${CSK}/menu` });
    assert.equal(menu.json().cook.servedAreas.length, 3, "served areas are public");
    const kudil = await app.inject({ method: "GET", url: "/areas?q=lmtest%20kudil" });
    assert.equal(kudil.json().areas[0]?.pinCode, "600100", "LIVE kitchen's new served name is searchable");

    // Customer in 600100 far outside the 5 km radius still sees the kitchen by served PIN.
    const served = await app.inject({ method: "GET", url: `/kitchens?pin=600100&lat=${FAR.lat}&lng=${FAR.lng}` });
    assert.ok(served.json().some((k: { slugHandle: string }) => k.slugHandle === CSK));
    const pinOnly = await app.inject({ method: "GET", url: "/kitchens?pin=600100" });
    assert.ok(pinOnly.json().some((k: { slugHandle: string }) => k.slugHandle === CSK));

    const cleared = await app.inject({
      method: "PUT",
      url: `/cooks/${CSK}/location`,
      headers,
      payload: { serviceAreas: "" },
    });
    assert.deepEqual(cleared.json().serviceAreas, []);
    // Solo launch lists the one kitchen for every PIN; skip the "gone" check there.
    const { soloKitchenSlug } = await import("./soloKitchen.js");
    if (!soloKitchenSlug()) {
      const gone = await app.inject({ method: "GET", url: "/kitchens?pin=600100" });
      assert.equal(gone.json().some((k: { slugHandle: string }) => k.slugHandle === CSK), false);
    }
  });

  it("ops add a missing neighbourhood name and customers find it", async () => {
    const { headers } = await loginAdmin(app);
    const add = (payload: object) => app.inject({ method: "POST", url: "/admin/areas", headers, payload });
    assert.equal((await app.inject({ method: "POST", url: "/admin/areas", payload: { name: "Lmtest Ops", pinCode: "600119" } })).statusCode, 401);
    assert.equal((await add({ name: "Lmtest Ops", pinCode: "999999" })).statusCode, 400, "unknown PIN");
    const first = await add({ name: "  Lmtest   Ops ", pinCode: "600119" });
    assert.equal(first.statusCode, 200, first.body);
    assert.deepEqual(first.json(), { name: "Lmtest Ops", pinCode: "600119", added: true });
    assert.equal((await add({ name: "lmtest ops", pinCode: "600119" })).json().added, false);
    const found = await app.inject({ method: "GET", url: "/areas?q=lmtest%20ops" });
    assert.equal(found.json().areas[0]?.pinCode, "600119");
  });

  it("rejects enrollment with a location far from the PIN", async () => {
    await clearRateLimitBuckets();
    const res = await app.inject({
      method: "POST",
      url: "/cooks/apply",
      payload: {
        mobile: `+9195${String(Date.now()).slice(-8)}`,
        kitchenName: "Lmtest Far Kitchen",
        pinCode: "600119",
        payoutUpiId: "far@upi",
        lat: 11.0,
        lng: 77.0,
        acceptedKitchenStandards: true,
      },
    });
    assert.equal(res.statusCode, 400, res.body);
    await db.delete(cookProfiles).where(inArray(cookProfiles.kitchenName, ["Lmtest Far Kitchen"]));
  });
});
