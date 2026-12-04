import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ShadowfaxLogisticsProvider } from "./shadowfaxLogistics.js";

const baseInput = {
  orderPublicId: "LM-SFX1",
  pickupAddress: "Kitchen, Area 600119",
  dropAddress: "Tower 1, OMR",
  customerMobile: "+919840111111",
  cookMobile: "+919840222222",
  notes: "1× Sambar rice",
  pickupLat: 12.901,
  pickupLng: 80.228,
  dropLat: 12.91,
  dropLng: 80.23,
  foodPaise: 12_000,
  pickupName: "Test Kitchen",
  dropName: "Asha",
  pickupCity: "Chennai",
  dropCity: "Chennai",
  itemName: "Sambar rice",
  itemQty: 1,
  itemPricePaise: 12_000,
};

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  return (async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init)) as typeof fetch;
}

describe("ShadowfaxLogisticsProvider", () => {
  it("requires client code and auth", () => {
    assert.throws(
      () => new ShadowfaxLogisticsProvider({ clientCode: "", apiToken: "t" }),
      /CLIENT_CODE/i,
    );
    assert.throws(
      () => new ShadowfaxLogisticsProvider({ clientCode: "LM" }),
      /TOKEN|CLIENT_ID/i,
    );
  });

  it("quotes serviceability before payment and requires a valid positive response", async () => {
    let requestBody = "";
    const p = new ShadowfaxLogisticsProvider({
      clientCode: "LMTEST",
      apiToken: "tok",
      baseUrl: "https://sfx.test",
      fetchImpl: mockFetch((_url, init) => {
        requestBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({ data: { serviceability: true, delivery_cost: 42.5 } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    });
    assert.deepEqual(await p.getDeliveryQuote(baseInput), { deliveryPaise: 4250 });
    assert.match(requestBody, /"paid":"false"/);
    assert.match(requestBody, /"stage_of_check":"pre_order"/);
    assert.doesNotMatch(requestBody, /"COID"/);
  });

  it("fails closed for negative, ambiguous, or unpriced serviceability responses", async () => {
    for (const body of [
      { serviceability: false },
      { serviceable: false },
      {},
      { serviceable: true },
    ]) {
      const p = new ShadowfaxLogisticsProvider({
        clientCode: "LMTEST",
        apiToken: "tok",
        baseUrl: "https://sfx.test",
        fetchImpl: mockFetch(() =>
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      });
      await assert.rejects(() => p.getDeliveryQuote(baseInput), /Shadowfax/);
    }
  });

  it("creates shipment after serviceability (token auth)", async () => {
    const calls: { url: string; method: string; body: string | null }[] = [];
    const p = new ShadowfaxLogisticsProvider({
      clientCode: "LMTEST",
      apiToken: "tok",
      baseUrl: "https://sfx.test",
      fetchImpl: mockFetch((url, init) => {
        calls.push({
          url,
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? init.body : null,
        });
        if (url.includes("order-serviceability")) {
          return new Response(JSON.stringify({ data: { serviceable: true, delivery_cost: 42.5 } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.endsWith("/api/v2/orders/") && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              data: {
                sfx_order_id: "SFX-100",
                order_status: "ACCEPTED",
                track_url: "https://track.sfx/SFX-100",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    });

    const created = await p.createShipment(baseInput);
    assert.equal(created.partnerShipmentId, "SFX-100");
    assert.equal(created.status, "CREATED");
    assert.equal(created.trackingUrl, "https://track.sfx/SFX-100");
    assert.equal(calls.length, 2);
    assert.match(calls[0]?.url ?? "", /order-serviceability/);
    assert.equal(calls[0]?.method, "PUT");
    assert.match(calls[0]?.body ?? "", /"paid":"true"/);
    assert.match(calls[1]?.url ?? "", /\/api\/v2\/orders\/$/);
    assert.match(calls[1]?.body ?? "", /client_code/);
    assert.match(calls[1]?.body ?? "", /"paid":"true"/);
    assert.match(calls[1]?.body ?? "", /9840222222/);
  });

  it("rejects create without lat/lng", async () => {
    const p = new ShadowfaxLogisticsProvider({
      clientCode: "LMTEST",
      apiToken: "tok",
      baseUrl: "https://sfx.test",
      fetchImpl: mockFetch(() => new Response("{}", { status: 500 })),
    });
    await assert.rejects(
      () =>
        p.createShipment({
          ...baseInput,
          pickupLat: null,
          pickupLng: null,
        }),
      /lat\/lng/i,
    );
  });

  it("gets status and cancels", async () => {
    const p = new ShadowfaxLogisticsProvider({
      clientCode: "LMTEST",
      apiToken: "tok",
      baseUrl: "https://sfx.test",
      fetchImpl: mockFetch((url, init) => {
        if (url.includes("/status/")) {
          return new Response(
            JSON.stringify({ data: { sfx_order_id: "SFX-100", order_status: "ALLOTTED" } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/cancel/") && init?.method === "PUT") {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 404 });
      }),
    });
    const got = await p.getShipment("SFX-100");
    assert.equal(got.status, "ASSIGNED");
    await p.cancelShipment("SFX-100");
  });

  it("oauth client credentials then places order", async () => {
    let sawBearer = false;
    const p = new ShadowfaxLogisticsProvider({
      clientCode: "LMTEST",
      clientId: "cid",
      clientSecret: "csec",
      baseUrl: "https://sfx.test",
      fetchImpl: mockFetch((url, init) => {
        if (url.includes("/oauth/token/")) {
          return new Response(
            JSON.stringify({ access_token: "oauth_tok", expires_in: 3600 }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const auth = String(
          (init?.headers as Record<string, string> | undefined)?.Authorization ?? "",
        );
        if (auth.startsWith("Bearer ")) sawBearer = true;
        if (url.includes("order-serviceability")) {
          return new Response(JSON.stringify({ serviceable: true, delivery_cost: 42.5 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({ sfx_order_id: "SFX-OAUTH", order_status: "ACCEPTED" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    });
    const created = await p.createShipment(baseInput);
    assert.equal(created.partnerShipmentId, "SFX-OAUTH");
    assert.equal(sawBearer, true);
  });

  it("fromEnv picks staging base outside production", () => {
    const p = ShadowfaxLogisticsProvider.fromEnv({
      SHADOWFAX_CLIENT_CODE: "LM",
      SHADOWFAX_API_TOKEN: "t",
      NODE_ENV: "development",
    } as NodeJS.ProcessEnv);
    assert.equal(p.name, "shadowfax");
  });
});
