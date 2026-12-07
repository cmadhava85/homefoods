import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  MockLogisticsProvider,
  HttpLogisticsProvider,
  UnconfiguredLogisticsProvider,
  setLogisticsProvider,
  getLogisticsProvider,
  resetLogisticsProvider,
  resolveLogisticsProviderFromEnv,
  mapPartnerShipmentStatus,
  normalizeLogisticsWebhookPayload,
  verifyLogisticsWebhookAuth,
} from "./logistics.js";
import { ShadowfaxLogisticsProvider } from "./shadowfaxLogistics.js";

describe("mock logistics provider", () => {
  beforeEach(() => {
    setLogisticsProvider(new MockLogisticsProvider());
  });

  it("creates a shipment id and tracking url", async () => {
    const logistics = getLogisticsProvider();
    const created = await logistics.createShipment({
      orderPublicId: "LM-TEST123",
      pickupAddress: "Kitchen",
      dropAddress: "Tower 1",
      customerMobile: "+919840111111",
      cookMobile: "+919840222222",
    });
    assert.match(created.partnerShipmentId, /^shp_mock_/);
    assert.equal(created.status, "CREATED");
    assert.ok(created.trackingUrl);

    const got = await logistics.getShipment(created.partnerShipmentId);
    assert.equal(got.partnerShipmentId, created.partnerShipmentId);
  });

  it("reset restores default provider", () => {
    resetLogisticsProvider();
    assert.ok(["mock", "unconfigured", "http"].includes(getLogisticsProvider().name));
  });

  it("getShipment falls back when id is unknown; cancel + setStatus work", async () => {
    const mock = new MockLogisticsProvider();
    const created = await mock.createShipment({
      orderPublicId: "LM-FALLBACK",
      pickupAddress: "K",
      dropAddress: "T",
      customerMobile: "+919840111111",
      cookMobile: "+919840222222",
    });
    mock.setStatus(created.partnerShipmentId, "PICKED_UP");
    assert.equal((await mock.getShipment(created.partnerShipmentId)).status, "PICKED_UP");
    const missing = await mock.getShipment("shp_missing");
    assert.equal(missing.status, "ASSIGNED");
    assert.equal(missing.trackingUrl, null);
    await mock.cancelShipment(created.partnerShipmentId);
    assert.equal((await mock.getShipment(created.partnerShipmentId)).status, "ASSIGNED");
  });
});

describe("UnconfiguredLogisticsProvider", () => {
  it("throws on create and get", async () => {
    const p = new UnconfiguredLogisticsProvider();
    // Class stubs omit unused params; interface still requires callers to pass them.
    await assert.rejects(() => p.createShipment(), /not configured/i);
    await assert.rejects(() => p.getShipment(), /not configured/i);
  });
});

describe("mapPartnerShipmentStatus", () => {
  it("maps common aliases", () => {
    assert.equal(mapPartnerShipmentStatus(null), null);
    assert.equal(mapPartnerShipmentStatus("rider_assigned"), "ASSIGNED");
    assert.equal(mapPartnerShipmentStatus("out-for-delivery"), "PICKED_UP");
    assert.equal(mapPartnerShipmentStatus("COMPLETED"), "DELIVERED");
    assert.equal(mapPartnerShipmentStatus("RTO"), "FAILED");
    assert.equal(mapPartnerShipmentStatus("undelivered"), "FAILED");
    assert.equal(mapPartnerShipmentStatus("nope"), null);
  });

  it("maps Shadowfax hyperlocal statuses", () => {
    assert.equal(mapPartnerShipmentStatus("ACCEPTED"), "CREATED");
    assert.equal(mapPartnerShipmentStatus("ALLOTTED"), "ASSIGNED");
    assert.equal(mapPartnerShipmentStatus("DISPATCHED"), "PICKED_UP");
    assert.equal(mapPartnerShipmentStatus("ARRIVED_CUSTOMER_DOORSTEP"), "PICKED_UP");
    assert.equal(mapPartnerShipmentStatus("CANCELLED_BY_CUSTOMER"), "FAILED");
    assert.equal(mapPartnerShipmentStatus("RETURNED_TO_SELLER"), "FAILED");
  });
});

describe("normalizeLogisticsWebhookPayload", () => {
  it("accepts LocalMeals shape", () => {
    assert.deepEqual(
      normalizeLogisticsWebhookPayload({
        partnerShipmentId: "shp_1234",
        status: "ASSIGNED",
      }),
      { partnerShipmentId: "shp_1234", status: "ASSIGNED" },
    );
  });

  it("accepts vendor aliases", () => {
    assert.deepEqual(
      normalizeLogisticsWebhookPayload({
        shipment_id: "SF-9999",
        event: "picked_up",
      }),
      { partnerShipmentId: "SF-9999", status: "PICKED_UP" },
    );
  });

  it("accepts Shadowfax callback shape", () => {
    assert.deepEqual(
      normalizeLogisticsWebhookPayload({
        sfx_order_id: 7788,
        client_order_id: "LM-ABC123",
        order_status: "ALLOTTED",
        track_url: "https://track.shadowfax.in/7788",
      }),
      {
        partnerShipmentId: "7788",
        status: "ASSIGNED",
        orderPublicId: "LM-ABC123",
        trackingUrl: "https://track.shadowfax.in/7788",
      },
    );
  });
});

