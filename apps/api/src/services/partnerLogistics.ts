import { DomainError } from "@localmeals/domain";
import { cookProfiles, orders, type Db } from "@localmeals/db";
import { getLogisticsProvider, isMockLogistics } from "@localmeals/adapters";
import { and, asc, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import { isFeatureEnabled } from "@localmeals/domain";
import {
  LogEvent,
  bindTrace,
  createServiceLogger,
  orderTriageFields,
} from "@localmeals/observability";
import { assertFeatureEnabled } from "./featureFlags.js";
import { getFeatureFlags } from "./featureFlags.js";
import { notifyOrderStatus } from "./orderStatusNotifications.js";
import { enqueueOutbox } from "./outboxEnqueue.js";
import { transitionOrder } from "./orders.js";

const logisticsLog = createServiceLogger("localmeals-api");

function kitchenPickupLine(cook: {
  kitchenName: string;
  pinCode: string;
  pickupLandmark?: string | null;
}) {
  return [cook.kitchenName, cook.pickupLandmark, `Area ${cook.pinCode}`]
    .filter(Boolean)
    .join(", ");
}

function toCoord(v: string | number | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Rough city label for Shadowfax when only a pin is known (Chennai MVP pin). */
function cityFromPin(pin: string | null | undefined): string | null {
  const p = (pin ?? "").trim();
  if (p.startsWith("600")) return "Chennai";
  return null;
}

/**
 * True when this cook should use partner logistics on dispatch
 * (platform flag on + cook.deliveryType PARTNER).
 */
export async function cookUsesPartnerDelivery(db: Db, cookId: string): Promise<boolean> {
  const flags = await getFeatureFlags(db);
  if (!isFeatureEnabled(flags, "partner_delivery_enabled")) return false;
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.id, cookId),
  });
  return cook?.deliveryType === "PARTNER";
}

/**
 * Claim PACKED before the external call. A timeout stays held for reconciliation;
 * it must never cause an automatic second shipment creation.
 */
