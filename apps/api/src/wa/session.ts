import type { Db } from "@localmeals/db";
import {
  canonicalWaCommand,
  getWhatsAppProvider,
  isMockWhatsApp,
  parseWhatsAppIntent,
  type WhatsAppProvider,
} from "@localmeals/adapters";
import {
  createOrder,
  getKitchenMenu,
  getKitchenWeekPlan,
  quoteOrder,
  requestLateOrder,
} from "../services/orders.js";
import { httpStatusForError, publicErrorMessage } from "../httpErrors.js";
import {
  DEFAULT_LOCALE,
  localizedDishName,
  localizedMealPeriod,
  localizedWeekday,
  t as i18nT,
  type Locale,
  type MsgKey,
} from "@localmeals/i18n";
import { isFeatureEnabled, lineGatewayPaise, type FeatureFlagKey } from "@localmeals/domain";

export type WhatsAppInboundInput = {
  db: Db;
  from: string;
  text: string;
  image?: {
    mediaId?: string;
    mimeType?: string;
    imageUrl?: string;
    imageBase64?: string;
  };
  localeHint?: string | null;
  /** Customer tapped "share location". */
  location?: { lat: number; lng: number };
  /** Voice note / video / document … we can't read. */
  unsupportedType?: string;
  whatsapp?: WhatsAppProvider;
};

export type WaSession = Awaited<ReturnType<typeof createWaSession>>;

