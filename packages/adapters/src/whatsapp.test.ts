import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  parseAreaCommand,
  extractInboundWhatsApp,
  extractWhatsAppWebhook,
  isNonRetryableWhatsAppError,
  isWhatsAppConfigured,
  MetaWhatsAppProvider,
  MockWhatsAppProvider,
  parseCancelCommand,
  parseCookOrderAction,
  parseCookMenuAdd,
  parseDeliverCommand,
  parseLateDecideCommand,
  parseMenuCommand,
  parseOrderCommand,
  parsePayCommand,
  parseReviewCommand,
  parseSaveAddressCommand,
  parseWeekCommand,
  parseWhatsAppIntent,
  canonicalWaCommand,
} from "./whatsapp.js";

describe("order-id commands accept real (hex) public ids", () => {
  // publicId() / checkoutPublicId() generate LM-/CHK- + 10 hex chars, e.g. LM-72A1417C34.
  it("Cancel / Pay with LM- and CHK- hex ids (any case)", () => {
    assert.deepEqual(parseCancelCommand("Cancel LM-72A1417C34"), { publicId: "LM-72A1417C34" });
    assert.deepEqual(parseCancelCommand("cancel chk-0f3a9b2c1d"), { checkoutId: "CHK-0F3A9B2C1D" });
    assert.deepEqual(parseCancelCommand("Cancel order"), {});
    assert.deepEqual(parsePayCommand("Pay LM-72A1417C34"), { publicId: "LM-72A1417C34" });
    assert.deepEqual(parsePayCommand("pay CHK-0F3A9B2C1D"), { checkoutId: "CHK-0F3A9B2C1D" });
  });

  it("Delivered / Accept late / Review with hex ids", () => {
    assert.equal(parseDeliverCommand("Delivered LM-AB12CD34EF").publicId, "LM-AB12CD34EF");
    assert.equal(parseLateDecideCommand("Accept late lm-ab12cd34ef").publicId, "LM-AB12CD34EF");
    assert.deepEqual(parseReviewCommand("Review LM-AB12CD34EF 5 lovely"), {
      publicId: "LM-AB12CD34EF",
      rating: 5,
      comment: "lovely",
    });
  });
});

describe("canonicalWaCommand (Tamil / Tanglish aliases)", () => {
  it("rewrites the command word and keeps the order id", () => {
    assert.equal(canonicalWaCommand("ரத்து LM-AB12"), "cancel LM-AB12");
    assert.equal(canonicalWaCommand("ரத்து செய்"), "cancel");
    assert.equal(canonicalWaCommand("Pack aachu LM-77"), "packed LM-77");
    assert.equal(canonicalWaCommand("நிலை 2"), "status 2");
    assert.equal(canonicalWaCommand("என் ஆர்டர்கள்"), "orders");
    assert.equal(canonicalWaCommand("ஏற்று: LM-9"), "accept LM-9");
  });

  it("leaves other text alone (no partial-word matches)", () => {
    assert.equal(canonicalWaCommand("Rathulam street"), "Rathulam street");
    assert.equal(canonicalWaCommand("Sambar rice"), "Sambar rice");
  });

  it("aliases reach the right intents", () => {
    assert.equal(parseWhatsAppIntent(canonicalWaCommand("ரத்து")).intent, "CANCEL");
    assert.equal(parseWhatsAppIntent(canonicalWaCommand("பணம் செலுத்து")).intent, "PAY");
    assert.equal(parseWhatsAppIntent(canonicalWaCommand("nilai")).intent, "COOK_STATUS");
    assert.equal(parseWhatsAppIntent(canonicalWaCommand("கொடுத்தாச்சு LM-1")).intent, "COOK_DELIVER");
    assert.equal(parseWhatsAppIntent(canonicalWaCommand("சமையல் LM-1")).intent, "COOK_COOKING");
  });
});

