import {
  downloadWhatsAppMedia,
  parseCookOrderAction,
  parseCookMenuAdd,
  parseDeliverCommand,
  parseLateDecideCommand,
} from "@localmeals/adapters";
import {
  acceptCancelRequest,
  approveLateOrder,
  declineCancelRequest,
  declineLateOrder,
  getOrderByPublicId,
  listPendingCancelRequests,
  listPendingLateOrders,
} from "../../services/orders.js";
import {
  addCookMenuItem,
  advanceOrderKitchenStatus,
  findCookByMobile,
  getCookDayStatus,
  listCookDailyMenu,
  markDelivered,
  updateCookMenuItem,
} from "../../services/cookOps.js";
import { saveMenuImageBuffer } from "../../uploads.js";
import { httpStatusForError, publicErrorMessage } from "../../httpErrors.js";
import { localizedMealPeriod, type Locale, type MsgKey } from "@localmeals/i18n";
import type { WaSession } from "../session.js";
import fs from "node:fs";

async function resolveInboundMenuImage(
  image: NonNullable<WaSession["image"]>,
): Promise<{ url: string } | { error: string }> {
  try {
    if (image.imageUrl?.startsWith("/uploads/")) {
      return { url: image.imageUrl };
    }
    if (image.imageBase64) {
      const buf = Buffer.from(image.imageBase64, "base64");
      const url = await saveMenuImageBuffer(buf, image.mimeType ?? "image/jpeg");
      return { url };
    }
    if (image.mediaId) {
      const { buffer, mimeType } = await downloadWhatsAppMedia(image.mediaId);
      const url = await saveMenuImageBuffer(buffer, image.mimeType ?? mimeType);
      return { url };
    }
    // Local mock: absolute path under uploads dir (dev only)
    if (image.imageUrl && fs.existsSync(image.imageUrl)) {
      const buf = fs.readFileSync(image.imageUrl);
      const url = await saveMenuImageBuffer(buf, image.mimeType ?? "image/jpeg");
      return { url };
    }
    return { error: "No image data" };
  } catch (e) {
    if (httpStatusForError(e) >= 500) throw e;
    return { error: (e as Error).message };
  }
}

type KitchenActionIntent =
  | "COOK_COOKING"
  | "COOK_PACK"
  | "COOK_DISPATCH"
  | "COOK_DELIVER";

function actionButton(intent: KitchenActionIntent, publicId: string) {
  const verb = {
    COOK_COOKING: "Cook",
    COOK_PACK: "Pack",
    COOK_DISPATCH: "Ship",
    COOK_DELIVER: "Done",
  }[intent];
  return `${verb} ${publicId}`;
}

function actionForOrder(order: {
  publicId: string;
  status: string;
  fulfillmentMode: string | null;
  logisticsMode: string | null;
}): { intent: KitchenActionIntent; label: MsgKey } | undefined {
  if (order.status === "PAID") return { intent: "COOK_COOKING", label: "wa.cookActionStart" };
  if (order.status === "COOKING") return { intent: "COOK_PACK", label: "wa.cookActionReady" };
  if (order.status === "PACKED") {
    return order.fulfillmentMode === "PICKUP" ||
      order.fulfillmentMode === "CUSTOMER_ARRANGE"
      ? { intent: "COOK_DELIVER", label: "wa.cookActionPickup" }
      : { intent: "COOK_DISPATCH", label: "wa.cookActionHandOff" };
  }
  if (
    (order.status === "DISPATCHED" || order.status === "DELAYED") &&
    order.logisticsMode !== "PARTNER"
  ) {
    return { intent: "COOK_DELIVER", label: "wa.cookActionDelivered" };
  }
  return undefined;
}

