import "dotenv/config";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { closeDb, createDb } from "@localmeals/db";
import { buildApp } from "./app.js";
import { loginAdmin, loginCustomer, testMobile } from "./testHelpers.js";
import { setFeatureFlag } from "./services/featureFlags.js";
import { AdminAdUpsertBody } from "./plugins/adminRoutes.contract.js";
import { RepeatPlanBody } from "./plugins/growthRoutes.contract.js";
import { IdParam, IsoDate, PinCode } from "./openapi/shared.js";

process.env.MOCK_AUTH = "true";
process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";

describe("request input validation", () => {
  const db = createDb();
  const app = buildApp(db);
  let adminHeaders: { authorization: string };
  let customerHeaders: { authorization: string };

  before(async () => {
    await app.ready();
    adminHeaders = (await loginAdmin(app)).headers;
    customerHeaders = (await loginCustomer(app, testMobile("62"))).headers;
    await setFeatureFlag(db, { key: "child_pays_enabled", enabled: true, actor: "test" });
  });

  after(async () => {
    await setFeatureFlag(db, { key: "child_pays_enabled", enabled: false, actor: "test" });
    await app.close();
    await closeDb(db);
  });

  it("rejects impossible dates, malformed PINs, and out-of-range numeric IDs", () => {
    assert.equal(IsoDate.safeParse("2028-02-29").success, true);
    for (const date of ["2027-02-29", "2027-02-30", "2026-04-31"]) {
      assert.equal(IsoDate.safeParse(date).success, false, date);
    }
    assert.equal(PinCode.safeParse("600119").success, true);
    assert.equal(PinCode.safeParse("6001199").success, false);
    assert.equal(PinCode.safeParse("60011a").success, false);
    assert.equal(IdParam.safeParse("2147483647").success, true);
    assert.equal(IdParam.safeParse("2147483648").success, false);
    assert.equal(IdParam.safeParse("0").success, false);
  });

  it("rejects out-of-range repeat quantities and invalid ad date ranges", () => {
    for (const qty of [0, 11, 50]) {
      assert.equal(RepeatPlanBody.safeParse({ cookSlug: "sample-kitchen", daysOfWeek: [1], qty }).success, false);
    }
    const ad = {
      type: "EXTERNAL",
      status: "DRAFT",
      pinCode: "600119",
      title: "Lunch",
      startsAt: "2026-12-03T10:00:00.000Z",
      endsAt: "2026-12-03T09:00:00.000Z",
    };
    assert.equal(AdminAdUpsertBody.safeParse(ad).success, false);
    assert.equal(AdminAdUpsertBody.safeParse({ ...ad, title: "   " }).success, false);
  });

  it("rejects non-Indian family mobiles and accepts a valid leading-zero form", async () => {
    const invalid = await app.inject({
      method: "POST",
      url: "/family/links",
      headers: customerHeaders,
      payload: { payerMobile: "12345678" },
    });
    assert.equal(invalid.statusCode, 400, invalid.body);

    const mobile = `+916${String(Date.now()).slice(-9)}`;
    const valid = await app.inject({
      method: "POST",
      url: "/family/links",
      headers: customerHeaders,
      payload: { payerMobile: `0${mobile.slice(3)}` },
    });
    assert.equal(valid.statusCode, 201, valid.body);
    assert.equal(valid.json().payerMobile, mobile);
  });

  it("rejects blank catering payment and payout references before looking up bookings", async () => {
    const payment = await app.inject({
      method: "POST",
      url: "/admin/catering/bookings/CAT-12345/manual-payment",
      headers: adminHeaders,
      payload: { reference: "   " },
    });
    assert.equal(payment.statusCode, 400, payment.body);

    const payout = await app.inject({
      method: "POST",
      url: "/admin/catering/bookings/CAT-12345/cook-paid",
      headers: adminHeaders,
      payload: { utr: "    " },
    });
    assert.equal(payout.statusCode, 400, payout.body);
  });
});