describe("parseWhatsAppIntent", () => {
  it("maps Menu Order Pay Help", () => {
    assert.equal(parseWhatsAppIntent("Menu").intent, "MENU");
    assert.equal(parseWhatsAppIntent("show menu please").intent, "MENU");
    assert.equal(parseWhatsAppIntent("Order csk-homemade-delights").intent, "ORDER");
    assert.equal(parseWhatsAppIntent("order lunch amma-priya").intent, "ORDER");
    assert.equal(parseWhatsAppIntent("csk-homemade-delights").intent, "MENU");
    assert.equal(parseWhatsAppIntent("Pay").intent, "PAY");
    assert.equal(parseWhatsAppIntent("pay now").intent, "PAY");
    assert.equal(parseWhatsAppIntent("Late csk-homemade-delights").intent, "LATE");
    assert.equal(parseWhatsAppIntent("late order amma-priya 2").intent, "LATE");
    assert.equal(parseWhatsAppIntent("Late requests").intent, "COOK_LATE_LIST");
    assert.equal(parseWhatsAppIntent("Accept LM-1234").intent, "COOK_LATE_ACCEPT");
    assert.equal(parseWhatsAppIntent("Decline LM-1234").intent, "COOK_LATE_DECLINE");
    assert.equal(parseWhatsAppIntent("Pay LM-9999").intent, "PAY");
    assert.equal(parseWhatsAppIntent("Cancel").intent, "CANCEL");
    assert.equal(parseWhatsAppIntent("Cancel LM-1234").intent, "CANCEL");
    assert.equal(parseWhatsAppIntent("Orders").intent, "ORDERS");
    assert.equal(parseWhatsAppIntent("Week csk-homemade-delights").intent, "WEEK");
    assert.equal(parseWhatsAppIntent("Follow csk-homemade-delights").intent, "FOLLOW");
    assert.equal(parseWhatsAppIntent("Unfollow csk-homemade-delights").intent, "UNFOLLOW");
    assert.equal(parseWhatsAppIntent("Addresses").intent, "ADDRESSES");
    assert.equal(parseWhatsAppIntent("Save HOME Tower 1").intent, "SAVE_ADDRESS");
    assert.equal(parseWhatsAppIntent("Language Tamil").intent, "LANGUAGE");
    assert.equal(parseWhatsAppIntent("தமிழ்").intent, "LANGUAGE");
    assert.equal(parseWhatsAppIntent("1").intent, "PICK");
    assert.equal(parseWhatsAppIntent("Confirm & pay").intent, "CHECKOUT_CONFIRM");
    assert.equal(parseWhatsAppIntent("Edit order").intent, "CHECKOUT_EDIT");
    assert.equal(parseWhatsAppIntent("Back").intent, "CHECKOUT_BACK");
    assert.equal(parseWhatsAppIntent("Hi").intent, "MENU");
    assert.equal(parseWhatsAppIntent("Help").intent, "HELP");
    assert.equal(parseWhatsAppIntent("need help").intent, "HELP");
    assert.equal(parseWhatsAppIntent("hello").intent, "MENU");
    assert.equal(parseWhatsAppIntent("Family 9876543210").intent, "FAMILY");
    assert.equal(parseWhatsAppIntent("Accept family").intent, "FAMILY_ACCEPT");
    assert.equal(parseWhatsAppIntent("Review LM-1 5 great").intent, "REVIEW");
    assert.equal(parseWhatsAppIntent("Add Sambar rice 80").intent, "COOK_MENU_ADD");
    assert.equal(parseWhatsAppIntent("Post Chicken biryani 120 nonveg").intent, "COOK_MENU_ADD");
    assert.equal(parseWhatsAppIntent("Menu add Idli 40").intent, "COOK_MENU_ADD");
    assert.equal(parseWhatsAppIntent("My menu").intent, "COOK_MENU_LIST");
    assert.equal(parseWhatsAppIntent("Menu today").intent, "COOK_MENU_LIST");
    assert.equal(parseWhatsAppIntent("Skip").intent, "COOK_MENU_SKIP");
    assert.equal(parseWhatsAppIntent("Cancel requests").intent, "COOK_CANCEL_LIST");
    assert.equal(parseWhatsAppIntent("Cook LM-72A1417C34").intent, "COOK_COOKING");
    assert.equal(parseWhatsAppIntent("Pack LM-72A1417C34").intent, "COOK_PACK");
    assert.equal(parseWhatsAppIntent("Ship LM-72A1417C34").intent, "COOK_DISPATCH");
    assert.equal(parseWhatsAppIntent("Cook all 6").intent, "COOK_COOKING");
    assert.equal(parseWhatsAppIntent("Done LM-72A1417C34").intent, "COOK_DELIVER");
  });
});

