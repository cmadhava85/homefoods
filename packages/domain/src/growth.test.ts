import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isLoyaltyMilestone,
  nextPlanServiceDates,
  normalizePlanDays,
  normalizeReferralCode,
  referralCodeFromBytes,
} from "./growth.js";

describe("growth rules", () => {
  it("rewards loyalty only on each Nth delivered meal", () => {
    assert.equal(isLoyaltyMilestone(0, 10), false);
    assert.equal(isLoyaltyMilestone(9, 10), false);
    assert.equal(isLoyaltyMilestone(10, 10), true);
    assert.equal(isLoyaltyMilestone(20, 10), true);
    assert.equal(isLoyaltyMilestone(10, 0), false);
  });

  it("makes readable referral codes and normalises what customers type", () => {
    const code = referralCodeFromBytes(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]));
    assert.equal(code.length, 8);
    assert.equal(normalizeReferralCode(` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `), code);
    assert.equal(normalizeReferralCode("BAD0CODE"), null);
  });

  it("lists next week's plan dates from tomorrow and honours a pause", () => {
    // 2026-12-01 is a Tuesday.
    assert.deepEqual(nextPlanServiceDates([1, 3], "2026-12-01"), ["2026-12-02", "2026-12-07"]);
    assert.deepEqual(nextPlanServiceDates([1, 3], "2026-12-01", "2026-12-05"), ["2026-12-07"]);
    assert.deepEqual(normalizePlanDays([3, 1, 3, 9]), [1, 3]);
    assert.throws(() => normalizePlanDays([]));
  });
});
