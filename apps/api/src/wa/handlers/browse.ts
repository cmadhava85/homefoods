import {
  parseMenuCommand,
  parsePickNumber,
  parseSaveAddressCommand,
} from "@localmeals/adapters";
import { getKitchenMenu, listKitchens } from "../../services/orders.js";
import { httpStatusForError, publicErrorMessage } from "../../httpErrors.js";
import { localizedDishName, type Locale } from "@localmeals/i18n";
import type { WaSession } from "../session.js";

export async function handleBrowse(s: WaSession): Promise<object> {
  const {
    db, from, text, intent, wa, mobile, replies, waSafe, wt,
    customerServicePin, askForArea, resolveWaDeliveryAddress, sendKitchenMenuWa, placeOrRequestLunch,
    ensureCustomerUser, clearWaSession, getWaSession, setWaSession,
  } = s;
  let { waLocale } = { waLocale: s.waLocale };
  const setLocale = (v: Locale) => { s.waLocale = v; waLocale = v; };

  if (intent === "CHECKOUT_BACK") {
    const checkout = await getWaSession(db, mobile);
    if (!checkout) {
      await wa.send({
        to: from,
        body: wt("wa.checkoutNoSession"),
        buttons: ["Menu", "Help"],
      });
      return { ok: true, intent, error: "no_checkout", replies: replies() };
    }
    if (checkout.step === "PICK_ITEM" || checkout.step === "PICK_KITCHEN") {
      return handleBrowse({ ...s, intent: "MENU", text: "Menu" });
    }
    const previousStep =
      checkout.step === "PICK_QUANTITY"
        ? "PICK_ITEM"
        : checkout.step === "PICK_FULFILLMENT"
          ? "PICK_QUANTITY"
          : checkout.step === "PICK_ADDRESS" ||
            checkout.step === "PICK_REVIEW" ||
            checkout.step === "AWAIT_ADDRESS"
          ? "PICK_FULFILLMENT"
          : null;
    if (!previousStep) {
      await wa.send({
        to: from,
        body: wt("wa.checkoutNoSession"),
        buttons: ["Menu", "Help"],
      });
      return { ok: true, intent, error: "bad_checkout_step", replies: replies() };
    }
    await setWaSession(db, mobile, previousStep, checkout.payload);
    return handleBrowse({ ...s, intent: "PICK", text: "Continue" });
  }

  if (intent === "CHECKOUT_CONFIRM") {
    const checkout = await getWaSession(db, mobile);
    if (checkout?.step !== "PICK_REVIEW" || !checkout.payload.cookSlug) {
      await wa.send({
        to: from,
        body: wt("wa.checkoutNoSession"),
        buttons: ["Menu", "Orders"],
      });
      return { ok: true, intent, error: "no_review", replies: replies() };
    }
    return placeOrRequestLunch({
      intent: checkout.payload.forceLate ? "LATE" : "ORDER",
      slug: checkout.payload.cookSlug,
      itemIndex: checkout.payload.itemIndex,
      menuItemId: checkout.payload.menuItemId,
      menuItemName: checkout.payload.menuItemName,
      menuItemPricePaise: checkout.payload.menuItemPricePaise,
      serviceDate: checkout.payload.serviceDate,
      addressLabel: checkout.payload.addressLabel,
      qty: checkout.payload.quantity ?? 1,
      forceLate: Boolean(checkout.payload.forceLate),
      fulfillmentMode: checkout.payload.fulfillmentMode,
      payerMobile: checkout.payload.payerMobile ?? null,
      expectedChargePaise: checkout.payload.expectedChargePaise,
      expectedCreditPaise: checkout.payload.expectedCreditPaise,
      confirmed: true,
    });
  }

  if (intent === "CHECKOUT_EDIT") {
    const checkout = await getWaSession(db, mobile);
    if (!checkout?.payload.cookSlug) {
      await wa.send({
        to: from,
        body: wt("wa.checkoutNoSession"),
        buttons: ["Menu", "Orders"],
      });
      return { ok: true, intent, error: "no_checkout", replies: replies() };
    }
    await clearWaSession(db, mobile);
    return sendKitchenMenuWa(
      checkout.payload.cookSlug,
      checkout.payload.serviceDate,
      wt("wa.checkoutEdit"),
    );
  }

  if (intent === "REORDER") {
    return await waSafe("REORDER", async () => {
      const rows = await db.query.orders.findMany({
        where: (t, { eq: e }) => e(t.customerMobile, mobile),
        orderBy: (t, { desc: d }) => [d(t.createdAt)],
        limit: 20,
      });
      const last = rows.find((o) =>
        ["DELIVERED", "PAID", "COOKING", "PACKED", "DISPATCHED"].includes(o.status),
      );
      if (!last) {
        await wa.send({
          to: from,
          body: wt("wa.startWithMenu"),
          buttons: ["Menu", "Orders"],
        });
        return { ok: true, intent, empty: true, replies: replies() };
      }
      const cook = await db.query.cookProfiles.findFirst({
        where: (t, { eq: e }) => e(t.id, last.cookId),
      });
      if (!cook) {
        await wa.send({
          to: from,
          body: wt("wa.startWithMenu"),
          buttons: ["Menu"],
        });
        return { ok: true, intent, error: "no_kitchen", replies: replies() };
      }
      return sendKitchenMenuWa(cook.slugHandle);
    });
  }

  if (intent === "PICK") {
    return await waSafe("PICK", async () => {
      const n = parsePickNumber(text);
      const session = await getWaSession(db, mobile);
      if (!session) {
        await wa.send({
          to: from,
          body: wt("wa.startWithMenu"),
          buttons: ["Menu"],
        });
        return { ok: true, intent, error: "no_session", replies: replies() };
      }

      if (n == null) {
        if (session.step === "PICK_REVIEW" && session.payload.cookSlug) {
          return placeOrRequestLunch({
            intent: session.payload.forceLate ? "LATE" : "ORDER",
            slug: session.payload.cookSlug,
            itemIndex: session.payload.itemIndex,
            menuItemId: session.payload.menuItemId,
            menuItemName: session.payload.menuItemName,
            menuItemPricePaise: session.payload.menuItemPricePaise,
            serviceDate: session.payload.serviceDate,
            addressLabel: session.payload.addressLabel,
            qty: session.payload.quantity ?? 1,
            forceLate: Boolean(session.payload.forceLate),
            fulfillmentMode: session.payload.fulfillmentMode,
            payerMobile: session.payload.payerMobile ?? null,
          });
        }
        if (session.step === "PICK_ADDRESS") {
          const addresses = await (
            await import("../../services/addresses.js")
          ).listAddressesForMobile(db, mobile);
          await wa.send({
            to: from,
            body: [
              wt("wa.pickAddressNumber"),
              ...addresses.map((address, i) => `${i + 1}. ${address.label} — ${address.line1}`),
              wt("wa.checkoutNavHint"),
            ].join("\n"),
            list: {
              buttonText: wt("wa.listChooseAddress"),
              sections: [{
                rows: [
                  ...addresses.slice(0, 9).map((address, i) => ({
                    id: String(i + 1),
                    title: address.label,
                    description: address.line1.slice(0, 72),
                  })),
                  { id: "Back", title: wt("wa.listBack") },
                ],
              }],
            },
          });
          return { ok: true, intent, continued: true, replies: replies() };
        }
        const prompt =
          session.step === "PICK_ITEM"
            ? {
              body: [
                wt("wa.startWithMenu"),
                ...(session.payload.items ?? []).map(
                  (item) => `${item.n}. ${item.name} · ₹${(item.pricePaise / 100).toFixed(0)}`,
                ),
                wt("wa.checkoutNavHint"),
              ].join("\n"),
                list: {
                  buttonText: wt("wa.listChoosePlate"),
                  sections: [{
                  rows: [
                    ...(session.payload.items ?? []).slice(0, 9).map((item) => ({
                      id: String(item.n),
                      title: item.name.slice(0, 24),
                      description: `₹${(item.pricePaise / 100).toFixed(0)}`,
                    })),
                    { id: "Back", title: wt("wa.listBack") },
                  ],
                  }],
                },
              }
            : session.step === "PICK_QUANTITY"
            ? {
              body: `${wt("wa.chooseQuantity")}\n${wt("wa.checkoutNavHint")}`,
                list: {
                  buttonText: wt("wa.listChooseQuantity"),
                  sections: [{
                  rows: [
                    ...[1, 2, 3].map((qty) => ({
                      id: String(qty),
                      title: wt(qty === 1 ? "wa.quantity.one" : "wa.quantity.many", { qty }),
                    })),
                    { id: "Back", title: wt("wa.listBack") },
                  ],
                  }],
                },
              }
            : session.step === "PICK_FULFILLMENT"
              ? {
                body: `${wt("wa.chooseFulfillment")}\n${wt("wa.checkoutNavHint")}`,
                  list: {
                    buttonText: wt("wa.listChooseFulfillment"),
                    sections: [{
                      rows: [
                        { id: "1", title: wt("wa.fulfillment.delivery") },
                        { id: "2", title: wt("wa.fulfillment.pickup") },
                        { id: "3", title: wt("wa.fulfillment.arrange") },
                      { id: "Back", title: wt("wa.listBack") },
                      ],
                    }],
                  },
                }
                : session.step === "AWAIT_ADDRESS"
                    ? {
                        body: [
                          "Save a delivery address:",
                          "Save HOME Tower 3, Flat 1204, OMR",
                        wt("wa.checkoutNavHint"),
                        ].join("\n"),
                        buttons: ["Addresses", "Menu"],
                      }
                    : null;
        if (prompt) {
          await wa.send({ to: from, ...prompt });
          return { ok: true, intent, continued: true, replies: replies() };
        }
        await wa.send({
          to: from,
          body: wt("wa.startWithMenu"),
          buttons: ["Menu"],
        });
        return { ok: true, intent, error: "bad_pick", replies: replies() };
      }

      if (session.step === "PICK_KITCHEN") {
        const kitchen = session.payload.kitchens?.find((k) => k.n === n);
        if (!kitchen) {
          await wa.send({
            to: from,
            body: wt("wa.pickKitchenRange", { max: session.payload.kitchens?.length ?? 0 }),
            buttons: ["Menu"],
          });
          return { ok: true, intent, error: "bad_pick", replies: replies() };
        }
        return sendKitchenMenuWa(kitchen.slug);
      }

      if (session.step === "PICK_ITEM") {
        const item = session.payload.items?.find((i) => i.n === n);
        const slug = session.payload.cookSlug;
        if (!item || !slug) {
          await wa.send({
            to: from,
            body: wt("wa.itemNotOnList"),
            buttons: ["Menu"],
          });
          return { ok: true, intent, error: "bad_pick", replies: replies() };
        }
        await setWaSession(db, mobile, "PICK_QUANTITY", {
          ...session.payload,
          itemIndex: n,
          menuItemId: item.menuItemId,
          menuItemName: item.name,
          menuItemPricePaise: item.pricePaise,
        });
        await wa.send({
          to: from,
          body: `${item.name} · ₹${(item.pricePaise / 100).toFixed(0)}\n\n${wt("wa.chooseQuantity")}\n${wt("wa.checkoutNavHint")}`,
          list: {
            buttonText: wt("wa.listChooseQuantity"),
            sections: [{
              rows: [
                ...[1, 2, 3].map((qty) => ({
                  id: String(qty),
                  title: wt(qty === 1 ? "wa.quantity.one" : "wa.quantity.many", { qty }),
                })),
                { id: "Back", title: wt("wa.listBack") },
              ],
            }],
          },
        });
        return { ok: true, intent, item: item.name, needQuantity: true, replies: replies() };
      }

      if (session.step === "PICK_QUANTITY") {
        if (n > 3) {
          await wa.send({
            to: from,
            body: wt("wa.checkoutQtyInvalid"),
            buttons: ["Menu"],
          });
          return { ok: true, intent, error: "bad_quantity", replies: replies() };
        }
        await setWaSession(db, mobile, "PICK_FULFILLMENT", {
          ...session.payload,
          quantity: n,
        });
        await wa.send({
          to: from,
          body: `${wt("wa.chooseFulfillment")}\n${wt("wa.checkoutNavHint")}`,
          list: {
            buttonText: wt("wa.listChooseFulfillment"),
            sections: [{
              rows: [
                { id: "1", title: wt("wa.fulfillment.delivery") },
                { id: "2", title: wt("wa.fulfillment.pickup") },
                { id: "3", title: wt("wa.fulfillment.arrange") },
                { id: "Back", title: wt("wa.listBack") },
              ],
            }],
          },
        });
        return { ok: true, intent, quantity: n, needFulfillment: true, replies: replies() };
      }

      if (session.step === "PICK_FULFILLMENT") {
        const fulfillmentMode =
          n === 1 ? "DELIVERY" : n === 2 ? "PICKUP" : n === 3 ? "CUSTOMER_ARRANGE" : undefined;
        if (!fulfillmentMode) {
          await wa.send({
            to: from,
            body: wt("wa.chooseFulfillment"),
            buttons: ["Menu"],
          });
          return { ok: true, intent, error: "bad_fulfillment", replies: replies() };
        }
        return placeOrRequestLunch({
          intent: session.payload.forceLate ? "LATE" : "ORDER",
          slug: session.payload.cookSlug ?? "",
          itemIndex: session.payload.itemIndex,
          menuItemId: session.payload.menuItemId,
          menuItemName: session.payload.menuItemName,
          menuItemPricePaise: session.payload.menuItemPricePaise,
          serviceDate: session.payload.serviceDate,
          qty: session.payload.quantity ?? 1,
          forceLate: Boolean(session.payload.forceLate),
          fulfillmentMode,
          payerMobile: session.payload.payerMobile ?? null,
        });
      }

      if (session.step === "PICK_ADDRESS") {
        const list = (await import("../../services/addresses.js")).listAddressesForMobile;
        const addresses = await list(db, mobile);
        const chosen = addresses[n - 1];
        const slug = session.payload.cookSlug;
        const itemIndex = session.payload.itemIndex ?? 1;
        if (!chosen || !slug) {
          await wa.send({
            to: from,
            body: wt("wa.pickAddressNumber"),
            buttons: ["Addresses", "Menu"],
          });
          return { ok: true, intent, error: "bad_pick", replies: replies() };
        }
        return placeOrRequestLunch({
          intent: session.payload.forceLate ? "LATE" : "ORDER",
          slug,
          itemIndex,
          menuItemId: session.payload.menuItemId,
          menuItemName: session.payload.menuItemName,
          menuItemPricePaise: session.payload.menuItemPricePaise,
          serviceDate: session.payload.serviceDate,
          qty: session.payload.quantity ?? 1,
          addressLabel: chosen.label as "HOME" | "OFFICE" | "OTHER",
          forceLate: Boolean(session.payload.forceLate),
          fulfillmentMode: (await import("@localmeals/domain")).normalizeFulfillmentMode(
            session.payload.fulfillmentMode,
          ),
          payerMobile: session.payload.payerMobile ?? null,
        });
      }

      await wa.send({
        to: from,
        body: wt("wa.sessionExpired"),
        buttons: ["Menu"],
      });
      await clearWaSession(db, mobile);
      return { ok: true, intent, error: "expired", replies: replies() };
    });
  }

  if (intent === "MENU") {
    return await waSafe("MENU", async () => {
      const { slug } = parseMenuCommand(text);
      if (slug) {
        return sendKitchenMenuWa(slug);
      }

      const servicePin = await customerServicePin();
      if (!servicePin) return askForArea("MENU");
      const kitchens = await listKitchens(db, servicePin);
      if (!kitchens.length) {
        await wa.send({
          to: from,
          body: wt("wa.noLiveKitchens"),
          buttons: ["Help"],
        });
        return { ok: true, intent, empty: true, replies: replies() };
      }

      // One kitchen nearby → skip straight to plates (fewer taps)
      if (kitchens.length === 1) {
        return sendKitchenMenuWa(kitchens[0].slugHandle);
      }

      const kitchenOpts = kitchens.map((k, i) => ({
        n: i + 1,
        slug: k.slugHandle,
        name: k.kitchenName,
      }));
      await setWaSession(db, mobile, "PICK_KITCHEN", { kitchens: kitchenOpts });

      const blocks: string[] = [
        wt("wa.kitchensNearYou"),
        wt("wa.replyNumberOrTap"),
        "",
      ];
      const kitchenRows = [];
      for (const k of kitchenOpts) {
        const menu = await getKitchenMenu(db, k.slug);
        const plate = menu?.menus?.[0];
        blocks.push(
          `${k.n}. *${k.name}*${plate ? ` — ${localizedDishName(waLocale, plate)} ₹${(plate.pricePaise / 100).toFixed(0)}` : wt("wa.noPlateYet")}`,
        );
        kitchenRows.push({
          id: `Menu ${k.slug}`,
          title: k.name.slice(0, 24),
          description: plate
            ? `${localizedDishName(waLocale, plate)} · ₹${(plate.pricePaise / 100).toFixed(0)}`.slice(0, 72)
            : wt("wa.noPlateYet").slice(0, 72),
        });
      }
      blocks.push("", wt("wa.thenPickDish"));
      await wa.send({
        to: from,
        body: blocks.join("\n"),
        list: {
        buttonText: wt("wa.listChooseKitchen"),
          sections: [{
            rows: kitchenRows.slice(0, 10),
          }],
        },
      });
      return { ok: true, intent, replies: replies() };
    });
  }

  if (intent === "ADDRESSES") {
    return await waSafe("ADDRESSES", async () => {

    const { listAddressesForMobile } = await import("../../services/addresses.js");
    const list = await listAddressesForMobile(db, mobile);
    if (!list.length) {
      await wa.send({
        to: from,
        body: wt("wa.noAddresses"),
        buttons: ["Menu", "Help"],
      });
      return { ok: true, intent, empty: true, replies: replies() };
    }
    await wa.send({
      to: from,
      body: [
        wt("wa.addressesTitle"),
        ...list.map((a) => `• ${a.label} — ${a.line1} · ${a.pinCode}`),
        "",
        wt("wa.orderWithLabel"),
      ].join("\n"),
      buttons: ["Menu", "Help"],
    });
    return { ok: true, intent, replies: replies() };
        });
  }

  if (intent === "SAVE_ADDRESS") {
    const parsed = parseSaveAddressCommand(text);
    if (!parsed.label || !parsed.line1) {
      await wa.send({
        to: from,
        body: "Format: Save HOME <full address>\nExample: Save HOME Tower 3, Flat 1204, OMR",
        buttons: ["Addresses", "Menu"],
      });
      return { ok: true, intent, error: "bad_format", replies: replies() };
    }
    try {
      // PIN typed in the address wins; else the customer's saved area; never assume one.
      const typedPin = parsed.line1.match(/(?<!\d)\d{6}(?!\d)/)?.[0] ?? null;
      const pin = typedPin ?? (await customerServicePin());
      if (!pin) {
        await wa.send({ to: from, body: wt("wa.addressNeedsPin"), buttons: ["Help"] });
        return { ok: true, intent, error: "need_pin", replies: replies() };
      }
      const { createAddress } = await import("../../services/addresses.js");
      const row = await createAddress(db, {
        mobile,
        label: parsed.label,
        line1: parsed.line1,
        pinCode: pin,
        isDefault: parsed.label === "HOME",
      });
      const pending = await getWaSession(db, mobile);
      if (
        pending?.step === "AWAIT_ADDRESS" &&
        pending.payload.cookSlug &&
        pending.payload.itemIndex
      ) {
        return placeOrRequestLunch({
          intent: pending.payload.forceLate ? "LATE" : "ORDER",
          slug: pending.payload.cookSlug,
          itemIndex: pending.payload.itemIndex,
          menuItemId: pending.payload.menuItemId,
          menuItemName: pending.payload.menuItemName,
          menuItemPricePaise: pending.payload.menuItemPricePaise,
          serviceDate: pending.payload.serviceDate,
          qty: pending.payload.quantity ?? 1,
          addressLabel: row.label as "HOME" | "OFFICE" | "OTHER",
          forceLate: Boolean(pending.payload.forceLate),
          fulfillmentMode: pending.payload.fulfillmentMode,
          payerMobile: pending.payload.payerMobile ?? null,
        });
      }
      await wa.send({
        to: from,
        body: `Saved ${row.label}: ${row.line1}\n\nTap Menu to pick a kitchen — we’ll use this address.`,
        buttons: ["Menu", "Addresses"],
      });
      return { ok: true, intent, addressId: row.id, replies: replies() };
    } catch (e) {
      if (httpStatusForError(e) >= 500) throw e;
      await wa.send({
        to: from,
        body: publicErrorMessage(e, waLocale),
        buttons: ["Addresses", "Menu"],
      });
      return { ok: true, intent, error: publicErrorMessage(e, waLocale), replies: replies() };
    }
  }

  return { ok: true, intent, unhandled: true as const, replies: replies() };
}