export async function dispatchViaPartner(
  db: Db,
  order: typeof orders.$inferSelect,
  cook: typeof cookProfiles.$inferSelect,
) {
  await assertFeatureEnabled(
    db,
    "partner_delivery_enabled",
    "Partner delivery is turned off by admin",
  );
  if (order.fulfillmentMode === "PICKUP") {
    throw DomainError.badRequest("Pickup orders do not use partner delivery");
  }

  const claimed = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, order.id))
      .for("update");
    if (!current) throw new Error("Order not found");
    if (current.status === "ASSIGNING_RIDER" && current.logisticsMode === "PARTNER") {
      if (current.partnerShipmentId) return current;
      throw DomainError.conflict(
        "Partner shipment creation is already in progress or requires reconciliation",
      );
    }
    if (current.status !== "PACKED") {
      throw DomainError.conflict("Only a paid, packed order can be sent to partner delivery");
    }
    const updated = await transitionOrder(
      tx,
      current.id,
      "ASSIGNING_RIDER",
      { logisticsMode: "PARTNER" },
    );
    await notifyOrderStatus(tx, current, "ASSIGNING_RIDER");
    return updated;
  });
  if (claimed.partnerShipmentId) {
    return {
      order: claimed,
      partnerShipmentId: claimed.partnerShipmentId,
      trackingUrl: claimed.partnerTrackingUrl,
      status: claimed.status,
    };
  }
  const logistics = getLogisticsProvider();
  const traceId = order.traceId?.trim() || undefined;
  if (traceId) {
    bindTrace({
      traceId,
      publicId: order.publicId,
      customerMobile: order.customerMobile,
      cookSlug: cook.slugHandle,
      cookId: cook.id,
      orderId: order.id,
      status: order.status,
      mealType: order.mealType,
      serviceDate: order.serviceDate,
    });
  }
  logisticsLog.info(
    {
      event: LogEvent.THIRD_PARTY_REQUEST,
      provider: logistics.name,
      action: "createShipment",
      ...orderTriageFields({
        traceId,
        publicId: order.publicId,
        orderId: order.id,
        customerMobile: order.customerMobile,
        cookSlug: cook.slugHandle,
        cookId: cook.id,
        status: order.status,
        mealType: order.mealType,
        serviceDate: order.serviceDate,
        itemName: order.itemName,
        qty: order.qty,
      }),
    },
    "logistics createShipment",
  );

  try {
    const [customer, dropAddress] = await Promise.all([
      db.query.users.findFirst({
        where: (t, { eq: e }) => e(t.mobileNumber, order.customerMobile),
      }),
      order.addressId != null
        ? db.query.addresses.findFirst({
            where: (t, { eq: e }) => e(t.id, order.addressId!),
          })
        : Promise.resolve(undefined),
    ]);

    const pickupCity = cityFromPin(cook.pinCode);
    const dropCity = cityFromPin(dropAddress?.pinCode ?? customer?.pinCode) ?? pickupCity;
    const shipment = await logistics.createShipment({
      orderPublicId: order.publicId,
      pickupAddress: kitchenPickupLine(cook),
      dropAddress: order.deliveryTargetAddress,
      customerMobile: order.customerMobile,
      cookMobile: cook.mobileNumber,
      notes: `${order.qty}× ${order.itemName}`,
      traceId,
      pickupLat: toCoord(cook.lat),
      pickupLng: toCoord(cook.lng),
      dropLat: toCoord(dropAddress?.lat),
      dropLng: toCoord(dropAddress?.lng),
      foodPaise: order.foodPaise * order.qty,
      pickupName: cook.kitchenName,
      dropName: customer?.fullName ?? null,
      pickupCity,
      dropCity,
      itemName: order.itemName,
      itemQty: order.qty,
      itemPricePaise: order.foodPaise,
    });
    const trackingUrl =
      shipment.trackingUrl?.trim() ||
      partnerTrackingUrl(shipment.partnerShipmentId);
    const saved = await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, order.id))
        .for("update");
      if (!current) throw new Error("Order not found");
      if (
        current.partnerShipmentId &&
        current.partnerShipmentId !== shipment.partnerShipmentId
      ) {
        throw DomainError.conflict("Partner shipment ID does not match the order");
      }
      const [updated] = await tx
        .update(orders)
        .set({
          logisticsMode: "PARTNER",
          partnerShipmentId: shipment.partnerShipmentId,
          partnerTrackingUrl: trackingUrl,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, order.id))
        .returning();
      return updated;
    });

    if (saved.status === "REFUNDED") {
      await cancelPartnerShipment(db, saved, "order_refunded_during_dispatch");
      return {
        order: saved,
        partnerShipmentId: shipment.partnerShipmentId,
        trackingUrl,
        status: saved.status,
      };
    }

    if (isMockLogistics() && logistics.name === "mock") {
      const mock = logistics as { setStatus?: (id: string, s: "CREATED") => void };
      mock.setStatus?.(shipment.partnerShipmentId, "CREATED");
    }

    const updated =
      shipment.status === "CREATED" || shipment.status === "ASSIGNED"
        ? saved
        : await applyPartnerShipmentUpdate(db, {
            partnerShipmentId: shipment.partnerShipmentId,
            status: shipment.status,
            trackingUrl,
            orderPublicId: order.publicId,
          });
    return {
      order: updated,
      partnerShipmentId: shipment.partnerShipmentId,
      trackingUrl,
      status: updated.status,
    };
  } catch (error) {
    logisticsLog.error(
      { err: error, orderId: order.id, publicId: order.publicId, provider: logistics.name },
      "partner shipment creation failed; order held for reconciliation",
    );
    const current = await db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, order.id))
        .for("update");
      if (!locked) throw new Error("Order not found");
      if (locked.status !== "ASSIGNING_RIDER" || locked.partnerShipmentId) return locked;
      const updated = await transitionOrder(tx, locked.id, "LOGISTICS_EXCEPTION");
      await notifyOrderStatus(tx, locked, "LOGISTICS_EXCEPTION");
      return updated;
    });
    if (current.status === "REFUNDED") {
      await cancelPartnerShipment(db, current, "order_refunded_during_dispatch");
      return {
        order: current,
        partnerShipmentId: current.partnerShipmentId ?? "",
        trackingUrl: current.partnerTrackingUrl,
        status: current.status,
      };
    }
    if (
      current.status !== "ASSIGNING_RIDER" &&
      current.status !== "LOGISTICS_EXCEPTION"
    ) {
      return {
        order: current,
        partnerShipmentId: current.partnerShipmentId ?? "",
        trackingUrl: current.partnerTrackingUrl,
        status: current.status,
      };
    }
    throw new DomainError(
      "Partner delivery could not be confirmed; the order requires reconciliation",
      503,
      "logistics_dispatch_ambiguous",
    );
  }

}

