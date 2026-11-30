import type { Db } from "@localmeals/db";
import { lineGatewayPaise } from "@localmeals/domain";
import { getPaymentProvider, isMockPayments } from "@localmeals/adapters";
import { getOrderByPublicId, markOrderPaid } from "./orders.js";

const ALREADY_PAID = new Set([
  "PAID",
  "COOKING",
  "PACKED",
  "DISPATCHED",
  "DELAYED",
  "DELIVERED",
]);

export type ConfirmPaymentOk = {
  ok: true;
  status: string;
  checkoutId: string | null;
  publicId: string;
  orders?: unknown[];
};

export type ConfirmPaymentPending = {
  ok: false;
  pending: true;
  status: string;
  linkStatus: string | null;
  checkoutId: string | null;
  publicId: string;
};

export type ConfirmPaymentErr = {
  ok: false;
  pending?: false;
  error:
    | "not_found"
    | "no_link"
    | "link_mismatch"
    | "unavailable"
    | "amount_missing"
    | "amount_mismatch";
  message: string;
};

export type ConfirmPaymentResult = ConfirmPaymentOk | ConfirmPaymentPending | ConfirmPaymentErr;

/**
 * Re-verify Payment Link / UPI QR with the gateway and mark paid when captured.
 * Used by customer confirm-return, worker reconcile, and Admin “Pull from Razorpay”.
 */
export async function confirmPaymentFromGateway(
  db: Db,
  input: {
    publicId: string;
    /** Client-supplied link id — must match stored gatewayTxnId when present. */
    paymentLinkId?: string;
    source?: string;
  },
): Promise<ConfirmPaymentResult> {
  const isCheckout = input.publicId.startsWith("CHK-");
  let rows = isCheckout
    ? await db.query.orders.findMany({
        where: (t, { eq: e }) => e(t.checkoutId, input.publicId),
      })
    : [];
  if (!isCheckout) {
    const one = await getOrderByPublicId(db, input.publicId);
    if (one?.checkoutId) {
      rows = await db.query.orders.findMany({
        where: (t, { eq: e }) => e(t.checkoutId, one.checkoutId!),
      });
    } else if (one) {
      rows = [one];
    }
  }
  const seed = rows[0];
  if (!seed) {
    return { ok: false, error: "not_found", message: "Order not found" };
  }

  if (ALREADY_PAID.has(seed.status)) {
    return {
      ok: true,
      status: seed.status,
      checkoutId: seed.checkoutId ?? null,
      publicId: seed.publicId,
    };
  }

  const storedLink = seed.gatewayTxnId;
  if (!storedLink) {
    return { ok: false, error: "no_link", message: "No payment link on order" };
  }
  const plink = input.paymentLinkId ?? storedLink;
  if (plink !== storedLink) {
    return { ok: false, error: "link_mismatch", message: "Payment link does not match order" };
  }

  const provider = getPaymentProvider();
  if (!provider.getPaymentLinkStatus) {
    return { ok: false, error: "unavailable", message: "Payment verification unavailable" };
  }

  let live: { status: string; paymentId: string | null; amountPaise?: number };
  try {
    live = await provider.getPaymentLinkStatus(plink);
  } catch {
    return {
      ok: false,
      pending: true,
      status: seed.status,
      linkStatus: null,
      checkoutId: seed.checkoutId ?? null,
      publicId: seed.publicId,
    };
  }

  const linkStatus = live.status.toLowerCase();
  const paymentId = live.paymentId ?? undefined;
  const paidLike = linkStatus === "paid" || linkStatus === "partially_paid";
  if (!paidLike) {
    return {
      ok: false,
      pending: true,
      status: seed.status,
      linkStatus,
      checkoutId: seed.checkoutId ?? null,
      publicId: seed.publicId,
    };
  }

  const expectedPaise = rows.reduce((s, o) => s + lineGatewayPaise(o), 0);
  if (!isMockPayments()) {
    if (typeof live.amountPaise !== "number" || live.amountPaise <= 0) {
      return { ok: false, error: "amount_missing", message: "Payment amount missing from gateway" };
    }
    if (live.amountPaise !== expectedPaise) {
      return { ok: false, error: "amount_mismatch", message: "Payment amount does not match order" };
    }
  } else if (
    typeof live.amountPaise === "number" &&
    live.amountPaise > 0 &&
    live.amountPaise !== expectedPaise
  ) {
    return { ok: false, error: "amount_mismatch", message: "Payment amount does not match order" };
  }

  const source = input.source ?? "confirm-return";
  const order = await markOrderPaid(db, {
    gatewayTxnId: seed.gatewayTxnId ?? plink,
    orderPublicId: input.publicId,
    paymentId,
    paidAmountPaise: live.amountPaise,
    rawPayload: {
      source,
      paymentLinkId: plink,
      linkStatus,
      paymentId,
      amountPaise: live.amountPaise ?? null,
      expectedPaise,
    },
  });

  return {
    ok: true,
    status: order.status,
    checkoutId: order.checkoutId ?? null,
    publicId: order.publicId,
    orders: order.orders ?? [order],
  };
}