export async function handleCookOps(s: WaSession): Promise<object> {
  const {
    db, from, text, image, intent, wa, mobile, replies,
    clearWaSession, getWaSession, setWaSession, wt,
  } = s;
  let { waLocale } = { waLocale: s.waLocale };
  const setLocale = (v: Locale) => { s.waLocale = v; waLocale = v; };
  void setLocale;

  /** Kitchen ops — only if sender is a registered cook mobile. */
  if (
    intent === "COOK_STATUS" ||
    intent === "COOK_COOKING" ||
    intent === "COOK_PACK" ||
    intent === "COOK_DISPATCH" ||
    intent === "COOK_DELIVER" ||
    intent === "COOK_LATE_LIST" ||
    intent === "COOK_LATE_ACCEPT" ||
    intent === "COOK_LATE_DECLINE" ||
    intent === "COOK_MENU_ADD" ||
    intent === "COOK_MENU_LIST" ||
    intent === "COOK_MENU_SKIP" ||
    intent === "COOK_MENU_PHOTO" ||
    intent === "COOK_CANCEL_LIST"
  ) {
    const cook = await findCookByMobile(db, mobile);
    if (!cook) {
      await wa.send({
        to: from,
        body: "Kitchen commands work from the cook WhatsApp number only. Customers: Menu · Order · Late · Pay.",
        replyButtons: [
          { id: "Menu", title: wt("wa.button.browseMenu") },
          { id: "Help", title: wt("wa.button.help") },
        ],
      });
      return { ok: true, intent, error: "not_cook", replies: replies() };
    }

    // Applicants / suspended kitchens: tell them where they stand instead of desk commands.
    if (cook.onboardingStatus !== "LIVE" || !cook.isActive) {
      const { cookApplicationStatus } = await import("@localmeals/domain");
      const status = cookApplicationStatus(cook);
      const stateKey = {
        MISSING_DOCS: "wa.cookAppMissingDocs",
        IN_REVIEW: "wa.cookAppInReview",
        REJECTED: "wa.cookAppRejected",
        SUSPENDED: "wa.cookAppSuspended",
        LIVE: "wa.cookAppInReview",
      } as const;
      const missingKey = { FSSAI: "wa.cookAppNeedFssai", PAYOUT: "wa.cookAppNeedPayout" } as const;
      await wa.send({
        to: from,
        body: [
          wt(stateKey[status.state], { kitchen: cook.kitchenName }),
          ...status.missing.map((m) => `• ${wt(missingKey[m])}`),
        ].join("\n"),
        buttons: ["Help"],
      });
      return { ok: true, intent: "COOK_APPLICATION_STATUS", state: status.state, replies: replies() };
    }

    try {
      if (
        intent === "COOK_MENU_ADD" ||
        intent === "COOK_MENU_LIST" ||
        intent === "COOK_MENU_SKIP" ||
        intent === "COOK_MENU_PHOTO"
      ) {
        const { assertFeatureEnabled } = await import("../../services/featureFlags.js");
        try {
          await assertFeatureEnabled(
            db,
            "cook_wa_menu_enabled",
            "WhatsApp menu edits are temporarily paused — use the cook desk on the web",
          );
        } catch (e) {
          await wa.send({
            to: from,
            body: e instanceof Error ? e.message : "WhatsApp menu edits are temporarily paused",
            buttons: ["Status"],
          });
          return { ok: true, intent, error: "cook_wa_menu_off", replies: replies() };
        }
      }

      if (intent === "COOK_MENU_ADD") {
        const parsed = parseCookMenuAdd(text);
        if (!parsed.itemName || parsed.priceRupees == null) {
          await wa.send({
            to: from,
            body: [
              "Add today’s lunch plate like this:",
              "Add Sambar rice 80",
              "Add Chicken biryani 120 nonveg",
              "",
              "Then send a photo, or Skip.",
            ].join("\n"),
            buttons: ["My menu", "Status"],
          });
          return { ok: true, intent, needParse: true, replies: replies() };
        }
        const row = await addCookMenuItem(db, cook.slugHandle, {
          itemName: parsed.itemName,
          priceRupees: parsed.priceRupees,
          isVeg: parsed.isVeg ?? true,
          mealType: "LUNCH",
        });
        await setWaSession(db, mobile, "AWAIT_MENU_PHOTO", {
          menuItemId: row.id,
          cookSlug: cook.slugHandle,
          itemName: row.itemName,
        });
        await wa.send({
          to: from,
          body: [
            `✅ Added · ${row.itemName} · ₹${(row.pricePaise / 100).toFixed(0)}`,
            `${row.isVeg ? "Veg" : "Non-veg"} · lunch today`,
            "",
            "Send a photo now to show on the menu, or Skip.",
          ].join("\n"),
          buttons: ["Skip", "My menu", "Status"],
        });
        return {
          ok: true,
          intent,
          menuItemId: row.id,
          itemName: row.itemName,
          replies: replies(),
        };
      }

      if (intent === "COOK_MENU_LIST") {
        const day = await listCookDailyMenu(db, cook.slugHandle, { view: "day", mealType: "LUNCH" });
        const weekly =
          day.view === "day" && Array.isArray(day.weeklyForDay) ? day.weeklyForDay : [];
        const plates = [...day.menus.filter((m) => m.isAvailable), ...weekly];
        if (!plates.length) {
          await wa.send({
            to: from,
            body: [
              `No lunch plates for ${day.serviceDate} yet.`,
              "Add one: Add Sambar rice 80",
            ].join("\n"),
            buttons: ["Status"],
          });
          return { ok: true, intent, empty: true, replies: replies() };
        }
        await wa.send({
          to: from,
          body: [
            `📋 ${cook.kitchenName} · lunch ${day.serviceDate}`,
            ...plates.map(
              (m, i) =>
                `${i + 1}. ${m.itemName} · ₹${(m.pricePaise / 100).toFixed(0)}${m.isVeg ? "" : " · NV"}${m.imageUrl ? " · 📷" : ""}`,
            ),
            "",
            "Add another: Add <dish> <rupees>",
          ].join("\n"),
          buttons: ["Status", "Skip"],
        });
        return { ok: true, intent, count: plates.length, replies: replies() };
      }

      if (intent === "COOK_MENU_SKIP") {
        const sess = await getWaSession(db, mobile);
        if (sess?.step === "AWAIT_MENU_PHOTO") {
          await clearWaSession(db, mobile);
          await wa.send({
            to: from,
            body: "Skipped photo. Plate stays on today’s menu without an image.",
            buttons: ["My menu", "Status"],
          });
          return { ok: true, intent, skipped: true, replies: replies() };
        }
        await wa.send({
          to: from,
          body: "Nothing to skip. Add a plate first: Add Sambar rice 80",
          buttons: ["My menu", "Status"],
        });
        return { ok: true, intent, nothing: true, replies: replies() };
      }

      if (intent === "COOK_MENU_PHOTO") {
        const sess = await getWaSession(db, mobile);
        if (sess?.step !== "AWAIT_MENU_PHOTO" || !sess.payload.menuItemId) {
          await wa.send({
            to: from,
            body: "Add a plate first (Add Sambar rice 80), then send the photo.",
            buttons: ["My menu", "Status"],
          });
          return { ok: true, intent, needAddFirst: true, replies: replies() };
        }
        if (!image) {
          await wa.send({
            to: from,
            body: "Send an image for the plate, or Skip.",
            buttons: ["Skip", "My menu"],
          });
          return { ok: true, intent, needImage: true, replies: replies() };
        }
        const resolved = await resolveInboundMenuImage(image);
        if ("error" in resolved) {
          await wa.send({
            to: from,
            body: `Could not save photo: ${resolved.error}`,
            buttons: ["Skip", "My menu"],
          });
          return { ok: true, intent, error: resolved.error, replies: replies() };
        }
        const updated = await updateCookMenuItem(
          db,
          sess.payload.cookSlug ?? cook.slugHandle,
          sess.payload.menuItemId,
          { imageUrl: resolved.url },
        );
        await clearWaSession(db, mobile);
        await wa.send({
          to: from,
          body: [
            `📷 Photo attached · ${updated.itemName}`,
            "Customers will see it on Menu / kitchen page.",
          ].join("\n"),
          buttons: ["My menu", "Status"],
        });
        return {
          ok: true,
          intent,
          menuItemId: updated.id,
          imageUrl: updated.imageUrl,
          replies: replies(),
        };
      }

      if (intent === "COOK_CANCEL_LIST") {
        const cancelPending = await listPendingCancelRequests(db, cook.slugHandle);
        if (!cancelPending.orders.length) {
          await wa.send({
            to: from,
            body: "No cancel requests waiting.\n\nTap Status for today’s queue.",
            buttons: ["Status", "Late requests"],
          });
          return { ok: true, intent, empty: true, replies: replies() };
        }
        await wa.send({
          to: from,
          body: [
            `❎ Cancel requests · ${cook.kitchenName}`,
            ...cancelPending.orders.map(
              (o) =>
                `• ${o.publicId} · ${o.qty}× ${o.itemName}\n  ${o.customerMobile}\n  📍 ${o.deliveryTargetAddress || "—"}`,
            ),
            "",
            "Accept → full refund. Decline → keep cooking.",
          ].join("\n"),
          buttons: cancelPending.orders
            .slice(0, 3)
            .flatMap((o) => [`Accept ${o.publicId}`, `Decline ${o.publicId}`])
            .slice(0, 3),
        });
        return { ok: true, intent, count: cancelPending.orders.length, replies: replies() };
      }

      if (intent === "COOK_LATE_LIST") {
        const pending = await listPendingLateOrders(db, cook.slugHandle);
        if (!pending.orders.length) {
          await wa.send({
            to: from,
            body: `No late requests waiting.\n\nTap Status for today’s paid queue.`,
            buttons: ["Status", "Cooking"],
          });
          return { ok: true, intent, empty: true, replies: replies() };
        }
        const lines = pending.orders.map(
          (o) =>
            `• ${o.publicId} · ${o.qty}× ${o.itemName}\n  ${o.customerMobile}\n  📍 ${o.deliveryTargetAddress}`,
        );
        await wa.send({
          to: from,
          body: [
            `⏰ Late requests · ${cook.kitchenName}`,
            ...lines,
            "",
            "Accept → customer gets pay link. Decline → no charge.",
          ].join("\n"),
          buttons: pending.orders
            .slice(0, 3)
            .flatMap((o) => [`Accept ${o.publicId}`, `Decline ${o.publicId}`])
            .slice(0, 3),
        });
        return { ok: true, intent, count: pending.orders.length, replies: replies() };
      }

      if (intent === "COOK_LATE_ACCEPT") {
        const { publicId } = parseLateDecideCommand(text);
        if (!publicId) {
          const pending = await listPendingLateOrders(db, cook.slugHandle);
          await wa.send({
            to: from,
            body: pending.orders.length
              ? ["Accept which late request?", ...pending.orders.map((o) => `• Accept ${o.publicId}`)].join(
                  "\n",
                )
              : "No late requests. Send Late requests.",
            buttons: pending.orders.slice(0, 3).map((o) => `Accept ${o.publicId}`),
          });
          return { ok: true, intent, needPublicId: true, replies: replies() };
        }
        const order = await getOrderByPublicId(db, publicId);
        if (!order || order.cookId !== cook.id) {
          throw new Error("Request not found for your kitchen");
        }
        if (order.status === "CANCEL_REQUESTED") {
          await acceptCancelRequest(db, publicId, { channel: "WHATSAPP_BOT" });
          await wa.send({
            to: from,
            body: [
              `✅ Cancel allowed · ${publicId}`,
              "Customer will get a full refund.",
            ].join("\n"),
            buttons: ["Status"],
          });
          return { ok: true, intent, publicId, cancelAccepted: true, replies: replies() };
        }
        const approved = await approveLateOrder(db, publicId);
        await wa.send({
          to: from,
          body: [
            `✅ Accepted ${approved.publicId}`,
            "Pay link sent to customer on WhatsApp.",
            "You’ll see it under Status after they pay.",
          ].join("\n"),
          buttons: ["Late requests", "Status"],
        });
        return {
          ok: true,
          intent,
          publicId: approved.publicId,
          paymentUrl: approved.paymentUrl,
          gatewayTxnId: approved.gatewayTxnId,
          replies: replies(),
        };
      }

      if (intent === "COOK_LATE_DECLINE") {
        const { publicId } = parseLateDecideCommand(text);
        if (!publicId) {
          const pending = await listPendingLateOrders(db, cook.slugHandle);
          await wa.send({
            to: from,
            body: pending.orders.length
              ? ["Decline which late request?", ...pending.orders.map((o) => `• Decline ${o.publicId}`)].join(
                  "\n",
                )
              : "No late requests.",
            buttons: pending.orders.slice(0, 3).map((o) => `Decline ${o.publicId}`),
          });
          return { ok: true, intent, needPublicId: true, replies: replies() };
        }
        const order = await getOrderByPublicId(db, publicId);
        if (!order || order.cookId !== cook.id) {
          throw new Error("Request not found for your kitchen");
        }
        if (order.status === "CANCEL_REQUESTED") {
          await declineCancelRequest(db, publicId, "Kitchen could not cancel — food is being prepared", {
            channel: "WHATSAPP_BOT",
          });
          await wa.send({
            to: from,
            body: `❌ Kept order ${publicId}. Customer notified — continue cooking.`,
            buttons: ["Status", "Cooking"],
          });
          return { ok: true, intent, publicId, cancelDeclined: true, replies: replies() };
        }
        await declineLateOrder(db, publicId, "Kitchen could not take a late order");
        await wa.send({
          to: from,
          body: `❌ Declined ${publicId}. Customer notified — no charge.`,
          buttons: ["Late requests", "Status"],
        });
        return { ok: true, intent, publicId, replies: replies() };
      }

      if (intent === "COOK_STATUS") {
        const day = await getCookDayStatus(db, cook.slugHandle);
        const pending = await listPendingLateOrders(db, cook.slugHandle);
        const cancelPending = await listPendingCancelRequests(db, cook.slugHandle);
        const byStatus = (status: string) => day.orders.filter((order) => order.status === status);
        const paid = byStatus("PAID");
        const cooking = byStatus("COOKING");
        const packed = byStatus("PACKED");
        const pickupReady = packed.filter(
          (order) =>
            order.fulfillmentMode === "PICKUP" ||
            order.fulfillmentMode === "CUSTOMER_ARRANGE",
        );
        const deliveryReady = packed.filter(
          (order) =>
            order.fulfillmentMode !== "PICKUP" &&
            order.fulfillmentMode !== "CUSTOMER_ARRANGE",
        );
        const deliveredBySelf = day.orders.filter(
          (order) =>
            (order.status === "DISPATCHED" || order.status === "DELAYED") &&
            order.logisticsMode !== "PARTNER",
        );
        const partnerWaiting = day.orders.filter(
          (order) =>
            order.logisticsMode === "PARTNER" &&
            ["ASSIGNING_RIDER", "DISPATCHED", "DELAYED", "LOGISTICS_EXCEPTION"].includes(order.status),
        );
        const actionOrders = day.orders.flatMap((order) => {
          const action = actionForOrder(order);
          return action ? [{ order, ...action }] : [];
        });
        const countLabel = (rows: typeof day.orders) =>
          wt("wa.cookPaidCount", {
            orders: rows.length,
            plates: rows.reduce((total, order) => total + order.qty, 0),
          });
        // Orders needing the cook's action first, so paging never hides them.
        const PAGE = 15;
        const page = Math.max(1, Number(text.trim().match(/\d{1,2}$/)?.[0] ?? 1));
        const urgency: Record<string, number> = { PAID: 0, COOKING: 1, PACKED: 2, DISPATCHED: 3, DELAYED: 3 };
        const ordered = [
          ...day.orders
            .filter((o) => actionForOrder(o))
            .sort((a, b) => (urgency[a.status] ?? 9) - (urgency[b.status] ?? 9)),
          ...day.orders.filter((o) => !actionForOrder(o)),
        ];
        const pages = Math.max(1, Math.ceil(ordered.length / PAGE));
        const pageOrders = ordered.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);
        const lines = pageOrders.map((order) => {
          const statusKey = `wa.status.${order.status}` as MsgKey;
          const statusLabel = wt(statusKey) !== statusKey
            ? wt(statusKey)
            : order.status.replaceAll("_", " ").toLowerCase();
          const action = actionForOrder(order);
          return [
            `• ${localizedMealPeriod(waLocale, order.mealType)} · ${order.publicId}`,
            `  ${order.qty}× ${order.itemName} · ${statusLabel}`,
            action ? `  → ${wt(action.label)} (${actionButton(action.intent, order.publicId)})` : null,
          ].filter(Boolean).join("\n");
        });
        const moreOrders =
          pages > 1
            ? wt("wa.cookStatusPage", { page: Math.min(page, pages), pages, next: Math.min(page, pages) < pages ? Math.min(page, pages) + 1 : 1 })
            : null;
        const dashboard = [
          wt("wa.cookStatusTitle", { kitchen: cook.kitchenName, date: day.serviceDate }),
          "",
          countLabel(paid),
          wt("wa.cookCookingCount", {
            orders: cooking.length,
            plates: cooking.reduce((total, order) => total + order.qty, 0),
          }),
          wt("wa.cookReadyCount", {
            orders: deliveryReady.length,
            plates: deliveryReady.reduce((total, order) => total + order.qty, 0),
          }),
          wt("wa.cookPickupCount", {
            orders: pickupReady.length,
            plates: pickupReady.reduce((total, order) => total + order.qty, 0),
          }),
          wt("wa.cookDeliveryCount", {
            orders: deliveredBySelf.length,
            plates: deliveredBySelf.reduce((total, order) => total + order.qty, 0),
          }),
          partnerWaiting.length ? `${wt("wa.cookPartnerWait")} · ${partnerWaiting.length}` : null,
          pending.orders.length || cancelPending.orders.length ? "" : null,
          pending.orders.length || cancelPending.orders.length ? wt("wa.cookNeedsAttention") : null,
          pending.orders.length
            ? wt("wa.cookLateCount", { count: pending.orders.length })
            : null,
          cancelPending.orders.length
            ? wt("wa.cookCancelCount", { count: cancelPending.orders.length })
            : null,
          "",
          ...(lines.length ? lines : [wt("wa.cookAllClear")]),
          moreOrders,
          pending.orders.length || cancelPending.orders.length
            ? "\nReview each request before deciding. Accept cancellation means refund."
            : null,
        ].filter(Boolean).join("\n");
        await wa.send({
          to: from,
          body: dashboard,
          replyButtons: [
            pages > 1 && Math.min(page, pages) < pages
              ? { id: `Status ${Math.min(page, pages) + 1}`, title: `Status ${Math.min(page, pages) + 1}` }
              : { id: "Late requests", title: "Late requests" },
            { id: "Cancel requests", title: "Cancel requests" },
            { id: "Menu", title: wt("wa.customerMenu") },
          ],
        });
        if (actionOrders.length) {
          await wa.send({
            to: from,
            body: "Choose one order. Each action updates only that order; batch actions are disabled.",
            list: {
              buttonText: "Choose order",
              sections: [{
                title: "Next actions",
                rows: actionOrders.slice(0, 10).map(({ order, intent: actionIntent, label }) => ({
                  id: actionButton(actionIntent, order.publicId),
                  title: `${wt(label)} #${order.publicId.slice(-4)}`.slice(0, 24),
                  description: `${localizedMealPeriod(waLocale, order.mealType)} · ${order.qty}× ${order.itemName}`.slice(0, 72),
                })),
              }],
            },
          });
        }
        return {
          ok: true,
          intent,
          count: day.orders.length,
          latePending: pending.orders.length,
          replies: replies(),
        };
      }

      if (
        intent === "COOK_COOKING" ||
        intent === "COOK_PACK" ||
        intent === "COOK_DISPATCH"
      ) {
        const fromStatus =
          intent === "COOK_COOKING"
            ? "PAID"
            : intent === "COOK_PACK"
              ? "COOKING"
              : "PACKED";
        const toStatus =
          intent === "COOK_COOKING"
            ? "COOKING"
            : intent === "COOK_PACK"
              ? "PACKED"
              : "DISPATCHED";
        const day = await getCookDayStatus(db, cook.slugHandle);
        const eligible = day.orders.filter((order) => {
          if (order.status !== fromStatus) return false;
          return (
            intent !== "COOK_DISPATCH" ||
            (order.fulfillmentMode !== "PICKUP" &&
              order.fulfillmentMode !== "CUSTOMER_ARRANGE")
          );
        });
        const parsedAction = parseCookOrderAction(text);
        let selected = eligible;

        if (parsedAction?.mode === "ALL") {
          await wa.send({
            to: from,
            body: wt("wa.cookNoBulk"),
            buttons: ["Status"],
          });
          return { ok: true, intent, error: "bulk_action_disabled", replies: replies() };
        }

        if (parsedAction?.mode === "ORDER") {
          selected = eligible.filter((order) => order.publicId === parsedAction.publicId);
          if (!selected.length) {
            await wa.send({
              to: from,
              body: `${parsedAction.publicId} is not waiting for ${actionButton(intent, "").trim()} today. Tap Status to review the kitchen queue.`,
              buttons: ["Status"],
            });
            return { ok: true, intent, error: "order_not_waiting", replies: replies() };
          }
        } else if (eligible.length > 1) {
          await wa.send({
            to: from,
            body: [
              `${eligible.length} orders are waiting for this step across today’s meals.`,
              "Choose one order. Bulk changes are disabled.",
              ...eligible.map((order) => `• ${actionButton(intent, order.publicId)}`),
            ].join("\n"),
            list: {
              buttonText: "Choose order",
              sections: [{
                title: "Eligible orders",
                rows: eligible.slice(0, 10).map((order) => ({
                  id: actionButton(intent, order.publicId),
                  title: `${wt(intent === "COOK_COOKING" ? "wa.cookActionStart" : intent === "COOK_PACK" ? "wa.cookActionReady" : "wa.cookActionHandOff")} #${order.publicId.slice(-4)}`.slice(0, 24),
                  description: `${localizedMealPeriod(waLocale, order.mealType)} · ${order.qty}× ${order.itemName}`.slice(0, 72),
                })),
              }],
            },
          });
          return { ok: true, intent, needOrderChoice: true, replies: replies() };
        } else if (!eligible.length) {
          const message =
            intent === "COOK_COOKING"
              ? "No paid orders are waiting to start. Tap Kitchen desk to refresh."
              : intent === "COOK_PACK"
                ? "No cooking orders are waiting to be marked ready. Tap Kitchen desk to refresh."
                : "No delivery orders are ready for handoff. Pickup orders appear in the Kitchen desk list.";
          await wa.send({
            to: from,
            body: message,
            replyButtons: [
              { id: "Status", title: "Kitchen desk" },
              { id: "Menu", title: wt("wa.customerMenu") },
            ],
          });
          return { ok: true, intent, empty: true, replies: replies() };
        }

        const updated = await advanceOrderKitchenStatus(db, selected[0]!.publicId, toStatus, {
          cookId: cook.id,
          channel: "WHATSAPP_BOT",
        });
        const label =
          intent === "COOK_COOKING"
            ? wt("status.cook.startCooking")
            : intent === "COOK_PACK"
              ? wt("status.cook.markPacked")
              : wt("status.cook.dispatch");
        const nextAction = actionForOrder(updated);
        await wa.send({
          to: from,
          body: wt("wa.cookActionSuccess", {
            id: updated.publicId,
            status: label,
          }),
          replyButtons: [
            ...(nextAction
              ? [{
                  id: actionButton(nextAction.intent, updated.publicId),
                  title: `${wt(nextAction.label)} #${updated.publicId.slice(-4)}`.slice(0, 20),
                }]
              : []),
            { id: "Status", title: "Kitchen desk" },
            { id: "Menu", title: wt("wa.customerMenu") },
          ],
        });
        return {
          ok: true,
          intent,
          count: 1,
          publicIds: [updated.publicId],
          replies: replies(),
        };
      }

      if (intent === "COOK_DELIVER") {
        const { publicId } = parseDeliverCommand(text);
        if (!publicId) {
          const day = await getCookDayStatus(db, cook.slugHandle);
          const open = day.orders.filter((order) => {
            const action = actionForOrder(order);
            return action?.intent === "COOK_DELIVER";
          });
          await wa.send({
            to: from,
            body: open.length
              ? [
                  "Choose one order to confirm pickup or delivery:",
                  ...open.map((order) => `• ${actionButton("COOK_DELIVER", order.publicId)} · ${order.qty}× ${order.itemName}`),
                ].join("\n")
              : "No self-delivery or pickup orders are ready to close. Partner deliveries update automatically.",
            ...(open.length
              ? {
                  list: {
                    buttonText: "Choose order",
                    sections: [{
                      title: "Ready to close",
                      rows: open.slice(0, 10).map((order) => ({
                        id: actionButton("COOK_DELIVER", order.publicId),
                        title: `${wt(order.fulfillmentMode === "PICKUP" || order.fulfillmentMode === "CUSTOMER_ARRANGE" ? "wa.cookActionPickup" : "wa.cookActionDelivered")} #${order.publicId.slice(-4)}`.slice(0, 24),
                        description: `${localizedMealPeriod(waLocale, order.mealType)} · ${order.qty}× ${order.itemName}`.slice(0, 72),
                      })),
                    }],
                  },
                }
              : { buttons: ["Status"] }),
          });
          return { ok: true, intent, needPublicId: true, replies: replies() };
        }
        const updated = await markDelivered(db, publicId, {
          cookId: cook.id,
          channel: "WHATSAPP_BOT",
        });
        await wa.send({
          to: from,
          body: wt("wa.cookActionSuccess", {
            id: updated.publicId,
            status: wt("wa.status.DELIVERED"),
          }),
          replyButtons: [
            { id: "Status", title: "Kitchen desk" },
            { id: "Menu", title: wt("wa.customerMenu") },
          ],
        });
        return { ok: true, intent, publicId, status: updated.status, replies: replies() };
      }
    } catch (e) {
      if (httpStatusForError(e) >= 500) throw e;
      await wa.send({
        to: from,
        body: publicErrorMessage(e, waLocale),
        buttons: ["Status"],
      });
      return { ok: true, intent, error: publicErrorMessage(e, waLocale), replies: replies() };
    }
  }

  return { ok: true, intent, unhandled: true as const, replies: replies() };
}