describe("parseCookOrderAction", () => {
  it("distinguishes per-order actions from explicitly counted batches", () => {
    assert.deepEqual(parseCookOrderAction("Cook LM-72A1417C34"), {
      mode: "ORDER",
      publicId: "LM-72A1417C34",
    });
    assert.deepEqual(parseCookOrderAction("Packed all 6"), { mode: "ALL", count: 6 });
    assert.equal(parseCookOrderAction("Cook all 0"), undefined);
    assert.equal(parseCookOrderAction("Cooking"), undefined);
  });
});

describe("parseCookMenuAdd", () => {
  it("reads name, price, and veg flag", () => {
    assert.deepEqual(parseCookMenuAdd("Add Sambar rice 80"), {
      itemName: "Sambar rice",
      priceRupees: 80,
      isVeg: true,
    });
    assert.deepEqual(parseCookMenuAdd("Post Chicken biryani 120 nonveg"), {
      itemName: "Chicken biryani",
      priceRupees: 120,
      isVeg: false,
    });
    assert.deepEqual(parseCookMenuAdd("Menu add Idli 40 veg"), {
      itemName: "Idli",
      priceRupees: 40,
      isVeg: true,
    });
    assert.deepEqual(parseCookMenuAdd("Add only name"), {});
    assert.deepEqual(parseCookMenuAdd("Order csk-homemade-delights"), {});
  });
});

describe("parseSaveAddressCommand", () => {
  it("reads label and line", () => {
    assert.deepEqual(parseSaveAddressCommand("Save HOME Tower 3, Flat 1204"), {
      label: "HOME",
      line1: "Tower 3, Flat 1204",
    });
    assert.deepEqual(parseSaveAddressCommand("Save address OFFICE: Tidel Park"), {
      label: "OFFICE",
      line1: "Tidel Park",
    });
    assert.deepEqual(parseSaveAddressCommand("Save"), {});
  });
});

describe("parseMenuCommand", () => {
  it("reads optional kitchen slug", () => {
    assert.deepEqual(parseMenuCommand("Menu"), { slug: undefined });
    assert.deepEqual(parseMenuCommand("Menu csk-homemade-delights"), { slug: "csk-homemade-delights" });
    assert.deepEqual(parseMenuCommand("csk-homemade-delights"), { slug: "csk-homemade-delights" });
  });
});

describe("parseOrderCommand", () => {
  it("reads slug and optional item index", () => {
    assert.deepEqual(parseOrderCommand("Order csk-homemade-delights"), {
      slug: "csk-homemade-delights",
      itemIndex: undefined,
      addressLabel: undefined,
      fulfillmentMode: undefined,
      payerMobile: undefined,
    });
    assert.deepEqual(parseOrderCommand("order lunch amma-priya 2"), {
      slug: "amma-priya",
      itemIndex: 2,
      addressLabel: undefined,
      fulfillmentMode: undefined,
      payerMobile: undefined,
    });
    assert.deepEqual(parseOrderCommand("Order csk-homemade-delights 1 HOME"), {
      slug: "csk-homemade-delights",
      itemIndex: 1,
      addressLabel: "HOME",
      fulfillmentMode: undefined,
      payerMobile: undefined,
    });
    assert.deepEqual(parseOrderCommand("Order csk-homemade-delights 1 PICKUP PAY 9876543210"), {
      slug: "csk-homemade-delights",
      itemIndex: 1,
      addressLabel: undefined,
      fulfillmentMode: "PICKUP",
      payerMobile: "9876543210",
    });
    assert.deepEqual(parseOrderCommand("Order csk-homemade-delights 1 HOME ARRANGE"), {
      slug: "csk-homemade-delights",
      itemIndex: 1,
      addressLabel: "HOME",
      fulfillmentMode: "CUSTOMER_ARRANGE",
      payerMobile: undefined,
    });
    assert.deepEqual(parseOrderCommand("csk-homemade-delights"), {});
  });
});

