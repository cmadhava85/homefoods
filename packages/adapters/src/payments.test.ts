import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  buildPaymentDescription,
  classifyPaymentWebhook,
  gatewayIdempotencyHeader,
  getPaymentProvider,
  isMockPaymentRef,
  MockPaymentProvider,
  PAYMENT_LINK_TTL_SEC,
  paymentLinkExpireBy,
  RAZORPAY_MIN_LINK_TTL_SEC,
  RazorpayPaymentProvider,
  UNPAID_HOLD_TTL_SEC,
  isRazorpayRouteEnabled,
} from "./payments.js";

describe("isMockPaymentRef", () => {
  it("detects mock txn ids and synthetic pay_LM- payloads", () => {
    assert.equal(isMockPaymentRef("mock_txn_LM-1"), true);
    assert.equal(isMockPaymentRef("pay_LM-44D934614C"), true);
    assert.equal(isMockPaymentRef("pay_N8abcRealLooking"), false);
    assert.equal(
      isMockPaymentRef("pay_anything", { mock: true, paymentLinkId: "mock_txn_x" }),
      true,
    );
  });
});

describe("buildPaymentDescription", () => {
  it("lists qty × item with kitchen and keeps the public id", () => {
    const d = buildPaymentDescription({
      orderPublicId: "LM-1001",
      kitchenName: "CSK Homemade",
      lines: [
        { qty: 2, itemName: "Idli" },
        { qty: 1, itemName: "Sambar" },
      ],
    });
    assert.equal(d, "2× Idli, 1× Sambar · CSK Homemade · LM-1001");
  });

  it("truncates long carts with +N more and still ends with the id", () => {
    const lines = Array.from({ length: 20 }, (_, i) => ({
      qty: 1,
      itemName: `VeryLongPlateName${i}-${"x".repeat(40)}`,
    }));
    const d = buildPaymentDescription({
      orderPublicId: "CHK-99",
      kitchenName: "Kitchen",
      lines,
      maxLen: 120,
    });
    assert.ok(d.length <= 120);
    assert.match(d, /CHK-99$/);
    assert.match(d, /\+\d+ more|…/);
  });

  it("uses summary for catering-style links", () => {
    const d = buildPaymentDescription({
      orderPublicId: "CAT-AB12",
      kitchenName: "Amma Kitchen",
      summary: "Party advance · 40× Veg thali",
    });
    assert.equal(d, "Party advance · 40× Veg thali · Amma Kitchen · CAT-AB12");
  });
});

describe("MockPaymentProvider", () => {
  it("creates deterministic mock txn and payment URL", async () => {
    process.env.MOCK_PAYMENTS = "true";
    process.env.WEB_ORIGIN = "http://localhost:3000";
    const pay = new MockPaymentProvider();
    const result = await pay.createPayment({
      orderPublicId: "LM-1001",
      amountPaise: 10800,
      customerMobile: "+919840111111",
      idempotencyKey: "k1",
    });
    assert.equal(result.provider, "mock");
    assert.equal(result.gatewayTxnId, "mock_txn_LM-1001");
    assert.equal(result.paymentUrl, "http://localhost:3000/pay/LM-1001?txn=mock_txn_LM-1001");
    assert.equal(pay.verifyWebhookSignature({}, "{}"), true);
  });

  it("getPaymentProvider returns mock by default", () => {
    process.env.MOCK_PAYMENTS = "true";
    assert.ok(getPaymentProvider() instanceof MockPaymentProvider);
  });
});

