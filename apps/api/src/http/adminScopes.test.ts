import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminMayAccess, parseAdminScopes, requiredAdminScopes } from "./adminScopes.js";

describe("admin scopes", () => {
  const scopes = parseAdminScopes("+911=SUPPORT; +912=FINANCE,SUPPORT ;+913=bogus", (m) => m.trim());
  it("parses roles and ignores unknown ones", () => {
    assert.deepEqual([...scopes.get("+911")!], ["SUPPORT"]);
    assert.deepEqual([...scopes.get("+912")!].sort(), ["FINANCE", "SUPPORT"]);
    assert.equal(scopes.has("+913"), false);
  });
  it("support cannot touch pricing, payouts or feature switches", () => {
    const support = scopes.get("+911")!;
    assert.equal(adminMayAccess(support, requiredAdminScopes("PATCH", "/admin/pricing")), false);
    assert.equal(adminMayAccess(support, requiredAdminScopes("PATCH", "/admin/features/:key")), false);
    assert.equal(adminMayAccess(support, requiredAdminScopes("POST", "/admin/cooks/:id/payout-details")), false);
    assert.equal(adminMayAccess(support, requiredAdminScopes("POST", "/admin/settlements/run-eod")), false);
    assert.equal(adminMayAccess(support, requiredAdminScopes("GET", "/admin/orders")), true);
    assert.equal(adminMayAccess(support, requiredAdminScopes("POST", "/orders/:publicId/refund")), true);
    assert.equal(adminMayAccess(support, requiredAdminScopes("GET", "/admin/me")), true);
  });
  it("internal money/ops routes respect the same FINANCE/SUPPORT gates", () => {
    const support = scopes.get("+911")!;
    const finance = scopes.get("+912")!;
    assert.equal(adminMayAccess(support, requiredAdminScopes("POST", "/internal/settlements/eod")), false);
    assert.equal(adminMayAccess(finance, requiredAdminScopes("POST", "/internal/settlements/eod")), true);
    assert.equal(adminMayAccess(support, requiredAdminScopes("POST", "/internal/ops/refunds")), true);
    assert.equal(adminMayAccess(support, requiredAdminScopes("POST", "/internal/ops/holds")), true);
    assert.equal(adminMayAccess(support, requiredAdminScopes("POST", "/internal/ops/cooks/:id/pause")), true);
    assert.equal(adminMayAccess(new Set(["PLATFORM"]), requiredAdminScopes("POST", "/internal/ops/refunds")), false);
  });
  it("owner and non-admin routes are unrestricted", () => {
    assert.equal(adminMayAccess(new Set(["OWNER"]), requiredAdminScopes("PATCH", "/admin/pricing")), true);
    assert.equal(requiredAdminScopes("GET", "/kitchens"), null);
  });
});