describe("parseWeekCommand", () => {
  it("reads meal type for advance / week carts", () => {
    assert.deepEqual(parseWeekCommand("Week csk-homemade-delights"), { slug: "csk-homemade-delights" });
    assert.deepEqual(parseWeekCommand("Week csk-homemade-delights lunch"), {
      slug: "csk-homemade-delights",
      mealType: "LUNCH",
      addressLabel: undefined,
      fulfillmentMode: undefined,
      payerMobile: undefined,
    });
    assert.deepEqual(parseWeekCommand("Week csk-homemade-delights L all"), {
      slug: "csk-homemade-delights",
      mealType: "LUNCH",
      addressLabel: undefined,
      fulfillmentMode: undefined,
      payerMobile: undefined,
      all: true,
      itemIndex: 1,
    });
    assert.deepEqual(parseWeekCommand("Week csk-homemade-delights dinner Mon Wed"), {
      slug: "csk-homemade-delights",
      mealType: "DINNER",
      addressLabel: undefined,
      fulfillmentMode: undefined,
      payerMobile: undefined,
      dayTokens: ["mon", "wed"],
      itemIndex: 1,
    });
    assert.deepEqual(parseWeekCommand("Week csk-homemade-delights L all HOME"), {
      slug: "csk-homemade-delights",
      mealType: "LUNCH",
      addressLabel: "HOME",
      fulfillmentMode: undefined,
      payerMobile: undefined,
      all: true,
      itemIndex: 1,
    });
    assert.deepEqual(parseWeekCommand("Week csk-homemade-delights L all HOME ARRANGE"), {
      slug: "csk-homemade-delights",
      mealType: "LUNCH",
      addressLabel: "HOME",
      fulfillmentMode: "CUSTOMER_ARRANGE",
      payerMobile: undefined,
      all: true,
      itemIndex: 1,
    });
    assert.deepEqual(parseWeekCommand("Week csk-homemade-delights L all PICKUP"), {
      slug: "csk-homemade-delights",
      mealType: "LUNCH",
      addressLabel: undefined,
      fulfillmentMode: "PICKUP",
      payerMobile: undefined,
      all: true,
      itemIndex: 1,
    });
  });
});

describe("MockWhatsAppProvider", () => {
  it("records outbound and verifies token", async () => {
    const wa = new MockWhatsAppProvider();
    const sent = await wa.send({ to: "+9198", body: "hi", buttons: ["Ok"] });
    assert.match(sent.messageId, /^wa_mock_/);
    assert.equal(wa.sent.length, 1);
    assert.equal(wa.sent[0].to, "+9198");

    process.env.WHATSAPP_VERIFY_TOKEN = "localmeals-dev";
    assert.equal(wa.verifyWebhook({ "hub.verify_token": "localmeals-dev" }), true);
    assert.equal(wa.verifyWebhook({ "hub.verify_token": "wrong" }), false);
  });
});

