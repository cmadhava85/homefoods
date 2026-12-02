/**
 * Admin-editable JWT / lm_session lifetimes by role.
 */
import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, createDb } from "@localmeals/db";
import { buildApp } from "./app.js";
import { loginAdmin, testMobile } from "./testHelpers.js";
import {
  getSessionPolicy,
  setSessionPolicy,
  clearPlatformPricingCache,
} from "./services/platformSettings.js";
import { verifyOtp } from "./services/auth.js";

process.env.MOCK_AUTH = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.ADMIN_MOBILES = "+919900000001";
process.env.AUTH_SECRET = "localmeals-dev-auth-secret";

describe("admin session policy", () => {
  const db = createDb();
  const app = buildApp(db);
  let adminHeaders: { authorization: string };
  let original: Awaited<ReturnType<typeof getSessionPolicy>>;

  before(async () => {
    await app.ready();
    clearPlatformPricingCache();
    original = await getSessionPolicy(db);
    adminHeaders = (await loginAdmin(app)).headers;
  });

  after(async () => {
    await setSessionPolicy(db, { ...original, actor: "test" });
    clearPlatformPricingCache();
    await app.close();
    await closeDb(db);
  });

  it("GET/PATCH /admin/session-policy updates lifetimes used on new OTP sessions", async () => {
    const got = await app.inject({
      method: "GET",
      url: "/admin/session-policy",
      headers: adminHeaders,
    });
    assert.equal(got.statusCode, 200, got.body);
    assert.ok(got.json().customerHours >= 1);
    assert.ok(got.json().maxHours >= got.json().minHours);

    const patched = await app.inject({
      method: "PATCH",
      url: "/admin/session-policy",
      headers: adminHeaders,
      payload: { customerHours: 2, cookHours: 4, adminHours: 3 },
    });
    assert.equal(patched.statusCode, 200, patched.body);
    assert.equal(patched.json().customerHours, 2);
    assert.equal(patched.json().cookHours, 4);
    assert.equal(patched.json().adminHours, 3);

    const mobile = testMobile("61");
    const session = await verifyOtp(db, { mobile, role: "CUSTOMER", code: "123456" });
    assert.equal(session.expiresInSec, 2 * 60 * 60);

    const cookSession = await verifyOtp(db, {
      mobile: "+919876543210",
      role: "COOK",
      code: "123456",
    });
    assert.equal(cookSession.expiresInSec, 4 * 60 * 60);
  });

  it("rejects out-of-range hours", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: "/admin/session-policy",
      headers: adminHeaders,
      payload: { customerHours: 999 },
    });
    assert.equal(res.statusCode, 400, res.body);
  });
});