describe("RazorpayPaymentProvider", () => {
  it("verifies HMAC signature over raw body", () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test";
    const pay = new RazorpayPaymentProvider();
    const raw = JSON.stringify({ event: "payment_link.paid" });
    const sig = createHmac("sha256", "whsec_test").update(raw).digest("hex");
    assert.equal(pay.verifyWebhookSignature({ "x-razorpay-signature": sig }, raw), true);
    assert.equal(pay.verifyWebhookSignature({ "x-razorpay-signature": "deadbeef" }, raw), false);
  });

  it("sends expire_by beyond Razorpay's 15-minute minimum, even if a shorter one is requested", async () => {
    process.env.RAZORPAY_KEY_ID = "rzp_test_k";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_s";
    const sent: Array<Record<string, unknown>> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ id: "plink_t", short_url: "https://rzp.io/t" }), {
        status: 200,
      });
    }) as typeof fetch;
    try {
      const pay = new RazorpayPaymentProvider();
      const before = Math.floor(Date.now() / 1000);
      await pay.createPayment({
        orderPublicId: "LM-T1",
        amountPaise: 1000,
        customerMobile: "+919840111111",
        idempotencyKey: "k-default",
      });
      await pay.createPayment({
        orderPublicId: "LM-T2",
        amountPaise: 1000,
        customerMobile: "+919840111111",
        idempotencyKey: "k-short",
        expireAtUnix: before + 60,
      });
      for (const body of sent) {
        const ttl = Number(body.expire_by) - before;
        assert.ok(ttl > RAZORPAY_MIN_LINK_TTL_SEC, `expire_by only ${ttl}s ahead`);
      }
      assert.equal(Number(sent[0].expire_by) - before >= PAYMENT_LINK_TTL_SEC, true);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("uses referenceId / callbackUrl when given (one booking, several links)", async () => {
    process.env.RAZORPAY_KEY_ID = "rzp_test_k";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_s";
    const sent: Array<Record<string, unknown>> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ id: "plink_c", short_url: "https://rzp.io/c" }), {
        status: 200,
      });
    }) as typeof fetch;
    try {
      await new RazorpayPaymentProvider().createPayment({
        orderPublicId: "CAT-AB12",
        referenceId: "CAT-AB12-B1",
        callbackUrl: "https://web.example/catering/bookings/CAT-AB12",
        amountPaise: 1000,
        customerMobile: "+919840111111",
        idempotencyKey: "k-cat",
      });
      assert.equal(sent[0].reference_id, "CAT-AB12-B1");
      assert.equal(sent[0].callback_url, "https://web.example/catering/bookings/CAT-AB12");
      assert.equal((sent[0].notes as Record<string, string>).orderPublicId, "CAT-AB12");
      assert.equal(sent[0].description, "LocalMeals CAT-AB12");
    } finally {
      globalThis.fetch = realFetch;
    }
    const mock = await new MockPaymentProvider().createPayment({
      orderPublicId: "CAT-AB12",
      referenceId: "CAT-AB12-A1",
      callbackUrl: "http://web/catering/bookings/CAT-AB12",
      amountPaise: 1000,
      customerMobile: "+919840111111",
      idempotencyKey: "k-cat-mock",
    });
    assert.equal(mock.gatewayTxnId, "mock_txn_CAT-AB12-A1");
    assert.equal(mock.paymentUrl, "http://web/catering/bookings/CAT-AB12?txn=mock_txn_CAT-AB12-A1");
  });

  it("sends a customer-facing item description on the Payment Link", async () => {
    process.env.RAZORPAY_KEY_ID = "rzp_test_k";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_s";
    let sent: Record<string, unknown> = {};
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body ?? "{}"));
      return new Response(JSON.stringify({ id: "plink_d", short_url: "https://rzp.io/d" }), {
        status: 200,
      });
    }) as typeof fetch;
    try {
      const description = buildPaymentDescription({
        orderPublicId: "LM-42",
        kitchenName: "CSK Homemade",
        lines: [{ qty: 2, itemName: "Idli" }],
      });
      await new RazorpayPaymentProvider().createPayment({
        orderPublicId: "LM-42",
        amountPaise: 2000,
        customerMobile: "+919840111111",
        idempotencyKey: "k-desc",
        description,
      });
      assert.equal(sent.description, "2× Idli · CSK Homemade · LM-42");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("RazorpayPaymentProvider refunds", () => {
  it("uses a stable documented refund idempotency key and normal-speed refunds", async () => {
    process.env.RAZORPAY_KEY_ID = "rzp_test_k";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_s";
    const sent: Array<Record<string, unknown>> = [];
    let refundHeader: string | null = null;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body ?? "{}")));
      refundHeader = new Headers(init?.headers).get("X-Refund-Idempotency");
      return new Response(JSON.stringify({ id: "rfnd_t", payment_id: "pay_t", amount: 500 }), { status: 200 });
    }) as typeof fetch;
    try {
      await new RazorpayPaymentProvider().refundPayment({
        paymentId: "pay_t",
        amountPaise: 500,
        receipt: "lm_123_FOOD_ONLY",
      });
      assert.equal(sent[0].speed, "normal");
      assert.equal(refundHeader, "lm_123_FOOD_ONLY");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("payment link / unpaid hold TTLs", () => {
  it("hold outlives the link, and the link outlives Razorpay's minimum", () => {
    assert.ok(PAYMENT_LINK_TTL_SEC > RAZORPAY_MIN_LINK_TTL_SEC);
    assert.ok(UNPAID_HOLD_TTL_SEC > PAYMENT_LINK_TTL_SEC);
    const now = 1_700_000_000_000;
    assert.equal(paymentLinkExpireBy(now), now / 1000 + PAYMENT_LINK_TTL_SEC);
    assert.equal(
      paymentLinkExpireBy(now, now / 1000 + 5),
      now / 1000 + RAZORPAY_MIN_LINK_TTL_SEC + 60,
    );
  });
});

describe("classifyPaymentWebhook", () => {
  it("classifies payment_link.paid", () => {
    const e = classifyPaymentWebhook({
      event: "payment_link.paid",
      payload: {
        payment_link: {
          entity: {
            id: "plink_abc",
            amount_paid: 10800,
            notes: { orderPublicId: "LM-1" },
          },
        },
        payment: { entity: { id: "pay_xyz" } },
      },
    });
    assert.equal(e.kind, "PAYMENT_CAPTURED");
    assert.equal(e.gatewayTxnId, "plink_abc");
    assert.equal(e.paymentId, "pay_xyz");
    assert.equal(e.orderPublicId, "LM-1");
  });

  it("mock refund + transfer helpers work", async () => {
    const pay = new MockPaymentProvider();
    const rf = await pay.refundPayment({ paymentId: "mock_txn_LM-1", amountPaise: 100 });
    assert.match(rf.refundId, /^mock_rfnd_/);
    const tr = await pay.transferToLinkedAccount({
      accountId: "acc_cook",
      amountPaise: 5000,
      notes: { settlementId: "1" },
    });
    assert.match(tr.transferId, /^mock_trf_/);
  });

  it("ignores payment.failed (UPI retry — link may still succeed)", () => {
    const e = classifyPaymentWebhook({
      event: "payment.failed",
      payload: {
        payment: { entity: { id: "pay_x", notes: { gatewayTxnId: "plink_1" } } },
      },
    });
    assert.equal(e.kind, "IGNORED");
    assert.equal(e.gatewayTxnId, "plink_1");
  });

  it("classifies payment.captured using plink notes, not order_ id", () => {
    const e = classifyPaymentWebhook({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_ok",
            amount: 11200,
            order_id: "order_rzp_internal",
            notes: { orderPublicId: "LM-1", payment_link_id: "plink_abc" },
          },
        },
      },
    });
    assert.equal(e.kind, "PAYMENT_CAPTURED");
    assert.equal(e.gatewayTxnId, "plink_abc");
    assert.equal(e.orderPublicId, "LM-1");
    assert.equal(e.paymentId, "pay_ok");
  });

  it("retains capture currencies for payment, link and QR provider bodies", () => {
    for (const event of ["payment.captured", "payment_link.paid", "qr_code.credited"]) {
      const e = classifyPaymentWebhook({
        event,
        payload: {
          payment: { entity: { id: "pay_currency", amount: 1000, currency: "USD" } },
          payment_link: { entity: { id: "plink_currency", amount_paid: 1000, currency: "INR" } },
          qr_code: { entity: { id: "qr_currency", currency: "INR" } },
        },
      });
      assert.equal(e.kind, "PAYMENT_CAPTURED");
      assert.equal(e.currency, "USD");
    }
    const linkOnly = classifyPaymentWebhook({
      event: "payment_link.paid",
      payload: { payment_link: { entity: { id: "plink_currency", amount_paid: 1000, currency: "USD" } } },
    });
    assert.equal(linkOnly.currency, "USD");
  });

  it("payment.captured falls back to description + qr_code_id / sibling entities", () => {
    const byDesc = classifyPaymentWebhook({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_d",
            amount: 5000,
            description: "LocalMeals LM-DESC99",
            notes: {},
          },
        },
      },
    });
    assert.equal(byDesc.orderPublicId, "LM-DESC99");
    assert.equal(byDesc.gatewayTxnId, undefined);

    const byQr = classifyPaymentWebhook({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_q",
            amount: 5000,
            qr_code_id: "qr_from_field",
            notes: { orderPublicId: "LM-QR1" },
          },
        },
      },
    });
    assert.equal(byQr.gatewayTxnId, "qr_from_field");

    const bySibling = classifyPaymentWebhook({
      event: "payment.authorized",
      payload: {
        payment_link: { entity: { id: "plink_sib", notes: { orderPublicId: "LM-SIB" } } },
        payment: { entity: { id: "pay_a", notes: {} } },
      },
    });
    assert.equal(bySibling.kind, "PAYMENT_AUTHORIZED");
    assert.equal(bySibling.gatewayTxnId, "plink_sib");
    assert.equal(bySibling.orderPublicId, "LM-SIB");
  });

  it("classifies refund.processed", () => {
    const e = classifyPaymentWebhook({
      event: "refund.processed",
      payload: {
        refund: { entity: { id: "rfnd_1", amount: 5000, payment_id: "pay_1" } },
        payment: { entity: { id: "pay_1", notes: { gatewayTxnId: "plink_1" } } },
      },
    });
    assert.equal(e.kind, "REFUND_PROCESSED");
    assert.equal(e.refundId, "rfnd_1");
    assert.equal(e.gatewayTxnId, "plink_1");
  });

  it("classifies transfer.processed (cook Route payout)", () => {
    const e = classifyPaymentWebhook({
      event: "transfer.processed",
      payload: {
        transfer: {
          entity: {
            id: "trf_1",
            amount: 8000,
            recipient: "acc_cook",
            notes: { gatewayBatchId: "mock_settle_x" },
          },
        },
      },
    });
    assert.equal(e.kind, "TRANSFER_PROCESSED");
    assert.equal(e.transferId, "trf_1");
    assert.equal(e.settlementGatewayId, "mock_settle_x");
  });

  it("retains the exact failed transfer amount, without inventing a missing amount", () => {
    for (const amount of [1200, undefined]) {
      const e = classifyPaymentWebhook({
        event: "transfer.failed",
        payload: { transfer: { entity: {
          id: "trf_appended", amount, recipient: "acc_cook",
          notes: { settlementId: "42" },
        } } },
      });
      assert.equal(e.kind, "TRANSFER_FAILED");
      assert.equal(e.transferId, "trf_appended");
      assert.equal(e.amountPaise, amount);
      assert.equal(e.notes?.settlementId, "42");
    }
  });

  it("correlates refund.failed without a sibling payment entity", () => {
    const e = classifyPaymentWebhook({
      event: "refund.failed",
      payload: { refund: { entity: {
        id: "rfnd_failed", payment_id: "pay_original", amount: 1250,
        receipt: "lm_42_FOOD_ONLY",
      } } },
    });
    assert.equal(e.kind, "REFUND_FAILED");
    assert.equal(e.paymentId, "pay_original");
    assert.equal(e.amountPaise, 1250);
    assert.equal(e.refundReceipt, "lm_42_FOOD_ONLY");
  });

  it("does not interpret closed disputes as won, and retains an explicit terminal loss", () => {
    for (const [status, expected] of [[undefined, "closed"], ["lost", "lost"], ["won", "won"]]) {
      const e = classifyPaymentWebhook({
        event: "payment.dispute.closed",
        payload: { dispute: { entity: { id: "disp_closed", payment_id: "pay_original", status } } },
      });
      assert.equal(e.kind, "DISPUTE");
      assert.equal(e.status, expected);
      assert.equal(e.paymentId, "pay_original");
    }
  });

  it("classifies payout.processed", () => {
    const e = classifyPaymentWebhook({
      event: "payout.processed",
      payload: {
        payout: { entity: { id: "pout_1", amount: 8000, utr: "UTR123", status: "processed" } },
      },
    });
    assert.equal(e.kind, "PAYOUT_PROCESSED");
    assert.equal(e.utr, "UTR123");
  });

  it("classifies settlement.processed", () => {
    const e = classifyPaymentWebhook({
      event: "settlement.processed",
      payload: {
        settlement: { entity: { id: "setl_1", amount: 1524, utr: "AXIS1" } },
      },
    });
    assert.equal(e.kind, "SETTLEMENT_PROCESSED");
    assert.equal(e.settlementGatewayId, "setl_1");
  });

  it("ignores unknown events safely", () => {
    const e = classifyPaymentWebhook({ event: "invoice.paid", payload: {} });
    assert.equal(e.kind, "IGNORED");
  });
});

