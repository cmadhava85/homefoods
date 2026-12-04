import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { adCampaigns, closeDb, cookProfiles, createDb } from "@localmeals/db";
import { addDaysISO, serviceDateISO } from "@localmeals/domain";
import { buildApp } from "./app.js";
import { setFeatureFlag, getFeatureFlags } from "./services/featureFlags.js";
import { enableFeatureFlags, loginCook, OPEN_LUNCH_MEAL_SETTINGS } from "./testHelpers.js";

const SLUG = "csk-homemade-delights";

describe("ads safeguards: only an open kitchen can be sponsored", () => {
  const db = createDb();
  const app = buildApp(db);
  let campaignId = 0;
  let adsWasOn = false;
  let headers: { authorization: string };
  let restoreFlags: () => Promise<void> = async () => {};

  before(async () => {
    await app.ready();
    restoreFlags = await enableFeatureFlags(db, ["cook_leave_enabled", "cook_intake_pause_enabled"]);
    headers = (await loginCook(app, SLUG)).headers;
    await app.inject({ method: "PATCH", url: `/cooks/${SLUG}/meal-settings/LUNCH`, headers, payload: OPEN_LUNCH_MEAL_SETTINGS });
    await db
      .update(cookProfiles)
      .set({ leaveFrom: null, leaveTo: null, intakePausedDate: null })
      .where(eq(cookProfiles.slugHandle, SLUG));
    adsWasOn = Boolean((await getFeatureFlags(db)).ads_enabled);
    await setFeatureFlag(db, { key: "ads_enabled", enabled: true, actor: "test" });
    const cook = (await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.slugHandle, SLUG) }))!;
    const [row] = await db
      .insert(adCampaigns)
      .values({ type: "KITCHEN_BOOST", status: "ACTIVE", pinCode: cook.pinCode, cookId: cook.id, title: "Test boost" })
      .returning();
    campaignId = row!.id;
  });

  after(async () => {
    await db.delete(adCampaigns).where(eq(adCampaigns.id, campaignId));
    await db
      .update(cookProfiles)
      .set({ leaveFrom: null, leaveTo: null, intakePausedDate: null })
      .where(eq(cookProfiles.slugHandle, SLUG));
    await setFeatureFlag(db, { key: "ads_enabled", enabled: adsWasOn, actor: "test" });
    await restoreFlags();
    await app.close();
    await closeDb(db);
  });

  const csk = async () => {
    const res = await app.inject({ method: "GET", url: "/kitchens?pin=600119" });
    const list = (Array.isArray(res.json()) ? res.json() : res.json().kitchens) as Array<{
      slugHandle: string;
      sponsored: boolean;
      orderingOpen?: boolean;
    }>;
    return { kitchen: list.find((k) => k.slugHandle === SLUG)!, sponsoredCount: list.filter((k) => k.sponsored).length };
  };

  it("open boosted kitchen is sponsored; on leave it isn't; never more than one slot", async () => {
    const open = await csk();
    assert.equal(open.kitchen.sponsored, true);
    assert.ok(open.sponsoredCount <= 1);

    const today = serviceDateISO();
    await app.inject({ method: "PUT", url: `/cooks/${SLUG}/leave`, headers, payload: { from: today, to: addDaysISO(today, 7) } });
    const closed = await csk();
    assert.equal(closed.kitchen.sponsored, false);

    await app.inject({ method: "PUT", url: `/cooks/${SLUG}/leave`, headers, payload: { from: null, to: null } });
    await db.update(cookProfiles).set({ intakePausedDate: today }).where(eq(cookProfiles.slugHandle, SLUG));
    const paused = await csk();
    assert.equal(paused.kitchen.orderingOpen, false);
    assert.equal(paused.kitchen.sponsored, false);
  });
});