describe("extractInboundWhatsApp", () => {
  it("reads simulator and Meta button taps", () => {
    assert.deepEqual(extractInboundWhatsApp({ from: "+9198", text: "Menu" }), {
      from: "+9198",
      text: "Menu",
    });
    const meta = extractInboundWhatsApp({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    id: "wamid.TEST_ORDERS",
                    from: "919840111111",
                    type: "interactive",
                    interactive: {
                      button_reply: { title: "Orders", id: "btn_0_Orders" },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    assert.equal(meta.from, "+919840111111");
    assert.equal(meta.text, "Orders");
    assert.equal(meta.messageId, "wamid.TEST_ORDERS");
    assert.equal(meta.locale, undefined);

    const idOnly = extractInboundWhatsApp({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: "919840111111",
                    type: "interactive",
                    interactive: { button_reply: { id: "btn_1_Orders" } },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    assert.equal(idOnly.text, "Orders");
  });

  it("includes locale only when non-blank; omits blank/whitespace/undefined", () => {
    assert.deepEqual(extractInboundWhatsApp({ from: "+9198", text: "Hi", locale: "ta" }), {
      from: "+9198",
      text: "Hi",
      locale: "ta",
    });
    assert.deepEqual(extractInboundWhatsApp({ from: "+9198", text: "Hi", locale: "  en  " }), {
      from: "+9198",
      text: "Hi",
      locale: "en",
    });
    const blank = extractInboundWhatsApp({ from: "+9198", text: "Hi", locale: "" });
    assert.equal(blank.locale, undefined);
    assert.ok(!("locale" in blank) || blank.locale === undefined);
    const ws = extractInboundWhatsApp({ from: "+9198", text: "Hi", locale: "   " });
    assert.equal(ws.locale, undefined);
    const missing = extractInboundWhatsApp({ from: "+9198", text: "Hi" });
    assert.equal(missing.locale, undefined);
    assert.ok(!Object.prototype.hasOwnProperty.call(missing, "locale"));
  });

  it("reads mock image and Meta image media id", () => {
    assert.deepEqual(
      extractInboundWhatsApp({
        from: "+919876543211",
        imageUrl: "/uploads/menu-x.jpg",
      }),
      {
        from: "+919876543211",
        text: undefined,
        image: { imageUrl: "/uploads/menu-x.jpg", imageBase64: undefined, mimeType: "image/jpeg" },
      },
    );
    const metaImg = extractInboundWhatsApp({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: "919876543211",
                    type: "image",
                    image: { id: "media_123", mime_type: "image/jpeg", caption: "plate" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    assert.equal(metaImg.from, "+919876543211");
    assert.equal(metaImg.text, "plate");
    assert.equal(metaImg.image?.mediaId, "media_123");
  });

  it("uses the full Meta button id when its visible title is truncated", () => {
    const command = "Order csk-homemade-delights 1";
    const inbound = extractInboundWhatsApp({
      entry: [{
        changes: [{
          value: {
            messages: [{
              from: "919876543211",
              type: "interactive",
              interactive: {
                button_reply: {
                  id: `btn_0_${command}`,
                  title: command.slice(0, 20),
                },
              },
            }],
          },
        }],
      }],
    });

    assert.equal(inbound.text, command);
    const parsed = parseOrderCommand(inbound.text ?? "");
    assert.equal(parsed.slug, "csk-homemade-delights");
    assert.equal(parsed.itemIndex, 1);
  });
});

describe("MetaWhatsAppProvider", () => {
  it("sends more than three quick replies as a list instead of dropping them", async () => {
    const previous = { fetch: globalThis.fetch, phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID, token: process.env.WHATSAPP_ACCESS_TOKEN };
    process.env.WHATSAPP_PHONE_NUMBER_ID = "test-phone";
    process.env.WHATSAPP_ACCESS_TOKEN = "test-token";
    let payload: { type?: string; interactive?: { type: string; action: { sections: Array<{ rows: Array<{ title: string }> }> } } } | undefined;
    globalThis.fetch = (async (_url, init) => {
      payload = JSON.parse(String(init?.body));
      return Response.json({ messages: [{ id: "wamid.test" }] });
    }) as typeof fetch;
    try {
      await new MetaWhatsAppProvider().send({ to: "+919876543211", body: "Pick", buttons: ["A", "B", "C", "D", "E"] });
      assert.equal(payload?.interactive?.type, "list");
      assert.deepEqual(payload?.interactive?.action.sections[0]!.rows.map((r) => r.title), ["A", "B", "C", "D", "E"]);
    } finally {
      globalThis.fetch = previous.fetch;
      process.env.WHATSAPP_PHONE_NUMBER_ID = previous.phoneId;
      process.env.WHATSAPP_ACCESS_TOKEN = previous.token;
    }
  });

  it("supports short customer-facing button labels with full action ids", async () => {
    const previous = {
      fetch: globalThis.fetch,
      phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID,
      token: process.env.WHATSAPP_ACCESS_TOKEN,
    };
    process.env.WHATSAPP_PHONE_NUMBER_ID = "test-phone";
    process.env.WHATSAPP_ACCESS_TOKEN = "test-token";
    let payload: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url, init) => {
      payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({ messages: [{ id: "wamid.test" }] });
    }) as typeof fetch;
    try {
      const actionId = "Confirm order LM-72A1417C34";
      await new MetaWhatsAppProvider().send({
        to: "+919876543211",
        body: "Review your order",
        replyButtons: [{ id: actionId, title: "Confirm & pay" }],
      });
      assert.ok(payload);
      const button = (
        payload.interactive as {
          action: { buttons: Array<{ reply: { id: string; title: string } }> };
        }
      ).action.buttons[0]!.reply;
      assert.deepEqual(button, { id: actionId, title: "Confirm & pay" });
      const inbound = extractInboundWhatsApp({
        entry: [{
          changes: [{
            value: {
              messages: [{
                from: "919876543211",
                type: "interactive",
                interactive: { button_reply: button },
              }],
            },
          }],
        }],
      });
      assert.equal(inbound.text, actionId);
    } finally {
      globalThis.fetch = previous.fetch;
      if (previous.phoneId === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      else process.env.WHATSAPP_PHONE_NUMBER_ID = previous.phoneId;
      if (previous.token === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
      else process.env.WHATSAPP_ACCESS_TOKEN = previous.token;
    }
  });

  it("sends interactive lists and routes the selected row id", async () => {
    const previous = {
      fetch: globalThis.fetch,
      phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID,
      token: process.env.WHATSAPP_ACCESS_TOKEN,
    };
    process.env.WHATSAPP_PHONE_NUMBER_ID = "test-phone";
    process.env.WHATSAPP_ACCESS_TOKEN = "test-token";
    let payload: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url, init) => {
      payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({ messages: [{ id: "wamid.test" }] });
    }) as typeof fetch;
    try {
      const actionId = "Order csk-homemade-delights 1";
      await new MetaWhatsAppProvider().send({
        to: "+919876543211",
        body: "Choose a plate",
        list: {
          buttonText: "Choose plate",
          sections: [{
            title: "Available today",
            rows: [{ id: actionId, title: "Sambar rice", description: "₹80 · Veg" }],
          }],
        },
      });
      assert.ok(payload);
      const row = (
        payload.interactive as {
          action: {
            sections: Array<{ rows: Array<{ id: string; title: string }> }>;
          };
        }
      ).action.sections[0]!.rows[0]!;
      assert.equal(row.id, actionId);
      const inbound = extractInboundWhatsApp({
        entry: [{
          changes: [{
            value: {
              messages: [{
                from: "919876543211",
                type: "interactive",
                interactive: { list_reply: { id: row.id, title: row.title } },
              }],
            },
          }],
        }],
      });
      assert.equal(inbound.text, actionId);
    } finally {
      globalThis.fetch = previous.fetch;
      if (previous.phoneId === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      else process.env.WHATSAPP_PHONE_NUMBER_ID = previous.phoneId;
      if (previous.token === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
      else process.env.WHATSAPP_ACCESS_TOKEN = previous.token;
    }
  });

  it("round-trips the full button command when Meta limits the visible title", async () => {
    const previous = {
      fetch: globalThis.fetch,
      phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID,
      token: process.env.WHATSAPP_ACCESS_TOKEN,
    };
    process.env.WHATSAPP_PHONE_NUMBER_ID = "test-phone";
    process.env.WHATSAPP_ACCESS_TOKEN = "test-token";
    let payload: Record<string, unknown> | undefined;
    globalThis.fetch = (async (_url, init) => {
      payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Response.json({ messages: [{ id: "wamid.test" }] });
    }) as typeof fetch;
    try {
      const command = "Order csk-homemade-delights 1";
      await new MetaWhatsAppProvider().send({
        to: "+919876543211",
        body: "Choose a plate",
        buttons: [command],
      });
      assert.ok(payload);
      const button = (
        payload.interactive as {
          action: { buttons: Array<{ reply: { id: string; title: string } }> };
        }
      ).action.buttons[0]!.reply;
      assert.equal(button.title, command.slice(0, 20));
      const inbound = extractInboundWhatsApp({
        entry: [{
          changes: [{
            value: {
              messages: [{
                from: "919876543211",
                type: "interactive",
                interactive: { button_reply: button },
              }],
            },
          }],
        }],
      });
      assert.equal(inbound.text, command);
      assert.equal(parseOrderCommand(inbound.text ?? "").slug, "csk-homemade-delights");
    } finally {
      globalThis.fetch = previous.fetch;
      if (previous.phoneId === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      else process.env.WHATSAPP_PHONE_NUMBER_ID = previous.phoneId;
      if (previous.token === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
      else process.env.WHATSAPP_ACCESS_TOKEN = previous.token;
    }
  });

  it("verifies X-Hub-Signature-256", () => {
    process.env.WHATSAPP_APP_SECRET = "app_secret";
    const wa = new MetaWhatsAppProvider();
    const raw = '{"object":"whatsapp_business_account"}';
    const hex = createHmac("sha256", "app_secret").update(raw).digest("hex");
    assert.equal(
      wa.verifyIncomingSignature({ "x-hub-signature-256": `sha256=${hex}` }, raw),
      true,
    );
    assert.equal(
      wa.verifyIncomingSignature({ "x-hub-signature-256": "sha256=deadbeef" }, raw),
      false,
    );
  });
});

describe("isWhatsAppConfigured", () => {
  it("rejects REPLACE_ME placeholders", () => {
    process.env.WHATSAPP_ACCESS_TOKEN = "REPLACE_ME";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "REPLACE_ME";
    process.env.WHATSAPP_VERIFY_TOKEN = "REPLACE_ME";
    process.env.WHATSAPP_APP_SECRET = "REPLACE_ME";
    assert.equal(isWhatsAppConfigured(), false);

    process.env.WHATSAPP_ACCESS_TOKEN = "EAAB…";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "123456";
    process.env.WHATSAPP_VERIFY_TOKEN = "localmeals-verify";
    process.env.WHATSAPP_APP_SECRET = "appsec";
    assert.equal(isWhatsAppConfigured(), true);
  });
});

describe("isNonRetryableWhatsAppError", () => {
  it("detects Meta allowlist / undeliverable codes", () => {
    assert.equal(
      isNonRetryableWhatsAppError(
        new Error("(#131030) Recipient phone number not in allowed list"),
      ),
      true,
    );
    assert.equal(isNonRetryableWhatsAppError(new Error("(#131047) re-engagement")), true);
    assert.equal(isNonRetryableWhatsAppError(new Error("timeout")), false);
  });
});

describe("MetaWhatsAppProvider HTTP errors", () => {
  it("does not invent a successful message id when Meta returns no accepted message", async () => {
    const previousFetch = globalThis.fetch;
    const previousPhone = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const previousToken = process.env.WHATSAPP_ACCESS_TOKEN;
    process.env.WHATSAPP_PHONE_NUMBER_ID = "test-phone";
    process.env.WHATSAPP_ACCESS_TOKEN = "test-token";
    globalThis.fetch = async () => Response.json({ messages: [] });
    try {
      await assert.rejects(new MetaWhatsAppProvider().send({ to: "+919800000001", body: "test" }), /delivery is unconfirmed/);
    } finally {
      globalThis.fetch = previousFetch;
      if (previousPhone == null) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      else process.env.WHATSAPP_PHONE_NUMBER_ID = previousPhone;
      if (previousToken == null) delete process.env.WHATSAPP_ACCESS_TOKEN;
      else process.env.WHATSAPP_ACCESS_TOKEN = previousToken;
    }
  });
  it("preserves (#131030) from 400 body so outbox can park", async () => {
    const prev = {
      MOCK_WHATSAPP: process.env.MOCK_WHATSAPP,
      WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
      WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
      fetch: globalThis.fetch,
    };
    process.env.MOCK_WHATSAPP = "false";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "123456";
    process.env.WHATSAPP_ACCESS_TOKEN = "EAAB…";
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: { message: "Recipient phone number not in allowed list", code: 131030 },
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    try {
      const provider = new MetaWhatsAppProvider();
      await assert.rejects(
        () => provider.send({ to: "+919900000001", body: "hi" }),
        (err: unknown) =>
          err instanceof Error &&
          isNonRetryableWhatsAppError(err) &&
          /#131030\b/.test(err.message),
      );
    } finally {
      if (prev.MOCK_WHATSAPP === undefined) delete process.env.MOCK_WHATSAPP;
      else process.env.MOCK_WHATSAPP = prev.MOCK_WHATSAPP;
      if (prev.WHATSAPP_PHONE_NUMBER_ID === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
      else process.env.WHATSAPP_PHONE_NUMBER_ID = prev.WHATSAPP_PHONE_NUMBER_ID;
      if (prev.WHATSAPP_ACCESS_TOKEN === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
      else process.env.WHATSAPP_ACCESS_TOKEN = prev.WHATSAPP_ACCESS_TOKEN;
      globalThis.fetch = prev.fetch;
    }
  });

  describe("Meta webhook batches", () => {
    it("extracts every entry/change/message and the delivery failures in the same envelope", () => {
      const msg = (id: string) => ({ id, from: "919800000001", text: { body: "Menu" } });
      const result = extractWhatsAppWebhook({
        entry: [
          { changes: [{ value: { messages: [msg("a"), msg("b")] } }, { value: { messages: [msg("c")] } }] },
          { changes: [{ value: { statuses: [{ id: "outgoing", status: "failed", timestamp: "1000", errors: [{ code: 131047 }] }] } }] },
        ],
      });
      assert.deepEqual(result.messages.map((m) => m.messageId), ["a", "b", "c"]);
      assert.equal(result.statuses[0].status, "failed");
      assert.deepEqual(result.statuses[0].errors, [{ code: 131047 }]);
    });

    it("surfaces malformed message/status data instead of acknowledging a dropped item", () => {
      assert.throws(() => extractWhatsAppWebhook({ entry: [{ changes: [{ value: { messages: [{ text: { body: "Menu" } }] } }] }] }), /no sender/);
      assert.throws(() => extractWhatsAppWebhook({ entry: [{ changes: [{ value: { statuses: [{ id: "x" }] } }] }] }), /Invalid WhatsApp delivery/);
    });
  });
});

describe("parseAreaCommand", () => {
  it("recognises area / PIN replies in English and Tamil", () => {
    assert.deepEqual(parseAreaCommand("Area Medavakkam"), { matched: true, query: "Medavakkam" });
    assert.deepEqual(parseAreaCommand("pin: 600129"), { matched: true, query: "600129" });
    assert.deepEqual(parseAreaCommand(" 600129 "), { matched: true, query: "600129" });
    assert.deepEqual(parseAreaCommand("my area is Nanmangalam"), { matched: true, query: "Nanmangalam" });
    assert.deepEqual(parseAreaCommand("பகுதி நன்மங்கலம்"), { matched: true, query: "நன்மங்கலம்" });
    assert.deepEqual(parseAreaCommand("change area"), { matched: true, query: "" });
    assert.equal(parseAreaCommand("areas").matched, false);
    assert.equal(parseAreaCommand("menu").matched, false);
    assert.equal(parseAreaCommand("60012").matched, false);
    assert.equal(parseWhatsAppIntent("Area Velachery").intent, "AREA");
    assert.equal(parseWhatsAppIntent("600100").intent, "AREA");
    assert.equal(parseWhatsAppIntent("2").intent, "PICK");
    assert.equal(parseWhatsAppIntent("Status 2").intent, "COOK_STATUS");
  });
});

describe("extractInboundWhatsApp media types", () => {
  const envelope = (message: Record<string, unknown>) => ({
    entry: [{ changes: [{ value: { messages: [{ from: "919800000001", id: "wamid.x", ...message }] } }] }],
  });
  it("captures shared locations", () => {
    const m = extractInboundWhatsApp(envelope({ type: "location", location: { latitude: 12.93, longitude: 80.17 } }));
    assert.deepEqual(m.location, { lat: 12.93, lng: 80.17 });
    assert.equal(m.from, "+919800000001");
  });
  it("flags voice notes and documents, ignores reactions", () => {
    assert.equal(extractInboundWhatsApp(envelope({ type: "audio", audio: { id: "a" } })).unsupportedType, "audio");
    assert.equal(extractInboundWhatsApp(envelope({ type: "document" })).unsupportedType, "document");
    const reaction = extractInboundWhatsApp(envelope({ type: "reaction", reaction: { emoji: "👍" } }));
    assert.equal(reaction.unsupportedType, undefined);
    assert.equal(reaction.text, undefined);
  });
});