export async function cancelPartnerShipment(
  db: Db,
  order: Pick<typeof orders.$inferSelect, "id" | "publicId" | "partnerShipmentId">,
  reason: string,
): Promise<boolean> {
  const logistics = getLogisticsProvider();
  if (!order.partnerShipmentId || !logistics.cancelShipment) {
    logisticsLog.error(
      {
        event: LogEvent.THIRD_PARTY_REQUEST,
        provider: logistics.name,
        action: "cancelShipment",
        orderId: order.id,
        publicId: order.publicId,
        reason: !order.partnerShipmentId ? "shipment_id_missing" : "cancel_not_supported",
      },
      "partner shipment requires manual cancellation",
    );
    await enqueueOutbox(db, "PaymentOpsAlert", {
      reason: "partner_shipment_cancel_requires_manual_action",
      orderId: order.id,
      publicId: order.publicId,
      provider: logistics.name,
      cancellationReason: reason,
    });
    return false;
  }
  try {
    await logistics.cancelShipment(order.partnerShipmentId);
    return true;
  } catch (error) {
    logisticsLog.error(
      {
        err: error,
        provider: logistics.name,
        action: "cancelShipment",
        orderId: order.id,
        publicId: order.publicId,
      },
      "partner shipment cancellation failed after refund",
    );
    await enqueueOutbox(db, "PaymentOpsAlert", {
      reason: "partner_shipment_cancel_failed",
      orderId: order.id,
      publicId: order.publicId,
      provider: logistics.name,
      cancellationReason: reason,
    });
    return false;
  }
}

/** Tracking link for UI (stored URL preferred, else mock placeholder). */
export function partnerTrackingUrl(
  partnerShipmentId: string | null | undefined,
  storedUrl?: string | null,
): string | null {
  if (storedUrl?.trim()) return storedUrl.trim();
  if (!partnerShipmentId) return null;
  return `https://localmeals.local/track/${partnerShipmentId}`;
}

/** Cook desk / mock: rider found → on the way. */
export async function confirmPartnerRiderAssigned(
  db: Db,
  publicId: string,
  opts: { cookId?: string } = {},
) {
  const order = await db.query.orders.findFirst({
    where: (t, { eq: e }) => e(t.publicId, publicId),
  });
  if (!order) throw new Error("Order not found");
  if (opts.cookId && order.cookId !== opts.cookId) {
    throw DomainError.forbidden("That order is not for your kitchen");
  }
  if (order.status !== "ASSIGNING_RIDER") {
    throw DomainError.conflict("Order is not waiting for a rider");
  }
  if (!order.partnerShipmentId || order.logisticsMode !== "PARTNER") {
    throw DomainError.conflict("Order is not on partner delivery");
  }
  throw DomainError.conflict(
    "Only a carrier pickup confirmation can mark this order as dispatched",
  );
}

