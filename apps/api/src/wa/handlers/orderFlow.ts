import { lineGatewayPaise } from "@localmeals/domain";
import {
  parseCancelCommand,
  parseFollowCommand,
  parseLateCommand,
  parseOrderCommand,
  parseWeekCommand,
} from "@localmeals/adapters";
import { serviceDateISO } from "@localmeals/domain";
import {
  cancelCheckout,
  cancelOrder,
  createOrderBatch,
  getCheckoutById,
  getKitchenAdvanceMealOptions,
  getKitchenWeekPlan,
  getOrderByPublicId,
  listKitchens,
  listOrdersForCustomer,
} from "../../services/orders.js";
import {
  followKitchen,
  listFollowedKitchens,
  unfollowKitchen,
} from "../../services/kitchenFollow.js";
import { httpStatusForError, publicErrorMessage } from "../../httpErrors.js";
import {
  localizedDishName,
  localizedMealPeriod,
  localizedWeekday,
  type Locale,
  type MsgKey,
} from "@localmeals/i18n";
import type { WaSession } from "../session.js";

export async function handleOrderFlow(s: WaSession): Promise<object> {
  const {
    db, from, text, intent, wa, mobile, replies, waSafe, wt,
    customerServicePin, askForArea, resolveWaDeliveryAddress, sendKitchenMenuWa, placeOrRequestLunch,
    ensureCustomerUser, clearWaSession, getWaSession, setWaSession,
  } = s;
  let { waLocale } = { waLocale: s.waLocale };
  const setLocale = (v: Locale) => { s.waLocale = v; waLocale = v; };

  if (intent === "ORDERS") {
    return await waSafe("ORDERS", async () => {

    const today = serviceDateISO();
    const openStatuses = new Set([
      "PENDING_APPROVAL",
      "AWAITING_PAYMENT",
      "CONFIRMING_PAYMENT",
      "PAID",
      "COOKING",
      "PACKED",
      "DISPATCHED",
      "DELAYED",
      "CANCEL_REQUESTED",
    ]);
    const { orders: history } = await listOrdersForCustomer(db, mobile, 30);
    // WhatsApp: upcoming / in-flight — Pay & Cancel; also surface today's closed unpaid holds
    const upcoming = history
      .filter((o) => openStatuses.has(o.status) && o.serviceDate >= today)
      .sort((a, b) => a.serviceDate.localeCompare(b.serviceDate) || b.id - a.id)
      .slice(0, 8);
    const recentClosed = history
      .filter(
        (o) =>
          (o.status === "CANCELLED" || o.status === "FAILED") &&
          o.serviceDate >= today,
      )
      .slice(0, 3);
    if (!upcoming.length && !recentClosed.length) {
      await wa.send({
        to: from,
        body: wt("wa.ordersEmpty"),
        buttons: ["Menu", "Again", "Help"],
      });
      return { ok: true, intent, empty: true, replies: replies() };
    }
    const statusLabel = (status: string) => {
      const key = `wa.status.${status}` as MsgKey;
      return wt(key) !== key ? wt(key) : status.replaceAll("_", " ").toLowerCase();
    };
    const progressFor = (o: (typeof history)[number]) => {
      if (
        ["AWAITING_PAYMENT", "CONFIRMING_PAYMENT", "PENDING_APPROVAL", "CANCEL_REQUESTED",
          "CANCELLED", "FAILED", "REFUNDED", "LOGISTICS_EXCEPTION"].includes(o.status)
      ) {
        return statusLabel(o.status);
      }
      const pickup = o.fulfillmentMode === "PICKUP";
      const stages = pickup
        ? [
            wt("wa.progress.paid"),
            wt("wa.progress.cooking"),
            wt("wa.progress.readyPickup"),
            wt("wa.progress.pickedUp"),
          ]
        : [
            wt("wa.progress.paid"),
            wt("wa.progress.cooking"),
            wt("wa.progress.packed"),
            wt("wa.progress.onTheWay"),
            wt("wa.progress.delivered"),
          ];
      if (!pickup && o.status === "ASSIGNING_RIDER") {
        stages[3] = wt("status.label.assigningRider");
      } else if (o.status === "DELAYED") {
        stages[3] = statusLabel("DELAYED");
      }
      const index =
        o.status === "PAID" ? 0
          : o.status === "COOKING" ? 1
            : o.status === "PACKED" ? 2
              : ["ASSIGNING_RIDER", "DISPATCHED", "DELAYED"].includes(o.status) ? 3
                : o.status === "DELIVERED" ? stages.length - 1
                  : 0;
      return stages
        .map((stage, i) => `${i <= index ? "✓" : "○"} ${stage}`)
        .join(" → ");
    };
    const formatOrder = (o: (typeof history)[number]) => {
      const total = (o.totalPaise / 100).toFixed(0);
      const fulfillmentKey = `wa.fulfillmentMode.${o.fulfillmentMode}` as MsgKey;
      const fulfillment = wt(fulfillmentKey);
      const window = o.deliveryWindow ? ` · ${o.deliveryWindow}` : "";
      return [
        `• ${localizedDishName(waLocale, o)} · ${wt(o.qty === 1 ? "wa.quantity.one" : "wa.quantity.many", { qty: o.qty })}`,
        `${o.kitchenName ?? "Kitchen"} · ${o.serviceDate} · ${statusLabel(o.status)}`,
        `${fulfillment} · ₹${total}${window}`,
        wt("wa.orderProgress", { progress: progressFor(o) }),
      ]
        .filter(Boolean)
        .join("\n");
    };
    const lines = upcoming.map(formatOrder);
    const closedLines = recentClosed.map(formatOrder);
    const unpaid = upcoming.find(
      (o) => o.status === "AWAITING_PAYMENT" || o.status === "FAILED",
    );
    const canCancel = upcoming.find((o) => o.cancellable);
    await wa.send({
      to: from,
      body: [
        upcoming.length ? wt("wa.ordersTitle") : wt("wa.ordersClosedTitle"),
        "",
        ...(lines.length ? lines : []),
        ...(closedLines.length
          ? [
              lines.length ? "" : null,
              lines.length ? wt("wa.ordersClosedTitle") : null,
              ...closedLines,
              wt("wa.ordersClosedHint"),
            ].filter(Boolean)
          : []),
        "",
        upcoming.length ? wt("wa.ordersHint") : null,
      ]
        .filter((x) => x !== null && x !== undefined)
        .join("\n"),
      replyButtons: [
        ...(unpaid
          ? [{
              id: `Pay ${unpaid.checkoutId ?? unpaid.publicId}`,
              title: wt("wa.button.payNow"),
            }]
          : []),
        ...(canCancel
          ? [{
              id: `Cancel ${canCancel.publicId}`,
              title: wt("wa.button.cancel"),
            }]
          : []),
        { id: "Menu", title: wt("wa.button.menu") },
      ],
    });
    return {
      ok: true,
      intent,
      count: upcoming.length,
      closed: recentClosed.length,
      replies: replies(),
    };
        });
  }

  if (intent === "FOLLOW" || intent === "UNFOLLOW") {
    const { slug } = parseFollowCommand(text);
    if (!slug) {
      const servicePin = await customerServicePin();
      if (!servicePin) return askForArea(intent);
      const kitchens = await listKitchens(db, servicePin);
      const followed = await listFollowedKitchens(db, mobile);
      await wa.send({
        to: from,
        body: [
          intent === "FOLLOW"
            ? "Follow which kitchen for new-menu alerts?"
            : "Unfollow which kitchen?",
          ...kitchens.map((k) => `• ${intent === "FOLLOW" ? "Follow" : "Unfollow"} ${k.slugHandle}`),
          followed.length
            ? `\nFollowing: ${followed.map((f) => f.slugHandle).join(", ")}`
            : "\nYou’re not following any kitchen yet.",
        ].join("\n"),
        buttons: kitchens
          .slice(0, 3)
          .map((k) => `${intent === "FOLLOW" ? "Follow" : "Unfollow"} ${k.slugHandle}`),
      });
      return { ok: true, intent, needSlug: true, replies: replies() };
    }
    try {
      if (intent === "FOLLOW") {
        // Sending "Follow <slug>" is explicit consent for menu WhatsApp alerts.
        const res = await followKitchen(db, mobile, slug, {
          consent: true,
          consentVia: "whatsapp_command",
        });
        await wa.send({
          to: from,
          body: res.alreadyFollowing
            ? `You’re already following ${res.cook.kitchenName}. We’ll ping when they post.`
            : `✅ Following ${res.cook.kitchenName}. You agreed to WhatsApp when they post a new plate.\nUnfollow ${slug} anytime.`,
          buttons: [`Menu ${slug}`, `Week ${slug}`, "Orders"],
        });
      } else {
        const res = await unfollowKitchen(db, mobile, slug);
        await wa.send({
          to: from,
          body: `Unfollowed ${res.cook.kitchenName}. No more menu alerts from them.`,
          buttons: ["Menu", "Orders"],
        });
      }
      return { ok: true, intent, slug, replies: replies() };
    } catch (e) {
      if (httpStatusForError(e) >= 500) throw e;
      await wa.send({ to: from, body: publicErrorMessage(e, waLocale), buttons: ["Menu"] });
      return { ok: true, intent, error: publicErrorMessage(e, waLocale), replies: replies() };
    }
  }

  if (intent === "WEEK") {
    const parsed = parseWeekCommand(text);
    const servicePin = await customerServicePin();
    if (!servicePin) return askForArea("WEEK");
    const kitchens = await listKitchens(db, servicePin);
    if (!parsed.slug) {
      await wa.send({
        to: from,
        body: [
          "Advance / week cart — pick a kitchen, then Breakfast · Lunch · Dinner.",
          ...kitchens.map((k) => `• Week ${k.slugHandle}`),
          "",
          "Then: Week <kitchen> lunch all   or   Week <kitchen> dinner Mon Wed",
        ].join("\n"),
        buttons: ["Whole week", "Menu", "Orders"],
      });
      return { ok: true, intent, needSlug: true, replies: replies() };
    }

    const mealChoices = await getKitchenAdvanceMealOptions(db, parsed.slug, { days: 7 });
    if (!mealChoices) {
      await wa.send({
        to: from,
        body: `Kitchen "${parsed.slug}" not found.`,
        buttons: ["Menu"],
      });
      return { ok: true, intent, error: "kitchen_not_found", replies: replies() };
    }

    const mealShort: Record<"BREAKFAST" | "LUNCH" | "DINNER", string> = {
      BREAKFAST: "B",
      LUNCH: "L",
      DINNER: "D",
    };

    let mealType = parsed.mealType;
    if (!mealType) {
      if (!mealChoices.meals.length) {
        await wa.send({
          to: from,
          body: `${mealChoices.cook.kitchenName}: no advance Breakfast / Lunch / Dinner plates this week. Try Menu for today.`,
          buttons: [`Menu ${parsed.slug}`, "Orders"],
        });
        return { ok: true, intent, empty: true, replies: replies() };
      }
      if (mealChoices.meals.length > 1) {
        await wa.send({
          to: from,
          body: [
            `📅 ${mealChoices.cook.kitchenName} · advance menu`,
            "Pick a meal — then choose days:",
            "",
            ...mealChoices.meals.map(
              (m) =>
                `• ${m.mealLabel} · ${m.openDayCount} day(s)${m.sampleItem ? ` · e.g. ${m.sampleItem}` : ""}`,
            ),
            "",
            `Or type: Week ${parsed.slug} lunch`,
          ].join("\n"),
          buttons: mealChoices.meals
            .slice(0, 3)
            .map((m) => `Week ${parsed.slug} ${mealShort[m.mealType]}`),
        });
        return { ok: true, intent, slug: parsed.slug, pickMeal: true, replies: replies() };
      }
      mealType = mealChoices.meals[0].mealType;
    }

    const week = await getKitchenWeekPlan(db, parsed.slug, { days: 7, mealType });
    if (!week) {
      await wa.send({
        to: from,
        body: `Kitchen "${parsed.slug}" not found.`,
        buttons: ["Menu"],
      });
      return { ok: true, intent, error: "kitchen_not_found", replies: replies() };
    }
    if (week.mealEnabled === false) {
      await wa.send({
        to: from,
        body: `${week.cook.kitchenName} doesn’t offer ${week.mealLabel.toLowerCase()} yet. Try Week ${parsed.slug} for other meals.`,
        buttons: [`Week ${parsed.slug}`, "Menu"],
      });
      return { ok: true, intent, error: "meal_disabled", replies: replies() };
    }

    const openDays = week.plan.filter((d) => d.orderingOpen && d.menus.length > 0);
    const wantsCheckout = parsed.all === true || (parsed.dayTokens && parsed.dayTokens.length > 0);
    const mealCmd = mealShort[mealType];

    const { normalizeFulfillmentMode, needsCheckoutAddress } = await import(
      "@localmeals/domain"
    );
    const weekFulfillmentEarly = normalizeFulfillmentMode(parsed.fulfillmentMode);
    if (wantsCheckout && needsCheckoutAddress(weekFulfillmentEarly)) {
      const addr = await resolveWaDeliveryAddress(parsed.addressLabel);
      if (addr.kind === "empty") {
        await wa.send({
          to: from,
          body: [
            "Save a delivery address before week checkout.",
            "Reply: Save HOME <tower / flat / street>",
            "Or pickup: Week <kitchen> L all PICKUP",
            "Or arrange: Week <kitchen> L all HOME ARRANGE",
          ].join("\n"),
          buttons: ["Addresses", `Week ${parsed.slug} ${mealCmd}`, "Menu"],
        });
        return { ok: true, intent, error: "no_address", replies: replies() };
      }
      if (addr.kind === "need_label" || addr.kind === "missing_label") {
        const labels = addr.list.slice(0, 3).map((a) => a.label);
        await wa.send({
          to: from,
          body: [
            addr.kind === "missing_label" ? addr.error : "Pick where to deliver this week cart:",
            ...addr.list.map((a) => `• ${a.label} — ${a.line1}`),
            "",
            `Reply: Week ${parsed.slug} ${mealCmd} all HOME`,
          ].join("\n"),
          buttons: labels.map(
            (lab) =>
              `Week ${parsed.slug} ${mealCmd} ${parsed.all ? "all" : (parsed.dayTokens ?? []).slice(0, 2).join(" ") || "all"} ${lab}`.replace(
                /\s+/g,
                " ",
              ),
          ),
        });
        return { ok: true, intent, pickAddress: true, replies: replies() };
      }
    }

    if (!wantsCheckout) {
      if (!openDays.length) {
        await wa.send({
          to: from,
          body: wt("wa.noOpenWeekDays", {
            kitchen: week.cook.kitchenName,
            meal: week.mealLabel.toLowerCase(),
            slug: parsed.slug,
          }),
          buttons: [`Week ${parsed.slug}`, `Menu ${parsed.slug}`, "Orders"],
        });
        return { ok: true, intent, empty: true, replies: replies() };
      }
      const firstDay = openDays[0]?.dayLabel ?? "Tue";
      const sampleDays = openDays
        .slice(0, 3)
        .map((d) => d.dayLabel)
        .join(" ");
      await wa.send({
        to: from,
        body: [
          wt("wa.weekHeader", {
            kitchen: week.cook.kitchenName,
            meal: localizedMealPeriod(waLocale, week.mealType),
          }),
          wt("wa.weekMeta", { cutoff: week.cutoff, window: week.deliveryWindow }),
          week.weekDiscount?.label
            ? wt("wa.weekDeal", { deal: week.weekDiscount.label })
            : null,
          "",
          ...openDays.map((d) => {
            const first = d.menus[0];
            const day = localizedWeekday(waLocale, d.dayOfWeek);
            return `• ${day} ${d.serviceDate.slice(5)} — ${localizedDishName(waLocale, first)} ₹${(first.pricePaise / 100).toFixed(0)}${d.menus.length > 1 ? ` (+${d.menus.length - 1})` : ""}`;
          }),
          "",
          wt("wa.howToOrder"),
          wt("wa.howOneDay", { slug: parsed.slug, mealCmd, day: firstDay }),
          wt("wa.howFewDays", { slug: parsed.slug, mealCmd, days: sampleDays }),
          wt("wa.howAllDays", { slug: parsed.slug, mealCmd }),
          wt("wa.howPickup", { slug: parsed.slug, mealCmd, day: firstDay }),
        ]
          .filter(Boolean)
          .join("\n"),
        buttons: [
          `Week ${parsed.slug} ${mealCmd} ${firstDay}`,
          `Week ${parsed.slug} ${mealCmd} all`,
          `Menu ${parsed.slug}`,
        ],
      });
      return { ok: true, intent, slug: parsed.slug, mealType, preview: true, replies: replies() };
    }

    const itemIndex = Math.max(1, parsed.itemIndex ?? 1);
    let selected = openDays;
    if (parsed.dayTokens?.length) {
      const dowAlias: Record<string, number> = {
        sun: 0,
        sunday: 0,
        mon: 1,
        monday: 1,
        tue: 2,
        tues: 2,
        tuesday: 2,
        wed: 3,
        wednesday: 3,
        thu: 4,
        thur: 4,
        thursday: 4,
        fri: 5,
        friday: 5,
        sat: 6,
        saturday: 6,
      };
      selected = [];
      for (const tok of parsed.dayTokens) {
        const dow = dowAlias[tok];
        if (dow == null) continue;
        const day = openDays.find(
          (d) => d.dayOfWeek === dow && !selected.some((s) => s.serviceDate === d.serviceDate),
        );
        if (day) selected.push(day);
      }
    }

    if (!selected.length) {
      await wa.send({
        to: from,
        body: `No matching open days for Week ${parsed.slug}. Send Week ${parsed.slug} to see options.`,
        buttons: [`Week ${parsed.slug}`, "Menu"],
      });
      return { ok: true, intent, empty: true, replies: replies() };
    }

    const lines = [];
    for (const d of selected) {
      const item = d.menus[itemIndex - 1] ?? d.menus[0];
      if (!item) continue;
      lines.push({
        menuItemId: item.id,
        serviceDate: d.serviceDate,
        qty: 1,
        spice: "NORMAL" as const,
      });
    }
    if (!lines.length) {
      await wa.send({
        to: from,
        body: "Could not build week cart — no plates on those days.",
        buttons: [`Week ${parsed.slug}`, "Menu"],
      });
      return { ok: true, intent, error: "no_lines", replies: replies() };
    }

    const weekFulfillment = normalizeFulfillmentMode(parsed.fulfillmentMode);
    let weekAddressId: number | null = null;
    let weekAddrLabel =
      weekFulfillment === "PICKUP"
        ? "PICKUP"
        : weekFulfillment === "CUSTOMER_ARRANGE"
          ? "ARRANGE"
          : "HOME";
    if (needsCheckoutAddress(weekFulfillment)) {
      const addrFinal = await resolveWaDeliveryAddress(parsed.addressLabel);
      if (addrFinal.kind !== "ok") {
        await wa.send({
          to: from,
          body: "Choose a delivery address label (HOME / OFFICE) and try again.",
          buttons: [`Week ${parsed.slug} ${mealCmd}`, "Addresses"],
        });
        return { ok: true, intent, error: "no_address", replies: replies() };
      }
      weekAddressId = addrFinal.addressId;
      weekAddrLabel = addrFinal.label;
    }

    try {
      const batch = await createOrderBatch(db, {
        customerMobile: mobile,
        cookSlug: parsed.slug,
        channel: "WHATSAPP_BOT",
        addressId: weekAddressId,
        fulfillmentMode: weekFulfillment,
        payerMobile: parsed.payerMobile ?? null,
        lines,
      });
      const foodGross = batch.orders.reduce((s, o) => s + o.foodPaise * o.qty, 0);
      const deliverySum = batch.orders.reduce((s, o) => s + o.deliveryPaise, 0);
      const platformSum = batch.orders.reduce((s, o) => s + o.platformFeePaise, 0);
      const discountSum = batch.foodDiscountTotalPaise ?? 0;
      const weekFee = batch.orders.reduce((s, o) => s + (o.convenienceFeePaise ?? 0), 0);
      const weekCredit = batch.orders.reduce((s, o) => s + (o.creditAppliedPaise ?? 0), 0);
      const priceLine =
        discountSum > 0
          ? wt("wa.priceBreakdownDiscount", {
              food: (foodGross / 100).toFixed(0),
              discount: (discountSum / 100).toFixed(0),
              delivery: (deliverySum / 100).toFixed(0),
              platform: (platformSum / 100).toFixed(0),
              total: ((batch.totalPaise - weekFee) / 100).toFixed(0),
            })
          : wt("wa.priceBreakdown", {
              food: (foodGross / 100).toFixed(0),
              delivery: (deliverySum / 100).toFixed(0),
              platform: (platformSum / 100).toFixed(0),
              total: ((batch.totalPaise - weekFee) / 100).toFixed(0),
            });
      await wa.send({
        to: from,
        body: [
          `✅ Week cart ${batch.checkoutId}`,
          `${week.cook.kitchenName} · ${week.mealLabel} · ${batch.orders.length} day(s)`,
          weekFulfillment === "PICKUP"
            ? "Pickup at kitchen landmark (after pay)"
            : weekFulfillment === "CUSTOMER_ARRANGE"
              ? `You arrange auto/porter · ${weekAddrLabel}`
              : `Deliver to ${weekAddrLabel}`,
          parsed.payerMobile ? `Family pays: ${parsed.payerMobile}` : null,
          ...batch.orders.map(
            (o) => `• ${o.serviceDate} · ${o.qty}× ${localizedDishName(waLocale, o)}`,
          ),
          priceLine,
          weekFee || weekCredit
            ? wt("wa.feeCreditLine", {
                fee: (weekFee / 100).toFixed(2),
                credit: (weekCredit / 100).toFixed(2),
                pay: (batch.orders.reduce((s, o) => s + lineGatewayPaise(o), 0) / 100).toFixed(2),
              })
            : null,
          batch.status === "PAID"
            ? wt("wa.paidWithCredit")
            : batch.paymentUrl
              ? `Pay: ${batch.paymentUrl}`
              : null,
          "",
          "One payment covers all days.",
        ]
          .filter(Boolean)
          .join("\n"),
        buttons: ["Pay", "Orders", "Menu"],
      });
      return {
        ok: true,
        intent,
        checkoutId: batch.checkoutId,
        gatewayTxnId: batch.gatewayTxnId,
        paymentUrl: batch.paymentUrl,
        replies: replies(),
      };
    } catch (e) {
      if (httpStatusForError(e) >= 500) throw e;
      await wa.send({
        to: from,
        body: publicErrorMessage(e, waLocale),
        buttons: [`Week ${parsed.slug}`, "Orders", "Menu"],
      });
      return { ok: true, intent, error: publicErrorMessage(e, waLocale), replies: replies() };
    }
  }

  if (intent === "ORDER") {
    const { slug, itemIndex, addressLabel, fulfillmentMode, payerMobile } =
      parseOrderCommand(text);
    if (!slug) {
      const servicePin = await customerServicePin();
      if (!servicePin) return askForArea("ORDER");
      const kitchens = await listKitchens(db, servicePin);
      if (kitchens.length === 1) {
        return sendKitchenMenuWa(kitchens[0].slugHandle);
      }
      const kitchenOpts = kitchens.slice(0, 5).map((k, i) => ({
        n: i + 1,
        slug: k.slugHandle,
        name: k.kitchenName,
      }));
      await setWaSession(db, mobile, "PICK_KITCHEN", { kitchens: kitchenOpts });
      await wa.send({
        to: from,
        body: [
          wt("wa.whichKitchen"),
          ...kitchenOpts.map((k) => `${k.n}. ${k.name}`),
        ].join("\n"),
        buttons: kitchenOpts.slice(0, 3).map((k) => k.slug),
      });
      return { ok: true, intent, needSlug: true, replies: replies() };
    }
    return placeOrRequestLunch({
      intent: "ORDER",
      slug,
      itemIndex,
      addressLabel,
      fulfillmentMode,
      payerMobile,
      forceLate: false,
    });
  }

  if (intent === "LATE") {
    const { slug, itemIndex, addressLabel, fulfillmentMode, payerMobile } =
      parseLateCommand(text);
    if (!slug) {
      const servicePin = await customerServicePin();
      if (!servicePin) return askForArea("LATE");
      const kitchens = await listKitchens(db, servicePin);
      await wa.send({
        to: from,
        body: [
          "Late order — which kitchen?",
          ...kitchens.map((k) => `• Late ${k.slugHandle}`),
          "",
          "Cook must accept, then you pay.",
          "Pickup: Late <kitchen> 1 PICKUP",
        ].join("\n"),
        buttons: kitchens.slice(0, 3).map((k) => `Late ${k.slugHandle}`),
      });
      return { ok: true, intent, needSlug: true, replies: replies() };
    }
    return placeOrRequestLunch({
      intent: "LATE",
      slug,
      itemIndex,
      addressLabel,
      fulfillmentMode,
      payerMobile,
      forceLate: true,
    });
  }

  if (intent === "CANCEL") {
    const { publicId: cancelId, checkoutId } = parseCancelCommand(text);
    try {
      if (checkoutId) {
        const checkout = await getCheckoutById(db, checkoutId);
        const { assertCustomerOwnsCheckout } = await import("../../http/orderOwnership.js");
        assertCustomerOwnsCheckout(checkout?.orders?.[0], mobile);
        const res = await cancelCheckout(db, checkoutId, { channel: "WHATSAPP_BOT" });
        const refundNote =
          res.mode === "refunded"
            ? "Refund initiated — usually a few hours on UPI/bank (up to 1–2 working days)."
            : res.mode === "cancel_requested"
              ? "Asked kitchen to cancel open paid days — waiting for Accept/Decline."
              : "Before cut-off only. Order again from Menu anytime.";
        await wa.send({
          to: from,
          body: [
            res.mode === "cancel_requested"
              ? `❎ Cancel requested · week ${checkoutId}`
              : `🚫 Cancelled week ${checkoutId}`,
            ...res.cancelled.map((o) => `• ${o.publicId}`),
            res.skipped.length
              ? `Skipped: ${res.skipped.map((s) => s.publicId).join(", ")}`
              : null,
            "",
            refundNote,
          ]
            .filter(Boolean)
            .join("\n"),
          buttons: res.mode === "cancel_requested" ? ["Orders"] : ["Menu"],
        });
        return {
          ok: true,
          intent,
          checkoutId,
          cancelled: res.cancelled,
          replies: replies(),
        };
      }

      if (cancelId) {
        const order = await getOrderByPublicId(db, cancelId);
        if (!order) throw new Error("Order not found");
        const { assertCustomerOwnsOrder } = await import("../../http/orderOwnership.js");
        assertCustomerOwnsOrder(order, mobile);
        const updated = await cancelOrder(db, cancelId, { channel: "WHATSAPP_BOT" });
        const requested = updated.mode === "cancel_requested";
        const refunded = updated.mode === "refunded";
        await wa.send({
          to: from,
          body: requested
            ? [
                `Asked kitchen to cancel · ${updated.publicId}`,
                `${updated.qty}× ${localizedDishName(waLocale, updated)} · ${updated.serviceDate}`,
                "",
                "Waiting for cook Accept or Decline. If accepted, refund usually takes a few hours.",
              ].join("\n")
            : [
                refunded
                  ? `🚫 Cancelled · refund started · ${updated.publicId}`
                  : `🚫 Cancelled ${updated.publicId}`,
                `${updated.qty}× ${localizedDishName(waLocale, updated)} · ${updated.serviceDate}`,
                "",
                refunded
                  ? "Money returns to the same UPI/bank — usually within a few hours (up to 1–2 working days)."
                  : "You can order again before cut-off from Menu.",
              ].join("\n"),
          buttons: requested ? ["Orders"] : ["Menu"],
        });
        return { ok: true, intent, publicId: cancelId, replies: replies() };
      }

      const { orders: history } = await listOrdersForCustomer(db, mobile, 10);
      const open = history.filter((o) => o.cancellable || o.cancelRequestable);
      if (!open.length) {
        await wa.send({
          to: from,
          body: "Nothing to cancel. After cut-off, paid orders need kitchen Accept; cooking/delivered need Help.",
          buttons: ["Menu", "Help"],
        });
        return { ok: true, intent, empty: true, replies: replies() };
      }
      await wa.send({
        to: from,
        body: [
          "Cancel which order?",
          ...open.slice(0, 5).map((o) => {
            const id =
              o.checkoutId && open.filter((x) => x.checkoutId === o.checkoutId).length > 1
                ? o.checkoutId
                : o.publicId;
            const tag = o.cancelRequestable ? " · ask kitchen" : "";
            return `• Cancel ${id} — ${o.serviceDate} · ${localizedDishName(waLocale, o)}${tag}`;
          }),
          "",
          "Week carts: Cancel CHK-xxxx cancels all open days in that checkout.",
        ].join("\n"),
        buttons: open.slice(0, 3).map((o) =>
          o.checkoutId && open.filter((x) => x.checkoutId === o.checkoutId).length > 1
            ? `Cancel ${o.checkoutId}`
            : `Cancel ${o.publicId}`,
        ),
      });
      return { ok: true, intent, needPublicId: true, replies: replies() };
    } catch (e) {
      if (httpStatusForError(e) >= 500) throw e;
      await wa.send({
        to: from,
        body: publicErrorMessage(e, waLocale),
        buttons: ["Menu", "Help"],
      });
      return { ok: true, intent, error: publicErrorMessage(e, waLocale), replies: replies() };
    }
  }

  return { ok: true, intent, unhandled: true as const, replies: replies() };
}