describe("verifyLogisticsWebhookAuth", () => {
  const prevSecret = process.env.LOGISTICS_WEBHOOK_SECRET;
  const prevHmac = process.env.LOGISTICS_WEBHOOK_HMAC_SECRET;

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.LOGISTICS_WEBHOOK_SECRET;
    else process.env.LOGISTICS_WEBHOOK_SECRET = prevSecret;
    if (prevHmac === undefined) delete process.env.LOGISTICS_WEBHOOK_HMAC_SECRET;
    else process.env.LOGISTICS_WEBHOOK_HMAC_SECRET = prevHmac;
  });

  it("allows missing secret outside production", () => {
    delete process.env.LOGISTICS_WEBHOOK_SECRET;
    delete process.env.LOGISTICS_WEBHOOK_HMAC_SECRET;
    const r = verifyLogisticsWebhookAuth({
      headers: {},
      rawBody: "{}",
      nodeEnv: "development",
    });
    assert.equal(r.ok, true);
  });

  it("accepts shared secret header", () => {
    process.env.LOGISTICS_WEBHOOK_SECRET = "s3cret";
    const r = verifyLogisticsWebhookAuth({
      headers: { "x-logistics-secret": "s3cret" },
      rawBody: "{}",
      nodeEnv: "production",
    });
    assert.equal(r.ok, true);
  });

  it("accepts hmac signature", () => {
    process.env.LOGISTICS_WEBHOOK_HMAC_SECRET = "hmac-key";
    delete process.env.LOGISTICS_WEBHOOK_SECRET;
    const rawBody = '{"shipmentId":"shp_1","status":"ASSIGNED"}';
    const sig = createHmac("sha256", "hmac-key").update(rawBody).digest("hex");
    const r = verifyLogisticsWebhookAuth({
      headers: { "x-logistics-signature": sig },
      rawBody,
      nodeEnv: "production",
    });
    assert.equal(r.ok, true);
  });
});

describe("resolveLogisticsProviderFromEnv", () => {
  it("uses mock when MOCK_LOGISTICS=true", () => {
    const p = resolveLogisticsProviderFromEnv({ MOCK_LOGISTICS: "true" } as NodeJS.ProcessEnv);
    assert.equal(p.name, "mock");
  });

  it("uses native Shadowfax when LOGISTICS_PROVIDER=shadowfax", () => {
    const p = resolveLogisticsProviderFromEnv({
      MOCK_LOGISTICS: "false",
      LOGISTICS_PROVIDER: "shadowfax",
      SHADOWFAX_CLIENT_CODE: "LMTEST",
      SHADOWFAX_API_TOKEN: "tok_test",
    } as NodeJS.ProcessEnv);
    assert.equal(p.name, "shadowfax");
    assert.ok(p instanceof ShadowfaxLogisticsProvider);
  });

  it("uses http gateway when base url set", () => {
    const p = resolveLogisticsProviderFromEnv({
      MOCK_LOGISTICS: "false",
      LOGISTICS_PROVIDER: "porter",
      LOGISTICS_API_BASE_URL: "https://logistics.example.com",
      LOGISTICS_API_KEY: "k",
    } as NodeJS.ProcessEnv);
    assert.equal(p.name, "porter");
    assert.ok(p instanceof HttpLogisticsProvider);
  });

  it("uses unconfigured in production without base url", () => {
    const p = resolveLogisticsProviderFromEnv({
      NODE_ENV: "production",
      MOCK_LOGISTICS: "false",
    } as NodeJS.ProcessEnv);
    assert.equal(p.name, "unconfigured");
  });
});

describe("HttpLogisticsProvider", () => {
  it("requires serviceability and an integer customer price from the gateway quote", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ serviceable: true, deliveryPaise: 4250 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    try {
      const p = new HttpLogisticsProvider({
        name: "http",
        baseUrl: "https://gateway.example",
      });
      assert.deepEqual(
        await p.getDeliveryQuote({
          orderPublicId: "LM-QUOTE",
          pickupAddress: "Kitchen",
          dropAddress: "Customer",
          customerMobile: "+9191",
          cookMobile: "+9192",
          foodPaise: 10_000,
        }),
        { deliveryPaise: 4250 },
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it("POSTs create shipment to gateway contract", async () => {
    const calls: { url: string; method: string; body: string | null }[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : null,
      });
      return new Response(
        JSON.stringify({
          shipmentId: "shp_http_1",
          status: "CREATED",
          trackingUrl: "https://track.example/shp_http_1",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      const p = new HttpLogisticsProvider({
        name: "http",
        baseUrl: "https://gateway.example",
        apiKey: "key",
      });
      const created = await p.createShipment({
        orderPublicId: "LM-1",
        pickupAddress: "A",
        dropAddress: "B",
        customerMobile: "+9191",
        cookMobile: "+9192",
        notes: "1× Rice",
        traceId: "trc_abc123",
      });
      assert.equal(created.partnerShipmentId, "shp_http_1");
      assert.equal(created.trackingUrl, "https://track.example/shp_http_1");
      assert.equal(calls[0]?.method, "POST");
      assert.match(calls[0]?.url ?? "", /\/v1\/shipments$/);
      assert.match(calls[0]?.body ?? "", /externalOrderId/);
      assert.match(calls[0]?.body ?? "", /"traceId":"trc_abc123"/);
    } finally {
      globalThis.fetch = original;
    }
  });
});