export async function createWaSession(input: WhatsAppInboundInput) {
  const { db, from, image } = input;
  const { getFeatureFlags } = await import("../services/featureFlags.js");
  const flags = await getFeatureFlags(db);
  const flagOn = (key: FeatureFlagKey) => isFeatureEnabled(flags, key);
  const text = flagOn("wa_tamil_commands_enabled") ? canonicalWaCommand(input.text ?? "") : (input.text ?? "");
  const { intent: textIntent } = parseWhatsAppIntent(text || " ");
  const intent = image ? ("COOK_MENU_PHOTO" as const) : textIntent;
  const wa = input.whatsapp ?? getWhatsAppProvider();
  const sentBefore = isMockWhatsApp(wa) ? wa.sent.length : 0;
  const replies = () =>
    isMockWhatsApp(wa)
      ? wa.sent.slice(sentBefore).map((m) => ({
          body: m.body,
          buttons: m.buttons,
          replyButtons: m.replyButtons,
          list: m.list,
        }))
      : [];
  const mobile = from.startsWith("+") ? from : `+${from}`;

  const { ensureCustomerUser, getCustomerPreferredLocale, getCustomerProfile } =
    await import("../services/profile.js");
  const { clearWaSession, getWaSession, setWaSession } = await import("../services/waSession.js");
  const hint =
    input.localeHint === "en" || input.localeHint === "ta"
      ? input.localeHint
      : null;
  // Simulator localeHint wins so site EN/தமிழ் matches chat; Meta has no hint → profile.
  let waLocale: Locale =
    hint ?? (await getCustomerPreferredLocale(db, mobile)) ?? DEFAULT_LOCALE;

  function wt(key: MsgKey, params?: Record<string, string | number>) {
    return i18nT(waLocale, key, params);
  }

  async function waSafe(
    intentName: string,
    run: () => Promise<object>,
    buttons: string[] = ["Menu", "Help"],
  ): Promise<object> {
    try {
      return await run();
    } catch (e) {
      if (httpStatusForError(e) >= 500) throw e;
      const msg = publicErrorMessage(e, waLocale);
      await wa.send({ to: from, body: msg, buttons });
      return { ok: true, intent: intentName, error: msg, replies: replies() };
    }
  }

  /** Customer's saved PIN, or null when we don't know their area yet (never assume one). */
  async function customerServicePin(): Promise<string | null> {
    try {
      const pin = (await getCustomerProfile(db, mobile)).pinCode;
      if (pin && /^\d{6}$/.test(pin)) return pin;
    } catch (e) {
      if (httpStatusForError(e) >= 500) throw e;
    }
    // Solo launch: one kitchen, so don't ask for an area — use the kitchen's own PIN.
    const { soloKitchenSlug } = await import("../soloKitchen.js");
    const solo = soloKitchenSlug();
    if (!solo) return null;
    const kitchen = await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.slugHandle, solo) });
    return kitchen?.pinCode ?? null;
  }

  /** Ask for area name / PIN; the reply resumes `resumeIntent` (see handlers/area.ts). */
  async function askForArea(resumeIntent = "MENU") {
    await setWaSession(db, mobile, "AWAIT_AREA", { resumeIntent });
    const byName = flagOn("area_name_search_enabled");
    const byLocation = flagOn("location_search_enabled");
    const prompt = byName
      ? byLocation
        ? "wa.areaAsk"
        : "wa.areaAskNoLocation"
      : byLocation
        ? "wa.areaAskPinOrLocation"
        : "wa.areaAskPin";
    await wa.send({ to: from, body: wt(prompt), buttons: ["Help"] });
    return { ok: true, intent: "AREA_ASK", resumeIntent, replies: replies() };
  }

  async function resolveWaDeliveryAddress(label?: "HOME" | "OFFICE" | "OTHER") {
    const { listAddressesForMobile, getAddressByLabel } = await import("../services/addresses.js");
    const all = await listAddressesForMobile(db, mobile);
    // Ignore signup placeholders so WA never delivers to "Address on file".
    const list = all.filter((a) => {
      const line = (a.line1 ?? "").trim();
      return line.length > 0 && !/^address on file/i.test(line);
    });
    if (!list.length) {
      return { kind: "empty" as const, list };
    }
    // Fast path: omit label → default / HOME / sole address (fewer WhatsApp taps)
    if (!label) {
      const preferred =
        list.find((a) => a.isDefault) ??
        list.find((a) => a.label === "HOME") ??
        (list.length === 1 ? list[0] : undefined);
      if (preferred) {
        return {
          kind: "ok" as const,
          list,
          addressId: preferred.id,
          label: preferred.label as "HOME" | "OFFICE" | "OTHER",
        };
      }
      return { kind: "need_label" as const, list };
    }
    try {
      const row = await getAddressByLabel(db, mobile, label);
      const line = (row.line1 ?? "").trim();
      if (!line || /^address on file/i.test(line)) {
        return {
          kind: "missing_label" as const,
          list,
          error: "Save a real address first (Save HOME <flat, street, area> <6-digit PIN>)",
        };
      }
      return { kind: "ok" as const, list, addressId: row.id, label };
    } catch (e) {
      if (httpStatusForError(e) >= 500) throw e;
      return { kind: "missing_label" as const, list, error: (e as Error).message };
    }
  }

  async function sendKitchenMenuWa(slug: string, serviceDate?: string, notice?: string) {
    const menu = await getKitchenMenu(db, slug, serviceDate);
    if (!menu) {
      await wa.send({
        to: from,
        body: wt("wa.kitchenNotFound", { slug }),
        buttons: ["Menu"],
      });
      return { ok: true as const, intent: "MENU" as const, error: "kitchen_not_found", replies: replies() };
    }
    if (menu.mealEnabled === false) {
      await wa.send({
        to: from,
        body: [
          notice,
          wt("wa.mealNotOffered", {
            kitchen: menu.cook.kitchenName,
            meal: menu.mealLabel ?? "lunch",
          }),
        ].filter(Boolean).join("\n"),
        buttons: ["Menu"],
      });
      return { ok: true as const, intent: "MENU" as const, error: "meal_disabled", replies: replies() };
    }
    const mealType = menu.mealType ?? "LUNCH";
    const mealCmd =
      mealType === "BREAKFAST" ? "B" : mealType === "DINNER" ? "D" : "L";
    const mealLabel = localizedMealPeriod(waLocale, mealType);
    const week = await getKitchenWeekPlan(db, slug, { days: 7, mealType });
    const upcoming = (week?.plan ?? []).filter(
      (d) => !d.isToday && d.menus.length > 0,
    );
    const openUpcoming = upcoming.filter((d) => d.orderingOpen);
    const daysToShow = (openUpcoming.length ? openUpcoming : upcoming).slice(0, 5);
    const upcomingLines = daysToShow.map((d) => {
      const first = d.menus[0];
      const name = first ? localizedDishName(waLocale, first) : "plate";
      const price = first ? ` ₹${(first.pricePaise / 100).toFixed(0)}` : "";
      const extra = d.menus.length > 1 ? ` (+${d.menus.length - 1})` : "";
      const day = localizedWeekday(waLocale, d.dayOfWeek);
      return `• ${day} ${d.serviceDate.slice(5)} — ${name}${price}${extra}`;
    });

    if (!menu.menus.length) {
      if (daysToShow.length) {
        await wa.send({
          to: from,
          body: [
            notice,
            wt("wa.kitchenHeader", { kitchen: menu.cook.kitchenName }),
            wt("wa.todayNoPlates", { meal: mealLabel }),
            "",
            wt("wa.upcomingHeader"),
            ...upcomingLines,
            "",
            wt("wa.weekBookDays", { slug, mealCmd }),
          ].join("\n"),
          buttons: [`Week ${slug} ${mealCmd}`, "Menu"],
        });
        return {
          ok: true as const,
          intent: "MENU" as const,
          emptyToday: true,
          upcomingDays: daysToShow.length,
          replies: replies(),
        };
      }

      await wa.send({
        to: from,
        body: [notice, wt("wa.noPlatesWeek", {
          kitchen: menu.cook.kitchenName,
          meal: mealLabel,
        })].filter(Boolean).join("\n"),
        buttons: ["Menu"],
      });
      return { ok: true as const, intent: "MENU" as const, error: "no_menu", replies: replies() };
    }

    const forceLate = menu.orderingOpen === false;
    await setWaSession(db, mobile, "PICK_ITEM", {
      cookSlug: slug,
      kitchenName: menu.cook.kitchenName,
      serviceDate: menu.serviceDate,
      forceLate,
      items: menu.menus.map((m, i) => ({
        n: i + 1,
        menuItemId: m.id,
        name: localizedDishName(waLocale, m),
        pricePaise: m.pricePaise,
      })),
    });

    const todayLines = menu.menus.map(
      (m, i) =>
        `${i + 1}. ${localizedDishName(waLocale, m)} — ₹${(m.pricePaise / 100).toFixed(0)}${m.isVeg ? " · veg" : ""}`,
    );
    const body = [
      notice,
      wt("wa.kitchenHeader", { kitchen: menu.cook.kitchenName }),
      wt("wa.mealCutoffLine", {
        meal: mealLabel,
        cutoff: menu.cutoff ?? menu.lunchCutoff ?? "08:00",
        late: forceLate ? wt("wa.lateSuffix") : "",
      }),
      wt("wa.deliveryLine", { window: menu.deliveryWindow ?? "12:00–13:00" }),
      "",
      wt("wa.todayHeader"),
      ...todayLines,
    ];
    if (upcomingLines.length) {
      body.push("", wt("wa.upcomingHeader"), ...upcomingLines);
    }
    body.push(
      "",
      forceLate
        ? wt("wa.lateOrderHint")
        : wt("wa.todayOrderHint", { slug, mealCmd }),
      wt("wa.checkoutNavHint"),
    );
    await wa.send({
      to: from,
      body: body.join("\n"),
      list: {
        buttonText: wt("wa.listChoosePlate"),
        sections: [{
          title: "Today's plates",
          rows: [
            ...menu.menus.slice(0, 9).map((m, i) => ({
              id: String(i + 1),
              title: localizedDishName(waLocale, m).slice(0, 24),
              description: `₹${(m.pricePaise / 100).toFixed(0)}${m.isVeg ? " · Veg" : " · Non-veg"}`,
            })),
            { id: "Back", title: wt("wa.listBack") },
          ],
        }],
      },
    });
    return {
      ok: true as const,
      intent: "MENU" as const,
      slug,
      upcomingDays: daysToShow.length,
      replies: replies(),
    };
  }

  async function placeOrRequestLunch(opts: {
    intent: "ORDER" | "LATE";
    slug: string;
    itemIndex?: number;
    qty?: number;
    menuItemId?: number;
    menuItemName?: string;
    menuItemPricePaise?: number;
    serviceDate?: string;
    addressLabel?: "HOME" | "OFFICE" | "OTHER";
    fulfillmentMode?: "DELIVERY" | "PICKUP" | "CUSTOMER_ARRANGE";
    payerMobile?: string | null;
    expectedChargePaise?: number;
    expectedCreditPaise?: number;
    confirmed?: boolean;
    forceLate: boolean;
  }) {
    const {
      slug,
      itemIndex,
      menuItemId,
      menuItemName,
      menuItemPricePaise,
      serviceDate,
      addressLabel,
      forceLate,
      intent: placeIntent,
      fulfillmentMode: wantFulfillment = "DELIVERY",
      payerMobile = null,
      expectedChargePaise,
      expectedCreditPaise,
      confirmed = false,
    } = opts;
    const qty = opts.qty ?? 1;
    const { normalizeFulfillmentMode, needsCheckoutAddress } = await import("@localmeals/domain");
    const fulfillmentMode = normalizeFulfillmentMode(wantFulfillment);
    const menu = await getKitchenMenu(db, slug, serviceDate);
    if (!menu?.menus?.length) {
      if (menuItemId != null) {
        return sendKitchenMenuWa(
          slug,
          undefined,
          "That plate or date is no longer available. Please review the updated menu and choose again.",
        );
      }
      await wa.send({
        to: from,
        body: `No menu for ${slug} today. Ask the cook to post today’s plates, or try Menu.`,
        buttons: ["Menu"],
      });
      return { ok: true, intent: placeIntent, error: "no_menu", replies: replies() };
    }
    const selectedItem =
      menuItemId == null ? undefined : menu.menus.find((candidate) => candidate.id === menuItemId);
    if (
      menuItemId != null &&
      (!selectedItem ||
        (menuItemName != null && localizedDishName(waLocale, selectedItem) !== menuItemName) ||
        (menuItemPricePaise != null && selectedItem.pricePaise !== menuItemPricePaise))
    ) {
      return sendKitchenMenuWa(
        slug,
        serviceDate,
        wt("wa.checkoutPriceChanged"),
      );
    }
    const idx = itemIndex != null ? itemIndex - 1 : 0;
    const item = selectedItem ?? menu.menus[idx] ?? menu.menus[0];
    if (itemIndex != null && !menu.menus[idx]) {
      const prefix = forceLate || menu.orderingOpen === false ? "Late" : "Order";
      await wa.send({
        to: from,
        body: [
          `Pick a number for ${menu.cook.kitchenName}:`,
          ...menu.menus.map(
            (m, i) =>
              `${i + 1}. ${localizedDishName(waLocale, m)} · ₹${(m.pricePaise / 100).toFixed(0)}`,
          ),
          "",
          `Reply: ${prefix} ${slug} 1 HOME`,
        ].join("\n"),
        buttons: menu.menus.slice(0, 3).map((_, i) => `${prefix} ${slug} ${i + 1}`),
      });
      return { ok: true, intent: placeIntent, needItem: true, replies: replies() };
    }

    const useLate = forceLate || menu.orderingOpen === false;
    const n = itemIndex ?? 1;

    let addressId: number | null = null;
    let addressLabelResolved: "HOME" | "OFFICE" | "OTHER" | "PICKUP" | "ARRANGE" =
      fulfillmentMode === "PICKUP"
        ? "PICKUP"
        : fulfillmentMode === "CUSTOMER_ARRANGE"
          ? "ARRANGE"
          : "HOME";
    if (needsCheckoutAddress(fulfillmentMode)) {
      const addr = await resolveWaDeliveryAddress(addressLabel);
      if (addr.kind === "empty") {
        await setWaSession(db, mobile, "AWAIT_ADDRESS", {
          cookSlug: slug,
          kitchenName: menu.cook.kitchenName,
          itemIndex: n,
          quantity: qty,
          menuItemId: item.id,
          menuItemName: localizedDishName(waLocale, item),
          menuItemPricePaise: item.pricePaise,
          serviceDate: menu.serviceDate,
          forceLate: useLate,
          fulfillmentMode,
          payerMobile,
        });
        await wa.send({
          to: from,
          body: [
            "Almost there — save a delivery address once:",
            "Save HOME Tower 3, Flat 1204, OMR",
            "",
            "We’ll show the full order and price for your confirmation next.",
            "Or: Order <kitchen> 1 PICKUP",
            "Or: Order <kitchen> 1 HOME ARRANGE (you arrange auto/porter)",
          ].join("\n"),
          buttons: ["Addresses", "Menu"],
        });
        return { ok: true, intent: placeIntent, error: "no_address", replies: replies() };
      }
      if (addr.kind === "need_label" || addr.kind === "missing_label") {
        await setWaSession(db, mobile, "PICK_ADDRESS", {
          cookSlug: slug,
          kitchenName: menu.cook.kitchenName,
          itemIndex: n,
          quantity: qty,
          menuItemId: item.id,
          menuItemName: localizedDishName(waLocale, item),
          menuItemPricePaise: item.pricePaise,
          serviceDate: menu.serviceDate,
          forceLate: useLate,
          fulfillmentMode,
          payerMobile,
        });
        await wa.send({
          to: from,
          body: [
            addr.kind === "missing_label"
              ? addr.error
              : wt("wa.addressPickHint"),
            ...addr.list.map((a, i) => `${i + 1}. ${a.label} — ${a.line1}`),
            wt("wa.checkoutNavHint"),
          ].join("\n"),
          list: {
            buttonText: wt("wa.listChooseAddress"),
            sections: [{
              rows: [
                ...addr.list.slice(0, 9).map((a, i) => ({
                  id: String(i + 1),
                  title: a.label,
                  description: a.line1.slice(0, 72),
                })),
                { id: "Back", title: wt("wa.listBack") },
              ],
            }],
          },
        });
        return { ok: true, intent: placeIntent, pickAddress: true, replies: replies() };
      }
      addressId = addr.addressId;
      addressLabelResolved = addr.label;
    }

    try {
      const orderInput = {
        customerMobile: mobile,
        cookSlug: slug,
        menuItemId: item.id,
        serviceDate: menu.serviceDate,
        qty,
        spice: "NORMAL" as const,
        channel: "WHATSAPP_BOT" as const,
        addressId,
        fulfillmentMode,
        payerMobile,
      };

      if (!confirmed) {
        const quote = useLate ? null : await quoteOrder(db, orderInput);
        const savedAddressLabel =
          addressLabelResolved === "HOME" ||
          addressLabelResolved === "OFFICE" ||
          addressLabelResolved === "OTHER"
            ? addressLabelResolved
            : undefined;
        await setWaSession(db, mobile, "PICK_REVIEW", {
          cookSlug: slug,
          kitchenName: menu.cook.kitchenName,
          itemIndex: n,
          quantity: qty,
          menuItemId: item.id,
          menuItemName: localizedDishName(waLocale, item),
          menuItemPricePaise: item.pricePaise,
          serviceDate: menu.serviceDate,
          forceLate: useLate,
          fulfillmentMode,
          addressLabel: savedAddressLabel,
          payerMobile,
          expectedChargePaise: quote?.chargePaise,
          expectedCreditPaise: quote?.creditAppliedPaise,
        });

        const money = (paise: number) =>
          `₹${(paise / 100).toFixed(paise % 100 ? 2 : 0)}`;
        const quoteLines = quote
          ? [
              quote.foodPaise ? `${wt("wa.checkoutFood")}: ${money(quote.foodPaise)}` : null,
              quote.foodDiscountPaise
                ? `${wt("wa.checkoutDiscount")}: −${money(quote.foodDiscountPaise)}`
                : null,
              quote.deliveryPaise
                ? `${wt("wa.checkoutDelivery")}: ${money(quote.deliveryPaise)}`
                : null,
              quote.platformFeePaise
                ? `${wt("wa.checkoutPlatform")}: ${money(quote.platformFeePaise)}`
                : null,
              quote.convenienceFeePaise
                ? `${wt("wa.checkoutConvenience")}: ${money(quote.convenienceFeePaise)}`
                : null,
              quote.creditAppliedPaise
                ? `${wt("wa.checkoutCredit")}: −${money(quote.creditAppliedPaise)}`
                : null,
              `${wt("wa.checkoutPayNow")}: ${money(quote.chargePaise)}`,
            ].filter((line): line is string => Boolean(line))
          : [];
        const fulfillmentLine =
          fulfillmentMode === "PICKUP"
            ? wt("wa.checkoutPickup")
            : fulfillmentMode === "CUSTOMER_ARRANGE"
              ? wt("wa.checkoutArrange", { address: addressLabelResolved })
              : wt("wa.checkoutAddress", { address: addressLabelResolved });
        const allergenList = Array.isArray(item.allergens)
          ? (item.allergens as string[]).filter(Boolean)
          : [];
        await wa.send({
          to: from,
          body: [
            useLate ? wt("wa.checkoutLateTitle") : `🧾 ${wt("wa.checkoutReview")}`,
            `${menu.cook.kitchenName} · ${wt("wa.checkoutItem", {
              qty,
              dish: localizedDishName(waLocale, item),
            })}`,
            fulfillmentLine,
            wt("wa.checkoutWindow", {
              meal: menu.mealLabel ?? "Lunch",
              date: menu.serviceDate,
              window: menu.deliveryWindow ?? "12:00–13:00",
            }),
            allergenList.length
              ? wt("wa.allergens", { list: allergenList.join(", ") })
              : null,
            ...quoteLines,
            payerMobile ? wt("wa.familyPays", { mobile: payerMobile }) : null,
            useLate ? wt("wa.checkoutLateHint") : wt("wa.checkoutConfirmHint"),
            wt("wa.checkoutNavHint"),
          ]
            .filter(Boolean)
            .join("\n"),
          replyButtons: [
            {
              id: "Confirm order",
              title: useLate
                ? wt("wa.checkoutSendRequest")
                : quote?.chargePaise === 0
                  ? wt("wa.checkoutConfirmFree")
                  : wt("wa.checkoutConfirmButton"),
            },
            { id: "Edit order", title: wt("wa.checkoutEditButton") },
            { id: "Cancel checkout", title: wt("wa.checkoutCancelButton") },
          ],
        });
        return {
          ok: true,
          intent: placeIntent,
          review: true,
          quote,
          replies: replies(),
        };
      }

      if (useLate) {
        const order = await requestLateOrder(db, orderInput);
        await clearWaSession(db, mobile);
        await wa.send({
          to: from,
          body: [
            `⏳ ${wt("wa.checkoutLateTitle")} · ${order.publicId}`,
            `${menu.cook.kitchenName} · ${wt("wa.checkoutItem", {
              qty,
              dish: localizedDishName(waLocale, item),
            })}`,
            fulfillmentMode === "PICKUP"
              ? wt("wa.checkoutPickup")
              : fulfillmentMode === "CUSTOMER_ARRANGE"
                ? wt("wa.checkoutArrange", { address: addressLabelResolved })
                : wt("wa.checkoutAddress", { address: addressLabelResolved }),
            `ETA if accepted: ${menu.deliveryWindow ?? "12:00–13:00"}`,
            wt("wa.checkoutLateHint"),
          ].join("\n"),
          buttons: ["Menu", "Help"],
        });
        return {
          ok: true,
          intent: placeIntent,
          publicId: order.publicId,
          pendingApproval: true,
          replies: replies(),
        };
      }

      const order = await createOrder(db, {
        ...orderInput,
        expectedChargePaise,
        expectedCreditPaise,
      });
      await clearWaSession(db, mobile);
      const foodPaise = Math.max(0, (item.pricePaise ?? 0) * qty);
      const deliveryPaise = Number(order.deliveryPaise ?? 0);
      const platformPaise = Number(order.platformFeePaise ?? 0);
      const totalPaise = foodPaise + deliveryPaise + platformPaise;
      const feePaise = Number(order.convenienceFeePaise ?? 0);
      const creditPaise = Number(order.creditAppliedPaise ?? 0);
      const paidByCredit = order.paymentMethod === "CREDIT";
      const payTarget = order.checkoutId ?? order.publicId;
      const allergenList = Array.isArray(item.allergens)
        ? (item.allergens as string[]).filter(Boolean)
        : [];
      await wa.send({
        to: from,
        body: [
          wt("wa.orderCreated", { id: order.publicId }),
          wt("wa.orderKitchenLine", {
            kitchen: menu.cook.kitchenName,
            meal: menu.mealLabel ?? "Lunch",
            dish: `${qty}× ${localizedDishName(waLocale, item)}`,
          }),
          paidByCredit ? wt("wa.paidWithCredit") : wt("wa.orderAwaitingPayment"),
          allergenList.length
            ? wt("wa.allergens", { list: allergenList.join(", ") })
            : null,
          wt("wa.priceBreakdown", {
            food: (foodPaise / 100).toFixed(0),
            delivery: (deliveryPaise / 100).toFixed(0),
            platform: (platformPaise / 100).toFixed(0),
            total: (totalPaise / 100).toFixed(0),
          }),
          fulfillmentMode === "PICKUP"
            ? wt("wa.pickupAfterPay")
            : fulfillmentMode === "CUSTOMER_ARRANGE"
              ? `You arrange auto/porter · ${addressLabelResolved}`
              : wt("wa.deliverTo", { label: addressLabelResolved ?? "" }),
          feePaise || creditPaise
            ? wt("wa.feeCreditLine", {
                fee: (feePaise / 100).toFixed(2),
                credit: (creditPaise / 100).toFixed(2),
                pay: (lineGatewayPaise(order) / 100).toFixed(2),
              })
            : null,
          payerMobile ? wt("wa.familyPays", { mobile: payerMobile }) : null,
          wt("wa.orderWindow", {
            cutoff: menu.cutoff ?? menu.lunchCutoff ?? "08:00",
            window: menu.deliveryWindow ?? "12:00–13:00",
          }),
          paidByCredit
            ? null
            : payerMobile
              ? wt("wa.payFamily", { id: payTarget })
              : wt("wa.payTap", { id: payTarget }),
          order.paymentUrl && !paidByCredit ? wt("wa.payLink", { url: order.paymentUrl }) : null,
        ]
          .filter(Boolean)
          .join("\n"),
        replyButtons: [
          ...(paidByCredit ? [] : [{ id: `Pay ${payTarget}`, title: "Pay now" }]),
          { id: "Orders", title: "Order status" },
          { id: "Menu", title: wt("wa.customerMenu") },
        ],
      });
      return {
        ok: true,
        intent: placeIntent,
        publicId: order.publicId,
        gatewayTxnId: order.gatewayTxnId,
        paymentUrl: order.paymentUrl,
        replies: replies(),
      };
    } catch (e) {
      if (httpStatusForError(e) >= 500) throw e;
      const msg = publicErrorMessage(e, waLocale);
      if (confirmed && /amount|price|credit|quote|changed/i.test(msg)) {
        await clearWaSession(db, mobile);
        return sendKitchenMenuWa(slug, menu.serviceDate, wt("wa.checkoutPriceChanged"));
      }
      if (!useLate && /cut-off passed/i.test(msg)) {
        await wa.send({
          to: from,
          body: `${msg}\n\nYou can still ask the cook: Late ${slug} ${idx + 1} HOME`,
          buttons: [`Late ${slug} ${idx + 1} HOME`, "Menu"],
        });
        return { ok: true, intent: placeIntent, error: msg, replies: replies() };
      }
      await wa.send({ to: from, body: msg, buttons: ["Menu", "Addresses"] });
      return { ok: true, intent: placeIntent, error: msg, replies: replies() };
    }
  }


  return {
    db,
    from,
    text,
    image,
    location: input.location,
    unsupportedType: input.unsupportedType,
    intent,
    wa,
    mobile,
    get waLocale() { return waLocale; },
    set waLocale(v: Locale) { waLocale = v; },
    wt,
    replies,
    waSafe,
    customerServicePin,
    askForArea,
    flagOn,
    resolveWaDeliveryAddress,
    sendKitchenMenuWa,
    placeOrRequestLunch,
    ensureCustomerUser,
    getCustomerPreferredLocale,
    getCustomerProfile,
    clearWaSession,
    getWaSession,
    setWaSession,
  };
}
