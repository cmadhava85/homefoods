import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "./app.js";
import { closeDb, cookProfiles, createDb, localities } from "@localmeals/db";
import { eq, like } from "drizzle-orm";
import { enableFeatureFlags, loginAdmin, loginCustomer, testMobile } from "./testHelpers.js";

process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.MOCK_AUTH = "true";

describe("cook enrollment", () => {
  const db = createDb();
  const app = buildApp(db);
  // Exactly +91 + 10 digits (testMobile prefixes can overrun length)
  const mobile = `+9198${String(Date.now()).slice(-8)}`;
  let cookId = "";

  let restoreFlags: () => Promise<void> = async () => {};

  before(async () => {
    await app.ready();
    restoreFlags = await enableFeatureFlags(db, ["cook_service_areas_enabled"]);
  });

  after(async () => {
    if (cookId) {
      await db.delete(cookProfiles).where(eq(cookProfiles.id, cookId));
    }
    await db.delete(localities).where(like(localities.nameKey, "opsfix%"));
    await app.close();
    await restoreFlags();
    await closeDb(db);
  });

  it("rejects apply without payout", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/cooks/apply",
      payload: {
        mobile,
        kitchenName: "Test Kitchen",
        pinCode: "600119",
        acceptedKitchenStandards: true,
      },
    });
    assert.ok(res.statusCode >= 400);
  });

  it("rejects apply without standards acceptance", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/cooks/apply",
      payload: {
        mobile: `+9197${String(Date.now()).slice(-8)}`,
        kitchenName: "No Accept Kitchen",
        pinCode: "600119",
        payoutUpiId: "x@upi",
      },
    });
    assert.ok(res.statusCode >= 400);
  });

  it("creates DRAFT when FSSAI omitted", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/cooks/apply",
      payload: {
        mobile,
        kitchenName: "Smoke Enroll Kitchen",
        pinCode: "600119",
        payoutUpiId: "enroll@upi",
        acceptedKitchenStandards: true,
      },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().ok, true);
    assert.equal(res.json().onboardingStatus, "DRAFT");
    const row = await db.query.cookProfiles.findFirst({
      where: (t, { eq: e }) => e(t.mobileNumber, mobile),
    });
    assert.ok(row);
    cookId = row!.id;
    assert.equal(row!.isActive, false);
    assert.equal(row!.fssaiNumber, null);
  });

  it("admin approve LIVE requires FSSAI first", async () => {
    const adminMobile = "+919900000001";
    const otp = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { mobile: adminMobile, role: "ADMIN" },
    });
    const code = otp.json().mockCode ?? "123456";
    const ver = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { mobile: adminMobile, role: "ADMIN", code },
    });
    const headers = { authorization: `Bearer ${ver.json().token}` };

    const blocked = await app.inject({
      method: "POST",
      url: `/admin/cooks/${cookId}/approve`,
      headers,
      payload: {},
    });
    assert.ok(blocked.statusCode >= 400, blocked.body);

    await db
      .update(cookProfiles)
      .set({ fssaiNumber: "12345678901234", onboardingStatus: "DOCS_SUBMITTED" })
      .where(eq(cookProfiles.id, cookId));

    const unchecked = await app.inject({
      method: "POST",
      url: `/admin/cooks/${cookId}/approve`,
      headers,
      payload: {},
    });
    assert.equal(unchecked.statusCode, 400, unchecked.body);

    const res = await app.inject({
      method: "POST",
      url: `/admin/cooks/${cookId}/approve`,
      headers,
      payload: { fssaiChecked: true },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().onboardingStatus, "LIVE");
    assert.equal(res.json().isActive, true);
    assert.ok(res.json().fssaiVerifiedAt);
  });

  it("duplicate mobile is rejected", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/cooks/apply",
      payload: {
        mobile,
        kitchenName: "Another Name",
        pinCode: "600119",
        fssaiNumber: "12345678901234",
        payoutUpiId: "x@upi",
        acceptedKitchenStandards: true,
      },
    });
    assert.ok(res.statusCode >= 400);
  });

  it("customer session not required for apply", async () => {
    const { mobile: cust } = await loginCustomer(app, testMobile("82"));
    assert.ok(cust);
  });

  it("ops can suspend / reinstate a LIVE kitchen, and it leaves customer listings", async () => {
    const { headers } = await loginAdmin(app);
    const status = (action: string, reason = "Ops test reason") =>
      app.inject({ method: "POST", url: `/admin/cooks/${cookId}/status`, headers, payload: { action, reason } });

    assert.equal((await status("SUSPEND", "x")).statusCode, 400, "reason required");
    assert.equal((await status("REJECT")).statusCode, 409, "LIVE kitchens are suspended, not rejected");

    const suspended = await status("SUSPEND");
    assert.equal(suspended.statusCode, 200, suspended.body);
    assert.equal(suspended.json().isActive, false);
    const hidden = await app.inject({ method: "GET", url: "/kitchens?pin=600119" });
    assert.equal(hidden.json().some((k: { id: string }) => k.id === cookId), false);

    const reinstated = await status("REINSTATE");
    assert.equal(reinstated.statusCode, 200, reinstated.body);
    assert.equal(reinstated.json().isActive, true);

    const log = await db.query.adminActionLog.findMany({
      where: (t, { eq: e, and: a }) => a(e(t.entityId, cookId), e(t.entityType, "cook")),
    });
    const actions = log.map((l) => l.action);
    assert.ok(actions.includes("COOK_SUSPEND") && actions.includes("COOK_REINSTATE"), actions.join(","));
  });

  it("ops can reject and reopen an application", async () => {
    const other = `+9193${String(Date.now()).slice(-8)}`;
    const applied = await app.inject({
      method: "POST",
      url: "/cooks/apply",
      payload: { mobile: other, kitchenName: "Reject Me Kitchen", pinCode: "600119", payoutUpiId: "r@upi", acceptedKitchenStandards: true },
    });
    assert.equal(applied.statusCode, 200, applied.body);
    const id = applied.json().id as string;
    const { headers } = await loginAdmin(app);
    try {
      const rejected = await app.inject({
        method: "POST",
        url: `/admin/cooks/${id}/status`,
        headers,
        payload: { action: "REJECT", reason: "FSSAI number not found" },
      });
      assert.equal(rejected.json().onboardingStatus, "REJECTED");
      const approve = await app.inject({ method: "POST", url: `/admin/cooks/${id}/approve`, headers, payload: {} });
      assert.match(approve.json().error, /Reopen first/);
      const reopened = await app.inject({
        method: "POST",
        url: `/admin/cooks/${id}/status`,
        headers,
        payload: { action: "REOPEN", reason: "Cook sent the right FSSAI" },
      });
      assert.equal(reopened.json().onboardingStatus, "DRAFT");
    } finally {
      await db.delete(cookProfiles).where(eq(cookProfiles.id, id));
    }
  });

  it("ops can correct kitchen name, PIN and areas (audited)", async () => {
    const { headers } = await loginAdmin(app);
    const res = await app.inject({
      method: "PATCH",
      url: `/admin/cooks/${cookId}`,
      headers,
      payload: { kitchenName: "Smoke Enroll Kitchen Fixed", areaName: "Opsfix Nagar", serviceAreas: "600100", reason: "Cook called with corrections" },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().kitchenName, "Smoke Enroll Kitchen Fixed");
    assert.equal(res.json().areaName, "Opsfix Nagar");
    assert.deepEqual(res.json().serviceAreas, [{ name: null, pinCode: "600100" }]);
    const log = await db.query.adminActionLog.findFirst({
      where: (t, { eq: e, and: a }) => a(e(t.entityId, cookId), e(t.action, "COOK_PROFILE_EDIT")),
    });
    assert.equal((log?.payload as { before: { kitchenName: string } }).before.kitchenName, "Smoke Enroll Kitchen");
    const noReason = await app.inject({ method: "PATCH", url: `/admin/cooks/${cookId}`, headers, payload: { kitchenName: "X Kitchen" } });
    assert.equal(noReason.statusCode, 400);
  });

  it("pending applicant sending Status on WhatsApp gets their checklist", async () => {
    const applicant = `+9192${String(Date.now()).slice(-8)}`;
    const applied = await app.inject({
      method: "POST",
      url: "/cooks/apply",
      payload: { mobile: applicant, kitchenName: "Status Check Kitchen", pinCode: "600119", payoutUpiId: "s@upi", acceptedKitchenStandards: true },
    });
    const id = applied.json().id as string;
    try {
      const res = await app.inject({ method: "POST", url: "/webhooks/whatsapp", payload: { from: applicant, text: "Status", locale: "en" } });
      assert.equal(res.json().intent, "COOK_APPLICATION_STATUS");
      assert.equal(res.json().state, "MISSING_DOCS");
      assert.match(res.json().replies[0].body, /FSSAI/);
    } finally {
      await db.delete(cookProfiles).where(eq(cookProfiles.id, id));
    }
  });

  it("a SUPPORT-only admin is blocked from pricing but can manage kitchens", async () => {
    const { headers } = await loginAdmin(app);
    process.env.ADMIN_SCOPES = "+919900000001=SUPPORT";
    try {
      const pricing = await app.inject({ method: "GET", url: "/admin/pricing", headers });
      assert.equal(pricing.statusCode, 403, pricing.body);
      assert.match(pricing.json().error, /needs PLATFORM/);
      assert.equal((await app.inject({ method: "GET", url: "/admin/cooks", headers })).statusCode, 200);
      const me = await app.inject({ method: "GET", url: "/admin/me", headers });
      assert.deepEqual(me.json().scopes, ["SUPPORT"]);
    } finally {
      delete process.env.ADMIN_SCOPES;
    }
    assert.equal((await app.inject({ method: "GET", url: "/admin/pricing", headers })).statusCode, 200);
  });

  it("ops tools: cook filters, audit log, stuck notifications, order paging", async () => {
    const { headers } = await loginAdmin(app);
    const live = await app.inject({ method: "GET", url: "/admin/cooks?status=LIVE&q=csk", headers });
    assert.equal(live.statusCode, 200, live.body);
    assert.ok(live.json().length >= 1);
    assert.ok(live.json().every((c: { onboardingStatus: string }) => c.onboardingStatus === "LIVE"));

    const audit = await app.inject({ method: "GET", url: `/admin/audit?entityType=cook&entityId=${cookId}&limit=2`, headers });
    assert.equal(audit.statusCode, 200, audit.body);
    assert.equal(audit.json().entries.length, 2);
    assert.ok(audit.json().nextBeforeId);
    const older = await app.inject({
      method: "GET",
      url: `/admin/audit?entityType=cook&entityId=${cookId}&beforeId=${audit.json().nextBeforeId}`,
      headers,
    });
    assert.ok(older.json().entries.every((e: { id: number }) => e.id < audit.json().nextBeforeId));

    const outboxRes = await app.inject({ method: "GET", url: "/admin/outbox?staleMinutes=1", headers });
    assert.equal(outboxRes.statusCode, 200, outboxRes.body);
    assert.ok(Array.isArray(outboxRes.json().items));

    const page1 = await app.inject({ method: "GET", url: "/admin/orders?limit=2", headers });
    assert.equal(page1.statusCode, 200, page1.body);
    if (page1.json().nextBeforeId) {
      const page2 = await app.inject({ method: "GET", url: `/admin/orders?limit=2&beforeId=${page1.json().nextBeforeId}`, headers });
      const ids1 = page1.json().orders.map((o: { publicId: string }) => o.publicId);
      assert.ok(page2.json().orders.every((o: { publicId: string }) => !ids1.includes(o.publicId)));
    }
  });
});