describe("gatewayIdempotencyHeader", () => {
  it("keeps short keys and hashes long ones without tail collisions", () => {
    assert.equal(gatewayIdempotencyHeader("chk_abc"), "chk_abc");
    const base = `std|+919840111111|4f4d9109-40da-4865-bac8-12454517ed32|LUNCH|2026-11-23|8400|10|NORMAL`;
    const a = gatewayIdempotencyHeader(base);
    const b = gatewayIdempotencyHeader(`${base}|addl|LM-1519B81EB3`);
    assert.equal(a.length, 64);
    assert.equal(b.length, 64);
    assert.notEqual(a, b);
  });
});

describe("Razorpay UPI QR (pickup)", () => {
  it("creates a single-use fixed-amount QR and closes it on cancel", async () => {
    process.env.RAZORPAY_KEY_ID = "rzp_test_k";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_s";
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response(JSON.stringify({ id: "qr_T1", image_url: "https://rzp.io/i/qr" }), { status: 200 });
    }) as typeof fetch;
    try {
      const pay = new RazorpayPaymentProvider();
      const before = Math.floor(Date.now() / 1000);
      const qr = await pay.createUpiQr({ orderPublicId: "LM-Q1", amountPaise: 9000, customerMobile: "+919840111111", idempotencyKey: "k" });
      assert.equal(qr.gatewayTxnId, "qr_T1");
      assert.equal(qr.qrImageUrl, "https://rzp.io/i/qr");
      assert.match(calls[0].url, /\/payments\/qr_codes$/);
      assert.equal(calls[0].body.type, "upi_qr");
      assert.equal(calls[0].body.usage, "single_use");
      assert.equal(calls[0].body.fixed_amount, true);
      assert.equal(calls[0].body.payment_amount, 9000);
      assert.ok(Number(calls[0].body.close_by) - before > RAZORPAY_MIN_LINK_TTL_SEC);
      await pay.cancelPaymentLink("qr_T1");
      assert.match(calls[1].url, /\/payments\/qr_codes\/qr_T1\/close$/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("classifies qr_code.credited as a capture keyed by the QR id", () => {
    const e = classifyPaymentWebhook({
      event: "qr_code.credited",
      payload: {
        qr_code: { entity: { id: "qr_T1", notes: { orderPublicId: "LM-Q1" } } },
        payment: { entity: { id: "pay_Q", amount: 9000, notes: {} } },
      },
    });
    assert.equal(e.kind, "PAYMENT_CAPTURED");
    assert.equal(e.gatewayTxnId, "qr_T1");
    assert.equal(e.paymentId, "pay_Q");
    assert.equal(e.amountPaise, 9000);
    assert.equal(e.orderPublicId, "LM-Q1");
  });

  it("getPaymentLinkStatus maps a captured QR payment to paid (confirm-return path)", async () => {
    process.env.RAZORPAY_KEY_ID = "rzp_test_k";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_s";
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      assert.match(String(url), /\/payments\/qr_codes\/qr_T1\/payments$/);
      return new Response(
        JSON.stringify({
          items: [
            { id: "pay_auth", status: "authorized", amount: 9000 },
            { id: "pay_cap", status: "captured", amount: 9000 },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    try {
      const pay = new RazorpayPaymentProvider();
      const live = await pay.getPaymentLinkStatus!("qr_T1");
      assert.equal(live.status, "paid");
      assert.equal(live.paymentId, "pay_cap");
      assert.equal(live.amountPaise, 9000);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("getPaymentLinkStatus leaves unpaid QR as created", async () => {
    process.env.RAZORPAY_KEY_ID = "rzp_test_k";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_s";
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ items: [] }), { status: 200 })) as typeof fetch;
    try {
      const live = await new RazorpayPaymentProvider().getPaymentLinkStatus!("qr_empty");
      assert.equal(live.status, "created");
      assert.equal(live.paymentId, null);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("isRazorpayRouteEnabled", () => {
  it("defaults off; only true when explicitly enabled", () => {
    const prev = process.env.RAZORPAY_ROUTE_ENABLED;
    try {
      delete process.env.RAZORPAY_ROUTE_ENABLED;
      assert.equal(isRazorpayRouteEnabled(), false);
      process.env.RAZORPAY_ROUTE_ENABLED = "false";
      assert.equal(isRazorpayRouteEnabled(), false);
      process.env.RAZORPAY_ROUTE_ENABLED = "true";
      assert.equal(isRazorpayRouteEnabled(), true);
    } finally {
      if (prev === undefined) delete process.env.RAZORPAY_ROUTE_ENABLED;
      else process.env.RAZORPAY_ROUTE_ENABLED = prev;
    }
  });
});
