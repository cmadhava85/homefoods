import type { Db } from "@localmeals/db";
import { enqueueOutbox } from "./outboxEnqueue.js";
import { getFeatureFlags } from "./featureFlags.js";
import { isFeatureEnabled } from "@localmeals/domain";

export async function notifyOrderStatus(
  db: Db,
  order: {
    id: number;
    publicId: string;
    customerMobile: string;
    itemName: string;
    qty: number;
    status: string;
    cookId: string;
    fulfillmentMode?: string | null;
  },
  toStatus: string,
) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq }) => eq(t.id, order.cookId),
  });
  const flags = await getFeatureFlags(db);
  const leanPlatformOn = isFeatureEnabled(flags, "lean_wa_status_enabled");
  let leanWaOptIn = false;
  if (leanPlatformOn) {
    const row = await db.query.users.findFirst({
      where: (t, { eq }) => eq(t.mobileNumber, order.customerMobile),
    });
    const consents = (row?.consents ?? {}) as Record<string, boolean>;
    leanWaOptIn = consents.leanWaStatus === true;
  }
  await enqueueOutbox(db, "OrderStatusChanged", {
    orderId: order.id,
    publicId: order.publicId,
    customerMobile: order.customerMobile,
    cookMobile: cook?.mobileNumber ?? null,
    kitchenName: cook?.kitchenName ?? null,
    itemName: order.itemName,
    qty: order.qty,
    fromStatus: order.status,
    toStatus,
    fulfillmentMode: order.fulfillmentMode ?? "DELIVERY",
    leanWaOptIn,
  });
}
