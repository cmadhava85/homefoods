import { and, eq, gte, isNull, or } from "drizzle-orm";
import { dailyMenus, orders, type Db } from "@localmeals/db";
import { DomainError, addDaysISO, isTerminal, serviceDateISO, type OrderState } from "@localmeals/domain";
import { enqueueOutbox } from "./outboxEnqueue.js";
import { logAdmin } from "./admin.js";

/**
 * Ops fix of an open order's delivery text / note (typo, flat number, landmark).
 * PIN, distance and fees are not touched — a different area needs cancel + reorder.
 */
export async function adminCorrectOrderDelivery(
  db: Db,
  publicId: string,
  input: { deliveryTargetAddress?: string; deliveryNote?: string | null; reason: string },
) {
  const order = await db.query.orders.findFirst({ where: (t, { eq: e }) => e(t.publicId, publicId) });
  if (!order) throw DomainError.notFound("Order not found");
  const status = order.status as OrderState;
  if (isTerminal(status) || status === "FAILED") {
    throw DomainError.conflict(`Order is ${status} — nothing to correct`);
  }
  const address = input.deliveryTargetAddress?.replace(/\s+/g, " ").trim();
  if (address !== undefined && order.fulfillmentMode === "PICKUP") {
    throw DomainError.badRequest("Pickup orders have no delivery address");
  }
  if (address !== undefined && address.length < 5) throw DomainError.badRequest("Address is too short");
  const note =
    input.deliveryNote === undefined ? undefined : input.deliveryNote?.replace(/\s+/g, " ").trim().slice(0, 200) || null;

  const next = {
    deliveryTargetAddress: address ?? order.deliveryTargetAddress,
    deliveryNote: note === undefined ? order.deliveryNote : note,
  };
  if (next.deliveryTargetAddress === order.deliveryTargetAddress && next.deliveryNote === order.deliveryNote) {
    return { publicId, ...next, changed: false };
  }
  await db
    .update(orders)
    .set({ ...next, updatedAt: new Date() })
    .where(eq(orders.id, order.id));
  await logAdmin(db, "ORDER_DELIVERY_CORRECTED", "order", publicId, input.reason, {
    before: { deliveryTargetAddress: order.deliveryTargetAddress, deliveryNote: order.deliveryNote },
    after: next,
  });
  const cook = await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.id, order.cookId) });
  if (cook) {
    // Same alert the cook gets when a customer changes the address.
    await enqueueOutbox(db, "OrderAddressChanged", {
      publicId,
      cookMobile: cook.mobileNumber,
      cookId: cook.id,
      customerMobile: order.customerMobile,
      itemName: order.itemName,
      qty: order.qty,
      serviceDate: order.serviceDate,
      mealType: order.mealType,
      deliveryTargetAddress: next.deliveryNote
        ? `${next.deliveryTargetAddress} (${next.deliveryNote})`
        : next.deliveryTargetAddress,
      previousAddress: order.deliveryTargetAddress,
    });
  }
  return { publicId, ...next, changed: true };
}

/** A kitchen's current plates (dated from today, plus weekly repeats), including hidden ones. */
export async function adminListCookMenus(db: Db, cookId: string) {
  const today = serviceDateISO();
  const rows = await db
    .select({
      id: dailyMenus.id,
      itemName: dailyMenus.itemName,
      serviceDate: dailyMenus.serviceDate,
      dayOfWeek: dailyMenus.dayOfWeek,
      mealType: dailyMenus.mealType,
      pricePaise: dailyMenus.pricePaise,
      isAvailable: dailyMenus.isAvailable,
    })
    .from(dailyMenus)
    .where(
      and(
        eq(dailyMenus.cookId, cookId),
        or(
          gte(dailyMenus.serviceDate, today),
          isNull(dailyMenus.serviceDate),
        ),
      ),
    )
    .orderBy(dailyMenus.serviceDate, dailyMenus.mealType, dailyMenus.id)
    .limit(200);
  const until = addDaysISO(today, 13);
  return { menus: rows.filter((r) => r.serviceDate == null || r.serviceDate <= until) };
}

/** Take a wrong / unsafe plate off sale (or put it back). Existing orders are not changed. */
export async function adminSetMenuAvailability(
  db: Db,
  menuId: number,
  input: { available: boolean; reason: string },
) {
  const menu = await db.query.dailyMenus.findFirst({ where: (t, { eq: e }) => e(t.id, menuId) });
  if (!menu) throw DomainError.notFound("Plate not found");
  if (menu.isAvailable !== input.available) {
    await db.update(dailyMenus).set({ isAvailable: input.available }).where(eq(dailyMenus.id, menuId));
    await logAdmin(db, input.available ? "MENU_RESTORED" : "MENU_HIDDEN", "menu", String(menuId), input.reason, {
      cookId: menu.cookId,
      itemName: menu.itemName,
      serviceDate: menu.serviceDate,
    });
    const cook = await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.id, menu.cookId) });
    if (cook && !input.available) {
      try {
        const { getWhatsAppProvider } = await import("@localmeals/adapters");
        await getWhatsAppProvider().send({
          to: cook.mobileNumber,
          body: `HomeSamayal took “${menu.itemName}” off sale: ${input.reason}. Orders already placed are not affected. Reply Help if this is a mistake.`,
          buttons: ["Help"],
        });
      } catch (err) {
        console.warn("[menu-hide] WhatsApp failed", err);
      }
    }
  }
  return { id: menuId, itemName: menu.itemName, isAvailable: input.available };
}
