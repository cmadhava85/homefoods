/**
 * End-to-end WhatsApp bot conversation (mock Meta Cloud API).
 *
 * Covers the customer lunch path over /webhooks/whatsapp plus a few cook
 * intents. Unit intent parsing lives in packages/adapters; live Graph smoke
 * is scripts/smoke-whatsapp.mjs.
 *
 *   node --import tsx --test src/whatsappBot.e2e.test.ts
 */
import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getWhatsAppProvider,
  isMockWhatsApp,
  resetWhatsAppProvider,
} from "@localmeals/adapters";
import { eq, sql } from "drizzle-orm";
import { closeDb, createDb, dailyMenus, orders, waCheckoutSessions } from "@localmeals/db";
import { serviceDateISO } from "@localmeals/domain";
import { buildApp } from "./app.js";
import { enableFeatureFlags, loginCook, OPEN_LUNCH_MEAL_SETTINGS, testMobile } from "./testHelpers.js";

process.env.LUNCH_CUTOFF_HOUR = "23";
process.env.LUNCH_CUTOFF_MINUTE = "59";
process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.MOCK_AUTH = "true";
// Force known verify token for this suite (dotenv may have a live Meta token).
process.env.WHATSAPP_VERIFY_TOKEN = "localmeals-dev";
resetWhatsAppProvider();

type WaReply = { body?: string; list?: unknown };
type WaResult = {
  ok?: boolean;
  intent?: string;
  publicId?: string;
  ticketId?: number;
  addressId?: number;
  gatewayTxnId?: string;
  count?: number;
  needOrderChoice?: boolean;
  needQuantity?: boolean;
  needFulfillment?: boolean;
  review?: boolean;
  replies?: WaReply[];
  error?: string;
  ignored?: boolean;
};

