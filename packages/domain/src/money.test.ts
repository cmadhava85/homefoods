import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  allocateCredit,
  buildIdempotencyKey,
  commissionPaise,
  convenienceFeePaise,
  cookDeliveryPayoutPaise,
  cookLinePayout,
  cookPayoutAfterRefund,
  refundLiabilityChoosable,
  refundAmountPaise,
  settlementLineAmounts,
  effectiveCommissionBps,
  lineGatewayPaise,
  lineTotalPaise,
  priceCheckoutLines,
  orderTotalPaise,
  paiseToRupees,
  platformFeePaiseForCheckoutLine,
  rupeesToPaise,
} from "./money.js";

describe("money", () => {
  it("charges platform fee once per checkout (first day-line only)", () => {
    assert.equal(platformFeePaiseForCheckoutLine(0), 700);
    assert.equal(platformFeePaiseForCheckoutLine(1), 0);
    assert.equal(platformFeePaiseForCheckoutLine(4), 0);
    assert.equal(platformFeePaiseForCheckoutLine(0, 1500), 1500);
    assert.equal(platformFeePaiseForCheckoutLine(2, 1500), 0);
  });

  it("cook override beats the platform commission and both are clamped", () => {
    assert.equal(effectiveCommissionBps(500, null), 500);
    assert.equal(effectiveCommissionBps(500, 0), 0);
    assert.equal(effectiveCommissionBps(500, 250), 250);
    assert.equal(effectiveCommissionBps(5000, null), 1000);
    assert.equal(effectiveCommissionBps(-10, null), 0);
  });

  it("commission is a floor share of food net", () => {
    assert.equal(commissionPaise(10_000, 500), 500);
    assert.equal(commissionPaise(9_999, 500), 499);
    assert.equal(commissionPaise(10_000, 0), 0);
    assert.equal(commissionPaise(0, 500), 0);
  });

  it("totals food × qty + delivery + platform fee", () => {
    assert.equal(
      orderTotalPaise({ foodPaise: 8000, deliveryPaise: 2500, platformFeePaise: 700, qty: 2 }),
      19200,
    );
    assert.equal(
      orderTotalPaise({ foodPaise: 7000, deliveryPaise: 0, platformFeePaise: 700, qty: 1 }),
      7700,
    );
    assert.equal(
      orderTotalPaise({
        foodPaise: 8000,
        deliveryPaise: 2500,
        platformFeePaise: 700,
        qty: 2,
        foodDiscountPaise: 1600,
      }),
      17600,
    );
  });

  it("converts rupees ↔ paise", () => {
    assert.equal(rupeesToPaise(80), 8000);
    assert.equal(rupeesToPaise(25.5), 2550);
    assert.equal(paiseToRupees(10800), 108);
  });

  it("idempotency key distinguishes menu, spice, late, fulfillment", () => {
    const base = {
      customerMobile: "+9198",
      cookId: "c1",
      mealType: "LUNCH",
      serviceDate: "2026-11-05",
      amountPaise: 10800,
      menuItemId: 1,
      spice: "NORMAL",
    };
    const a = buildIdempotencyKey(base);
    const b = buildIdempotencyKey(base);
    assert.equal(a, b);
    assert.notEqual(a, buildIdempotencyKey({ ...base, spice: "LESS" }));
    assert.notEqual(a, buildIdempotencyKey({ ...base, menuItemId: 2 }));
    assert.notEqual(a, buildIdempotencyKey({ ...base, late: true }));
    assert.notEqual(
      a,
      buildIdempotencyKey({ ...base, fulfillmentMode: "PICKUP" }),
    );
    assert.match(a, /^std\|/);
    assert.match(a, /\|delivery$/);
    assert.match(
      buildIdempotencyKey({ ...base, fulfillmentMode: "PICKUP" }),
      /\|pickup$/,
    );
    assert.match(buildIdempotencyKey({ ...base, late: true }), /^late\|/);
    const noMenu = buildIdempotencyKey({ ...base, menuItemId: undefined });
    assert.notEqual(a, noMenu);
    assert.ok(noMenu.includes("||"));
    assert.equal(
      buildIdempotencyKey({ ...base, spice: undefined }),
      "std|+9198|c1|LUNCH|2026-11-05|10800|1||delivery",
    );
  });
});

describe("convenience fee + credit", () => {
  it("grosses up so the merchant nets the base after Razorpay's cut", () => {
    for (const [base, bps] of [[8400, 236], [10_000, 236], [8400, 117], [1, 236]] as const) {
      const fee = convenienceFeePaise(base, bps);
      const charged = base + fee;
      const net = charged - Math.ceil((charged * bps) / 10_000);
      assert.ok(net >= base - 1 && net <= base + 1, `${base}@${bps}: net ${net}`);
    }
    assert.equal(convenienceFeePaise(8400, 236), 204); // ₹84 lunch → ₹2.04
    assert.equal(convenienceFeePaise(0, 236), 0);
    assert.equal(convenienceFeePaise(8400, 0), 0);
  });

  it("spends credit earliest line first and charges fee only on the gateway part", () => {
    assert.deepEqual(allocateCredit([500, 500, 500], 700), [500, 200, 0]);
    const priced = priceCheckoutLines([500, 500], { creditAvailablePaise: 600, feeBps: 236 });
    assert.deepEqual(priced[0], { creditAppliedPaise: 500, convenienceFeePaise: 0, gatewayPaise: 0 });
    assert.equal(priced[1].creditAppliedPaise, 100);
    assert.equal(priced[1].gatewayPaise, 400 + convenienceFeePaise(400, 236));
  });

  it("line totals include the fee; the gateway part excludes credit", () => {
    const line = { foodPaise: 8000, qty: 1, deliveryPaise: 0, platformFeePaise: 700, convenienceFeePaise: 100, creditAppliedPaise: 300 };
    assert.equal(lineTotalPaise(line), 8800);
    assert.equal(lineGatewayPaise(line), 8500);
    assert.equal(lineGatewayPaise({ ...line, creditAppliedPaise: 9999 }), 0);
  });
});

