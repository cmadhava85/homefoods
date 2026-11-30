import { and, eq, isNotNull, lt, or } from "drizzle-orm";
import type { Db } from "@localmeals/db";
import { orders } from "@localmeals/db";
import { LogEvent, maskMobile } from "@localmeals/observability";
import { recordConfirmingStuckOnce } from "./opsLedger.js";

type Logger = {
  info: (obj: object, msg?: string) => void;
  warn: (obj: object, msg?: string) => void;
  error: (obj: object, msg?: string) => void;
};

export type ReconcileConfirmingOpts = {
  apiBase: string;
  stuckMs: number;
  logger: Logger;
  /** Override fetch (tests). */
  fetchImpl?: typeof fetch;
  /** Max orders per scan. */
  limit?: number;
};

type StuckRow = {
  id: number;
  publicId: string;
  status: string;
  updatedAt: Date | null;
  customerMobile: string;
  cookId: string;
  gatewayTxnId: string | null;
};

async function tryConfirmReturn(
  fetchFn: typeof fetch,
  apiBase: string,
  publicId: string,
): Promise<{ paid: boolean; status?: string; httpStatus?: number; err?: unknown }> {
  try {
    const res = await fetchFn(`${apiBase}/payments/confirm-return`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publicId }),
    });
    if (!res.ok) return { paid: false, httpStatus: res.status };
    const body = (await res.json()) as {
      ok?: boolean;
      pending?: boolean;
      status?: string;
    };
    if (
      body.ok &&
      !body.pending &&
      body.status &&
      body.status !== "CONFIRMING_PAYMENT" &&
      body.status !== "AWAITING_PAYMENT"
    ) {
      return { paid: true, status: body.status };
    }
    return { paid: false, status: body.status };
  } catch (err) {
    return { paid: false, err };
  }
}

/**
 * Poll gateway via confirm-return for:
 * - CONFIRMING_PAYMENT older than stuckMs → reconcile, else ops alert
 * - AWAITING_PAYMENT with a gatewayTxnId older than stuckMs → silent reconcile only
 *   (customer may still be on Razorpay; do not spam stuck alerts)
 */
export async function reconcileStuckConfirmingPayments(
  db: Db,
  opts: ReconcileConfirmingOpts,
): Promise<{ scanned: number; reconciled: number; stillStuck: number }> {
  const { apiBase, stuckMs, logger } = opts;
  const fetchFn = opts.fetchImpl ?? fetch;
  const limit = opts.limit ?? 50;
  const cutoff = new Date(Date.now() - stuckMs);

  const stuck = (await db
    .select({
      id: orders.id,
      publicId: orders.publicId,
      status: orders.status,
      updatedAt: orders.updatedAt,
      customerMobile: orders.customerMobile,
      cookId: orders.cookId,
      gatewayTxnId: orders.gatewayTxnId,
    })
    .from(orders)
    .where(
      and(
        lt(orders.updatedAt, cutoff),
        or(
          eq(orders.status, "CONFIRMING_PAYMENT"),
          and(eq(orders.status, "AWAITING_PAYMENT"), isNotNull(orders.gatewayTxnId)),
        ),
      ),
    )
    .limit(limit)) as StuckRow[];

  // One confirm per checkout — week carts share gatewayTxnId / checkoutId.
  const seenCheckout = new Set<string>();
  const toProcess: StuckRow[] = [];
  for (const o of stuck) {
    const key = o.gatewayTxnId ?? o.publicId;
    if (seenCheckout.has(key)) continue;
    seenCheckout.add(key);
    toProcess.push(o);
  }

  let reconciled = 0;
  let stillStuck = 0;

  for (const o of toProcess) {
    const result = await tryConfirmReturn(fetchFn, apiBase, o.publicId);
    if (result.paid) {
      reconciled += 1;
      logger.info(
        {
          event: LogEvent.ORDER_PAID,
          source: "worker-reconcile",
          orderId: o.id,
          publicId: o.publicId,
          priorStatus: o.status,
          status: result.status,
          gatewayTxnId: o.gatewayTxnId,
        },
        "reconciled unpaid order via gateway status",
      );
      continue;
    }

    if (result.err || result.httpStatus) {
      logger.warn(
        {
          err: result.err,
          event: LogEvent.PAYMENT_CONFIRMING_STUCK,
          orderId: o.id,
          publicId: o.publicId,
          httpStatus: result.httpStatus,
          priorStatus: o.status,
        },
        "confirm-return reconcile failed",
      );
    }

    // Only raise ops stuck alerts for CONFIRMING (authorized but not captured path).
    if (o.status !== "CONFIRMING_PAYMENT") continue;

    stillStuck += 1;
    logger.warn(
      {
        event: LogEvent.PAYMENT_CONFIRMING_STUCK,
        orderId: o.id,
        publicId: o.publicId,
        customerMobile: maskMobile(o.customerMobile),
        cookId: o.cookId,
        updatedAt: o.updatedAt?.toISOString?.() ?? o.updatedAt,
        stuckMs,
        gatewayTxnId: o.gatewayTxnId,
      },
      "order stuck in CONFIRMING_PAYMENT",
    );
    await recordConfirmingStuckOnce(db, {
      orderId: o.id,
      publicId: o.publicId,
      customerMobile: o.customerMobile,
      cookId: o.cookId,
      stuckMs,
    }).catch(() => undefined);
  }

  return { scanned: toProcess.length, reconciled, stillStuck };
}