describe("WhatsApp bot e2e", () => {
  const db = createDb();
  const app = buildApp(db);
  let cookHeaders: { authorization: string };

  // New customers have no area; the bot asks once. Most tests start in the seeded kitchen's PIN.
  const withArea = new Set<string>();
  async function wa(from: string, text: string, extra?: Record<string, unknown>): Promise<WaResult> {
    if (!withArea.has(from) && !extra?.skipArea) {
      withArea.add(from);
      await post(from, "Area 600119");
    }
    const { skipArea: _skip, ...rest } = extra ?? {};
    return post(from, text, rest);
  }

  async function post(from: string, text: string, extra?: Record<string, unknown>): Promise<WaResult> {
    const res = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      // Force English so assertions stay stable even if the number was previously Tamil.
      payload: { from, text, locale: "en", ...extra },
    });
    assert.equal(res.statusCode, 200, res.body);
    return res.json() as WaResult;
  }

  function replyBody(r: WaResult): string {
    const body = r.replies?.[0]?.body ?? "";
    assert.ok(body.length > 0, `expected reply body, got ${JSON.stringify(r)}`);
    return body;
  }

  let restoreFlags: () => Promise<void> = async () => {};

  before(async () => {
    await app.ready();
    restoreFlags = await enableFeatureFlags(db, ["area_name_search_enabled", "location_search_enabled", "wa_tamil_commands_enabled"]);
    // OTP rate limits are Postgres-backed and persist across test runs.
    await db.execute(sql`DELETE FROM rate_limit_buckets`);
    cookHeaders = (await loginCook(app, "csk-homemade-delights")).headers;
    const cut = await app.inject({
      method: "PATCH",
      url: "/cooks/csk-homemade-delights/meal-settings/LUNCH",
      headers: cookHeaders,
      payload: OPEN_LUNCH_MEAL_SETTINGS,
    });
    assert.equal(cut.statusCode, 200, cut.body);
    const menu = await app.inject({ method: "GET", url: "/kitchens/csk-homemade-delights/menu" });
    assert.ok(menu.json().menus?.[0], "No menu for csk-homemade-delights — run npm run db:seed");
  });

  after(async () => {
    await app.close();
    await restoreFlags();
    await closeDb(db);
  });

  it("webhook verify challenge", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=localmeals-dev&hub.challenge=e2e-challenge",
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, "e2e-challenge");
  });

  it("rejects bad verify token", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x",
    });
    assert.equal(res.statusCode, 403);
  });

  it("customer journey: Hi → Save → guided checkout → Pay → Orders → Cancel", async () => {
    const from = testMobile("71");
    const mock = getWhatsAppProvider();
    assert.ok(isMockWhatsApp(mock));
    const sentBefore = mock.sent.length;

    // No area yet → the bot asks instead of assuming one, then continues to the menu.
    withArea.add(from);
    const ask = await wa(from, "Hi");
    assert.equal(ask.intent, "AREA_ASK");
    assert.match(replyBody(ask), /area name or 6-digit PIN/i);
    const hi = await wa(from, "Sholinganallur");
    assert.equal(hi.intent, "MENU");
    assert.match(hi.replies?.[0]?.body ?? "", /Area set: .*600119/);
    assert.match(hi.replies?.[1]?.body ?? "", /csk-homemade-delights|kitchen|Menu|Reply/i);

    const unknownArea = await wa(from, "Area Zzzqqq");
    assert.match(replyBody(unknownArea), /couldn’t find “Zzzqqq”/);

    const save = await wa(from, "Save HOME WA Bot E2E Tower 1, Flat 101");
    assert.equal(save.intent, "SAVE_ADDRESS");
    assert.ok(save.addressId);
    assert.match(replyBody(save), /Saved HOME/i);

    const addresses = await wa(from, "Addresses");
    assert.equal(addresses.intent, "ADDRESSES");
    assert.match(replyBody(addresses), /HOME|WA Bot E2E Tower 1/i);

    const ordersBeforeCheckout = await db.query.orders.findMany({
      where: eq(orders.customerMobile, from),
    });
    const kitchenMenu = await wa(from, "Menu csk-homemade-delights");
    assert.equal(kitchenMenu.intent, "MENU");
    assert.match(replyBody(kitchenMenu), /Reply 1|tap below|1\./i);

    const item = await wa(from, "1");
    assert.equal(item.needQuantity, true, JSON.stringify(item));
    const quantity = await wa(from, "1");
    assert.equal(quantity.needFulfillment, true, JSON.stringify(quantity));
    const review = await wa(from, "1");
    assert.equal(review.review, true, JSON.stringify(review));
    assert.equal(review.publicId, undefined, "an order must not exist before confirmation");
    assert.match(replyBody(review), /review|confirm|உறுதி|சரிபார்க்க/i);
    const ordersAtReview = await db.query.orders.findMany({
      where: eq(orders.customerMobile, from),
    });
    assert.equal(ordersAtReview.length, ordersBeforeCheckout.length);

    const pick = await wa(from, "Confirm order");
    assert.ok(["ORDER", "LATE"].includes(pick.intent ?? ""), pick.intent);
    assert.ok(pick.publicId);
    const confirmedOrder = await db.query.orders.findFirst({
      where: eq(orders.publicId, pick.publicId),
    });
    assert.equal(confirmedOrder?.qty, 1);
    assert.equal(confirmedOrder?.fulfillmentMode, "DELIVERY");
    assert.match(replyBody(pick), /Pay |Late request/i);

    const pay = await wa(from, "Pay");
    assert.equal(pay.intent, "PAY");
    assert.equal(pay.publicId, pick.publicId);
    assert.match(replyBody(pay), /Pay |http|plink_|mock/i);

    const ordersReply = await wa(from, "Orders");
    assert.equal(ordersReply.intent, "ORDERS");
    // Public id may live in reply buttons rather than the body copy.
    assert.match(JSON.stringify(ordersReply), new RegExp(pick.publicId!, "i"));

    const cancel = await wa(from, `Cancel ${pick.publicId}`);
    assert.equal(cancel.intent, "CANCEL");
    // Real ids are hex (LM-72A1417C34) — the command must target that order, not fall back to the list.
    assert.equal(cancel.publicId, pick.publicId, replyBody(cancel));
    assert.match(replyBody(cancel), /Cancelled|Asked kitchen/i);

    assert.ok(
      mock.sent.length > sentBefore,
      "MockWhatsAppProvider should record outbound replies",
    );
  });

  it("guided Order slug without prior digit pick", async () => {
    const from = testMobile("72");
    await wa(from, "Save HOME Bot Order Tower 2");
    const review = await wa(from, "Order csk-homemade-delights 1 HOME");
    assert.equal(review.review, true, JSON.stringify(review));
    assert.equal(review.publicId, undefined);
    assert.match(replyBody(review), /review|confirm|உறுதி|சரிபார்க்க/i);
    const order = await wa(from, "Confirm order");
    assert.equal(order.intent, "ORDER", JSON.stringify(order));
    assert.ok(order.publicId, JSON.stringify(order));
    assert.match(replyBody(order), /Deliver to HOME|Pay /i);
  });

  it("asks the customer to reconfirm when the selected plate price changes", async () => {
    const from = testMobile("77");
    await wa(from, "Save HOME WA Menu Change Tower 3");
    const initialMenu = await app.inject({
      method: "GET",
      url: "/kitchens/csk-homemade-delights/menu",
    });
    const item = initialMenu.json().menus[0] as { id: number; pricePaise: number };
    const [savedItem] = await db
      .select()
      .from(dailyMenus)
      .where(eq(dailyMenus.id, item.id));
    assert.ok(savedItem);

    try {
      // Capture the plate price into the checkout session, then change it before confirm.
      await wa(from, "Menu csk-homemade-delights");
      const itemPick = await wa(from, "1");
      assert.equal(itemPick.needQuantity, true, JSON.stringify(itemPick));
      const quantityPick = await wa(from, "1");
      assert.equal(quantityPick.needFulfillment, true, JSON.stringify(quantityPick));
      const review = await wa(from, "1");
      assert.equal(review.review, true, JSON.stringify(review));
      assert.equal(review.publicId, undefined);

      await db
        .update(dailyMenus)
        .set({ pricePaise: item.pricePaise + 100 })
        .where(eq(dailyMenus.id, item.id));

      const staleConfirm = await wa(from, "Confirm order");
      assert.equal(staleConfirm.intent, "MENU");
      assert.equal(staleConfirm.publicId, undefined);
      assert.match(replyBody(staleConfirm), /price changed|updated menu/i);

      const itemPick2 = await wa(from, "1");
      assert.equal(itemPick2.needQuantity, true, JSON.stringify(itemPick2));
      const quantityPick2 = await wa(from, "1");
      assert.equal(quantityPick2.needFulfillment, true, JSON.stringify(quantityPick2));
      const review2 = await wa(from, "1");
      assert.equal(review2.review, true, JSON.stringify(review2));
      const confirmedPick = await wa(from, "Confirm order");
      assert.ok(confirmedPick.publicId, JSON.stringify(confirmedPick));
      const cancelled = await wa(from, `Cancel ${confirmedPick.publicId}`);
      assert.equal(cancelled.publicId, confirmedPick.publicId);
    } finally {
      await db
        .update(dailyMenus)
        .set({ pricePaise: savedItem.pricePaise })
        .where(eq(dailyMenus.id, item.id));
    }
  });

  it("requires an order choice before changing multiple cook orders", async () => {
    const cookMobile = "+919876543210";
    const orderIds: string[] = [];
    for (const suffix of ["78", "79"]) {
      const customer = testMobile(suffix);
      await wa(customer, `Save HOME WA Cook Action ${suffix}`);
      const review = await wa(customer, "Order csk-homemade-delights 1 HOME");
      assert.equal(review.review, true, JSON.stringify(review));
      assert.equal(review.publicId, undefined);
      const created = await wa(customer, "Confirm order");
      assert.ok(created.publicId && created.gatewayTxnId, JSON.stringify(created));
      const paid = await app.inject({
        method: "POST",
        url: "/payments/mock-confirm",
        payload: { gatewayTxnId: created.gatewayTxnId },
      });
      assert.equal(paid.statusCode, 200, paid.body);
      await db
        .update(orders)
        .set({ serviceDate: serviceDateISO() })
        .where(eq(orders.publicId, created.publicId));
      orderIds.push(created.publicId);
    }

    const ambiguous = await wa(cookMobile, "Cooking");
    assert.equal(ambiguous.intent, "COOK_COOKING");
    assert.equal(ambiguous.needOrderChoice, true);
    assert.match(replyBody(ambiguous), /Choose (a specific|one) order/i);

    const dashboard = await wa(cookMobile, "Status");
    assert.equal(dashboard.intent, "COOK_STATUS");
    assert.match(replyBody(dashboard), /New paid:/);
    assert.match(replyBody(dashboard), new RegExp(orderIds[0]!, "i"));
    assert.ok(
      dashboard.replies?.some((reply) => reply.list),
      "dashboard should provide an interactive list of per-order actions",
    );

    const bulk = await wa(cookMobile, "Cook all 2");
    assert.equal(bulk.error, "bulk_action_disabled");
    for (const id of orderIds) {
      const order = await db.query.orders.findFirst({ where: eq(orders.publicId, id) });
      assert.equal(order?.status, "PAID", `${id} must not be changed by an ambiguous batch action`);
    }

    const started = await wa(cookMobile, `Cook ${orderIds[0]}`);
    assert.equal(started.count, 1);
    const first = await db.query.orders.findFirst({
      where: eq(orders.publicId, orderIds[0]!),
    });
    const second = await db.query.orders.findFirst({
      where: eq(orders.publicId, orderIds[1]!),
    });
    assert.equal(first?.status, "COOKING");
    assert.equal(second?.status, "PAID");

    await wa(cookMobile, `Cook ${orderIds[1]}`);
    for (const id of orderIds) {
      for (const command of [`Pack ${id}`, `Ship ${id}`, `Done ${id}`]) {
        await wa(cookMobile, command);
      }
      const completed = await db.query.orders.findFirst({
        where: eq(orders.publicId, id),
      });
      assert.equal(completed?.status, "DELIVERED");
    }
  });

  it("Follow / Unfollow kitchen", async () => {
    const from = testMobile("73");
    const follow = await wa(from, "Follow csk-homemade-delights");
    assert.equal(follow.intent, "FOLLOW");
    assert.match(replyBody(follow), /follow|csk-homemade-delights|kitchen/i);

    const unfollow = await wa(from, "Unfollow csk-homemade-delights");
    assert.equal(unfollow.intent, "UNFOLLOW");
    assert.match(replyBody(unfollow), /unfollow|removed|csk-homemade-delights|ok/i);
  });

  it("Language Tamil then Menu still replies", async () => {
    const from = testMobile("74");
    const lang = await wa(from, "Language Tamil");
    assert.equal(lang.intent, "LANGUAGE");
    const menu = await wa(from, "Menu");
    assert.equal(menu.intent, "MENU");
    assert.ok(replyBody(menu).length > 10);
  });

  it("Help opens a support ticket", async () => {
    const from = testMobile("75");
    const help = await wa(from, "Help lunch never arrived");
    assert.equal(help.intent, "HELP");
    assert.ok(help.ticketId);
    assert.match(replyBody(help), /ticket|help|support|team/i);
  });

  it("answers voice notes with a hint instead of silence", async () => {
    const fromDigits = testMobile("78").replace(/\D/g, "");
    const res = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: {
        object: "whatsapp_business_account",
        entry: [{ changes: [{ value: { messages: [{ from: fromDigits, id: `wamid.voice${fromDigits}`, type: "audio", audio: { id: "m1" } }] } }] }],
      },
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as WaResult;
    assert.equal(body.intent, "UNSUPPORTED_MEDIA");
    assert.match(replyBody(body), /can’t read voice notes/);
  });

  it("shared location sets the area and shows kitchens", async () => {
    const from = testMobile("79");
    const res = await post(from, "", { lat: 12.8985, lng: 80.2305 });
    assert.match(res.replies?.[0]?.body ?? "", /Area set: .*\(600119\)/, JSON.stringify(res));
    assert.equal(res.intent, "MENU");
    const far = await post(testMobile("80"), "", { lat: 28.61, lng: 77.2 });
    assert.equal(far.intent, "LOCATION");
    assert.match(replyBody(far), /don’t have kitchens mapped/);
  });

  it("tells the customer when a checkout timed out", async () => {
    const from = testMobile("81");
    await wa(from, "Menu csk-homemade-delights");
    await db
      .update(waCheckoutSessions)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(waCheckoutSessions.mobileNumber, from));
    const late = await wa(from, "1");
    assert.equal(late.intent, "SESSION_EXPIRED");
    assert.match(replyBody(late), /timed out after 30 minutes/);
  });

  it("Meta Cloud API envelope is accepted", async () => {
    const fromDigits = testMobile("76").replace(/\D/g, "");
    await wa(`+${fromDigits}`, "Help");
    const res = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: {
        object: "whatsapp_business_account",
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    {
                      from: fromDigits,
                      type: "text",
                      text: { body: "Menu" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as WaResult;
    assert.equal(body.intent, "MENU");
    assert.ok(replyBody(body).length > 0);
  });

  it("records Meta delivery-status-only webhooks", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/webhooks/whatsapp",
      payload: {
        object: "whatsapp_business_account",
        entry: [{ changes: [{ value: { statuses: [{ id: "wamid.x", status: "delivered" }] } }] }],
      },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().statusCount, 1);
  });

  it("cook My menu lists plates", async () => {
    const cookMobile = "+919876543210";
    const list = await wa(cookMobile, "My menu");
    assert.equal(list.intent, "COOK_MENU_LIST");
    assert.ok(replyBody(list).length > 5);
  });
});
