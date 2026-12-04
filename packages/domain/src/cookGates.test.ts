import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assertCanAcceptPaidOrders,
  canAcceptPaidOrders,
  cookApplicationStatus,
  hasCookPayoutDetails,
  isLikelyUpiVpa,
} from "./cookGates.js";

describe("cook LIVE/FSSAI gates", () => {
  const live = {
    onboardingStatus: "LIVE" as const,
    fssaiNumber: "10012345678901",
    isActive: true,
    payoutUpiId: "cook@upi",
  };

  it("allows LIVE + FSSAI + active + UPI", () => {
    assert.equal(canAcceptPaidOrders(live), true);
    assertCanAcceptPaidOrders(live);
  });

  it("blocks DOCS_SUBMITTED / missing FSSAI / inactive", () => {
    assert.equal(
      canAcceptPaidOrders({ ...live, onboardingStatus: "DOCS_SUBMITTED" }),
      false,
    );
    assert.equal(canAcceptPaidOrders({ ...live, fssaiNumber: null }), false);
    assert.equal(canAcceptPaidOrders({ ...live, fssaiNumber: "  " }), false);
    assert.equal(canAcceptPaidOrders({ ...live, isActive: false }), false);
  });

  it("requires UPI, bank note, or Route", () => {
    assert.equal(hasCookPayoutDetails({ ...live, payoutUpiId: null }), false);
    assert.equal(
      canAcceptPaidOrders({
        ...live,
        payoutUpiId: null,
        payoutAccountNote: null,
        payoutBeneficiaryRef: null,
      }),
      false,
    );
    assert.equal(
      canAcceptPaidOrders({
        ...live,
        payoutUpiId: null,
        payoutBeneficiaryRef: "acc_x",
      }),
      true,
    );
    assert.equal(
      canAcceptPaidOrders({
        ...live,
        payoutUpiId: null,
        payoutAccountNote: "HDFC · IFSC · Amma",
      }),
      true,
    );
  });

  it("treats whitespace-only payout fields as missing", () => {
    assert.equal(
      hasCookPayoutDetails({
        ...live,
        payoutUpiId: "   ",
        payoutAccountNote: "  ",
        payoutBeneficiaryRef: "\t",
      }),
      false,
    );
    assert.equal(
      canAcceptPaidOrders({
        ...live,
        payoutUpiId: "   ",
        payoutAccountNote: null,
        payoutBeneficiaryRef: null,
      }),
      false,
    );
  });

  it("assert throws with clear message", () => {
    assert.throws(
      () => assertCanAcceptPaidOrders({ ...live, isActive: false }),
      /LIVE|FSSAI|payout/i,
    );
  });

  it("checks UPI VPA shape without claiming the address exists", () => {
    assert.equal(isLikelyUpiVpa("cook@upi"), true);
    assert.equal(isLikelyUpiVpa("amma.priya@oksbi"), true);
    assert.equal(isLikelyUpiVpa("  name@ybl  "), true);
    assert.equal(isLikelyUpiVpa("not-an-upi"), false);
    assert.equal(isLikelyUpiVpa("@upi"), false);
    assert.equal(isLikelyUpiVpa("name@"), false);
    assert.equal(isLikelyUpiVpa(""), false);
  });
});

describe("cookApplicationStatus", () => {
  it("lists what an applicant still has to send", () => {
    assert.deepEqual(cookApplicationStatus({ onboardingStatus: "DRAFT", isActive: false }), {
      state: "MISSING_DOCS",
      missing: ["FSSAI", "PAYOUT"],
    });
    assert.deepEqual(
      cookApplicationStatus({ onboardingStatus: "DOCS_SUBMITTED", isActive: false, fssaiNumber: "12345678901234", payoutUpiId: "a@upi" }),
      { state: "IN_REVIEW", missing: [] },
    );
    assert.equal(cookApplicationStatus({ onboardingStatus: "REJECTED", isActive: false }).state, "REJECTED");
    assert.equal(cookApplicationStatus({ onboardingStatus: "LIVE", isActive: false }).state, "SUSPENDED");
  });
});