describe("cook payout, refunds and settlement", () => {
  // 2 × ₹120, ₹20 week discount, ₹30 self-delivery, ₹7 platform, ₹6 convenience, 10% commission.
  const line = {
    foodPaise: 12000,
    qty: 2,
    foodDiscountPaise: 2000,
    deliveryPaise: 3000,
    platformFeePaise: 700,
    convenienceFeePaise: 600,
    commissionBps: 1000,
  };

  it("pays the delivery fee to the cook only when they delivered it themselves", () => {
    assert.equal(cookDeliveryPayoutPaise(line), 3000);
    assert.equal(cookDeliveryPayoutPaise({ ...line, logisticsMode: "SELF" }), 3000);
    assert.equal(cookDeliveryPayoutPaise({ ...line, logisticsMode: "PARTNER" }), 0);
    assert.equal(cookDeliveryPayoutPaise({ ...line, fulfillmentMode: "PICKUP" }), 0);
  });

  it("charges commission on food only and conserves every paisa of a delivered line", () => {
    const p = cookLinePayout(line);
    assert.deepEqual(p, {
      foodNetPaise: 22000,
      commissionPaise: 2200,
      deliveryPayoutPaise: 3000,
      grossPaise: 25000,
      netPaise: 22800,
    });
    const platformKeeps = p.commissionPaise + line.platformFeePaise + line.convenienceFeePaise;
    assert.equal(p.netPaise + platformKeeps, lineTotalPaise(line));

    const partner = { ...line, logisticsMode: "PARTNER" };
    const pp = cookLinePayout(partner);
    // Platform holds the delivery fee to pay the partner.
    assert.equal(pp.netPaise + pp.commissionPaise + 3000 + 700 + 600, lineTotalPaise(partner));
  });

  it("keeps the convenience fee only on customer-initiated full refunds", () => {
    assert.equal(refundAmountPaise(line, { mode: "FULL" }), lineTotalPaise(line));
    assert.equal(refundAmountPaise(line, { mode: "FULL", customerInitiated: true }), lineTotalPaise(line) - 600);
    assert.equal(refundAmountPaise(line, { mode: "FOOD_ONLY" }), 22000);
  });

  it("decides the cook payout after a refund by stage, mode and fault", () => {
    const at = (fromStatus: string, mode: "FULL" | "FOOD_ONLY", liability: "COOK" | "PLATFORM") =>
      cookPayoutAfterRefund(line, { fromStatus, mode, liability });
    // Not cooked yet → nothing to pay whoever is at fault.
    assert.equal(at("PAID", "FULL", "PLATFORM"), 0);
    assert.equal(at("CANCEL_REQUESTED", "FULL", "PLATFORM"), 0);
    // Cook fault.
    assert.equal(at("COOKING", "FULL", "COOK"), 0);
    assert.equal(at("DELIVERED", "FULL", "COOK"), 0);
    assert.equal(at("DELIVERED", "FOOD_ONLY", "COOK"), 3000);
    assert.equal(at("DISPATCHED", "FOOD_ONLY", "COOK"), 0);
    // Fault choice exists only once DELIVERED; PLATFORM before that pays nothing.
    assert.equal(at("COOKING", "FULL", "PLATFORM"), 0);
    assert.equal(at("DISPATCHED", "FOOD_ONLY", "PLATFORM"), 0);
    assert.equal(refundLiabilityChoosable("DISPATCHED"), false);
    assert.equal(refundLiabilityChoosable("DELIVERED"), true);
    // Platform fault on a delivered line → keeps food − commission + delivery fee.
    assert.equal(at("DELIVERED", "FULL", "PLATFORM"), 22800);
    assert.equal(at("DELIVERED", "FOOD_ONLY", "PLATFORM"), 22800);
  });

  it("settles refunded lines only for what the refund left the cook", () => {
    assert.deepEqual(settlementLineAmounts({ ...line, status: "DELIVERED" }), {
      grossPaise: 25000,
      feesPaise: 2200,
      netPaise: 22800,
    });
    assert.deepEqual(
      settlementLineAmounts({ ...line, status: "REFUNDED", refundLiability: "PLATFORM", cookPayoutPaise: 19800 }),
      { grossPaise: 22000, feesPaise: 2200, netPaise: 19800 },
    );
    assert.deepEqual(
      settlementLineAmounts({ ...line, status: "REFUNDED", refundLiability: "COOK", cookPayoutPaise: 3000 }),
      { grossPaise: 3000, feesPaise: 0, netPaise: 3000 },
    );
    assert.deepEqual(settlementLineAmounts({ ...line, status: "REFUNDED", cookPayoutPaise: 0 }), {
      grossPaise: 0,
      feesPaise: 0,
      netPaise: 0,
    });
    assert.deepEqual(settlementLineAmounts({ ...line, status: "CANCELLED" }), { grossPaise: 0, feesPaise: 0, netPaise: 0 });
  });
});