/** Apply partner webhook / poll result onto an order. */
export async function applyPartnerShipmentUpdate(
  db: Db,
  input: {
    partnerShipmentId: string;
    status: "CREATED" | "ASSIGNED" | "PICKED_UP" | "DELIVERED" | "FAILED";
    trackingUrl?: string | null;
    orderPublicId?: string;
  },
) {
  return db.transaction(async (tx) => {
    const byShipment = await tx.query.orders.findFirst({
      where: (t, { eq: e }) => e(t.partnerShipmentId, input.partnerShipmentId),
    });
    const candidate =
      byShipment ??
      (input.orderPublicId
        ? await tx.query.orders.findFirst({
            where: (t, { eq: e }) => e(t.publicId, input.orderPublicId!),
          })
        : undefined);
    if (!candidate) throw new Error("Order not found for partner shipment");
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, candidate.id))
      .for("update");
    if (!order || order.logisticsMode !== "PARTNER") {
      throw new Error("Order not found for partner shipment");
    }
    if (
      input.orderPublicId &&
      input.orderPublicId !== order.publicId
    ) {
      throw DomainError.conflict("Partner callback order reference does not match");
    }
    if (
      order.partnerShipmentId &&
      order.partnerShipmentId !== input.partnerShipmentId
    ) {
      throw DomainError.conflict("Partner callback shipment ID does not match");
    }

    const trackingUrl = input.trackingUrl?.trim() || null;
    const persistCarrierFields = async () => {
      if (!order.partnerShipmentId || (trackingUrl && trackingUrl !== order.partnerTrackingUrl)) {
        const [saved] = await tx
          .update(orders)
          .set({
            partnerShipmentId: order.partnerShipmentId ?? input.partnerShipmentId,
            ...(trackingUrl ? { partnerTrackingUrl: trackingUrl } : {}),
            updatedAt: new Date(),
          })
          .where(eq(orders.id, order.id))
          .returning();
        return saved;
      }
      return order;
    };

    let updated = await persistCarrierFields();
    const active = ["ASSIGNING_RIDER", "DISPATCHED", "DELAYED", "LOGISTICS_EXCEPTION"];
    let target: "DISPATCHED" | "DELIVERED" | "LOGISTICS_EXCEPTION" | null = null;
    if (
      input.status === "FAILED" &&
      active.includes(order.status) &&
      order.status !== "LOGISTICS_EXCEPTION"
    ) {
      target = "LOGISTICS_EXCEPTION";
    } else if (
      input.status === "PICKED_UP" &&
      (order.status === "ASSIGNING_RIDER" || order.status === "LOGISTICS_EXCEPTION")
    ) {
      target = "DISPATCHED";
    } else if (
      input.status === "DELIVERED" &&
      (order.status === "ASSIGNING_RIDER" ||
        order.status === "DISPATCHED" ||
        order.status === "DELAYED" ||
        order.status === "LOGISTICS_EXCEPTION")
    ) {
      target = "DELIVERED";
    }

    if (target) {
      const prior = order;
      if (target === "DELIVERED" && order.status === "ASSIGNING_RIDER") {
        await transitionOrder(tx, order.id, "DISPATCHED");
      }
      updated = await transitionOrder(tx, order.id, target);
      await notifyOrderStatus(tx, prior, target);
    }
    return updated;
  });
}

export async function reconcilePartnerShipments(
  db: Db,
  limit = 20,
): Promise<{ ok: true; scanned: number; reconciled: number; failed: number }> {
  const cutoff = new Date(Date.now() - 5 * 60_000);
  const activeStatuses = ["ASSIGNING_RIDER", "DISPATCHED", "DELAYED"] as const;
  const due = or(
    isNull(orders.partnerShipmentCheckedAt),
    lte(orders.partnerShipmentCheckedAt, cutoff),
  );
  const candidates = await db
    .select({
      id: orders.id,
      publicId: orders.publicId,
      partnerShipmentId: orders.partnerShipmentId,
    })
    .from(orders)
    .where(
      and(
        eq(orders.logisticsMode, "PARTNER"),
        isNotNull(orders.partnerShipmentId),
        inArray(orders.status, [...activeStatuses]),
        due,
      ),
    )
    .orderBy(asc(orders.partnerShipmentCheckedAt), asc(orders.id))
    .limit(Math.max(1, Math.min(100, Math.trunc(limit))));

  const provider = getLogisticsProvider();
  let reconciled = 0;
  let failed = 0;
  for (const candidate of candidates) {
    const [claimed] = await db
      .update(orders)
      .set({ partnerShipmentCheckedAt: new Date() })
      .where(
        and(
          eq(orders.id, candidate.id),
          eq(orders.logisticsMode, "PARTNER"),
          isNotNull(orders.partnerShipmentId),
          inArray(orders.status, [...activeStatuses]),
          due,
        ),
      )
      .returning({
        id: orders.id,
        publicId: orders.publicId,
        partnerShipmentId: orders.partnerShipmentId,
      });
    if (!claimed?.partnerShipmentId) continue;

    try {
      const shipment = await provider.getShipment(claimed.partnerShipmentId);
      if (shipment.partnerShipmentId !== claimed.partnerShipmentId) {
        throw new Error("Carrier status response shipment ID does not match");
      }
      await applyPartnerShipmentUpdate(db, {
        partnerShipmentId: claimed.partnerShipmentId,
        orderPublicId: claimed.publicId,
        status: shipment.status,
        trackingUrl: shipment.trackingUrl,
      });
      reconciled += 1;
    } catch (error) {
      failed += 1;
      logisticsLog.error(
        {
          err: error,
          provider: provider.name,
          orderId: claimed.id,
          publicId: claimed.publicId,
          partnerShipmentId: claimed.partnerShipmentId,
        },
        "partner shipment status reconciliation failed",
      );
    }
  }
  return { ok: true, scanned: candidates.length, reconciled, failed };
}
