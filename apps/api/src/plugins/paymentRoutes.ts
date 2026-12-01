import type { FastifyInstance } from "fastify";
import type { Db } from "@localmeals/db";
import { LogEvent } from "@localmeals/observability";
import type { AuthHelpers } from "../http/authContext.js";
import { sendCaughtError } from "../httpErrors.js";
import {
  ConfirmReturnBody,
  MockConfirmBody,
  RazorpayWebhookBody,
} from "./paymentRoutes.contract.js";
import {
  classifyPaymentWebhook,
  getPaymentProvider,
  isMockPayments,
} from "@localmeals/adapters";
import { handlePaymentWebhook } from "../services/paymentWebhooks.js";
import { markOrderPaid } from "../services/orders.js";
import { confirmPaymentFromGateway } from "../services/confirmPayment.js";

export async function paymentRoutes(
  app: FastifyInstance,
  opts: { db: Db; auth: AuthHelpers },
) {
  const { db } = opts;
  app.get("/webhooks/payments", async (_req, reply) => {
    if (process.env.NODE_ENV === "production") {
      return reply.code(404).send({ error: "Not found" });
    }
    return {
      ok: true,
      method: "POST",
      hint: "Razorpay webhooks must use POST with X-Razorpay-Signature",
    };
  });

  app.post(
    "/webhooks/payments",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const provider = getPaymentProvider();
      const headers = Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]),
      ) as Record<string, string | undefined>;
      const rawBody = (req as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
      if (!provider.verifyWebhookSignature(headers, rawBody)) {
        req.log.warn(
          { event: LogEvent.WEBHOOK_SIGNATURE_FAILED, provider: "razorpay" },
          "payment webhook signature rejected",
        );
        return reply.code(401).send({ error: "Could not verify the request" });
      }
      const shape = RazorpayWebhookBody.safeParse(req.body);
      if (!shape.success) {
        req.log.warn(
          {
            event: LogEvent.WEBHOOK_HANDLER_FAILED,
            provider: "razorpay",
            reason: "body_shape",
            issues: shape.error.issues.slice(0, 5),
          },
          "payment webhook body shape unexpected — continuing after signature OK",
        );
      }
      try {
        const event = provider.parseWebhook?.(req.body) ?? classifyPaymentWebhook(req.body);
        const result = await handlePaymentWebhook(db, event);
        if (
          result &&
          typeof result === "object" &&
          "ignored" in result &&
          (result as { ignored?: boolean; reason?: string }).ignored &&
          (result as { reason?: string }).reason === "order_not_found"
        ) {
          req.log.warn(
            {
              event: LogEvent.WEBHOOK_HANDLER_FAILED,
              provider: "razorpay",
              reason: "order_not_found",
              gatewayTxnId: (result as { gatewayTxnId?: string }).gatewayTxnId,
            },
            "payment webhook: no matching order — acked so Razorpay stops retrying",
          );
        }
        return result;
      } catch (e) {
        req.log.error(
          { err: e, event: LogEvent.WEBHOOK_HANDLER_FAILED, provider: "razorpay" },
          "payment webhook handler failed",
        );
        return sendCaughtError(reply, e);
      }
    },
  );

  /** Mock helper: simulate UPI success from web pay page (disabled when MOCK_PAYMENTS=false) */
  app.post("/payments/mock-confirm", async (req, reply) => {
    if (!isMockPayments()) {
      return reply.code(403).send({ error: "Mock pay is off — use the real UPI link" });
    }
    if (process.env.NODE_ENV === "production") {
      return reply.code(403).send({ error: "Mock pay is not available" });
    }
    const body = MockConfirmBody.parse(req.body);
    if (!body.gatewayTxnId.startsWith("mock_")) {
      return reply.code(400).send({ error: "Mock confirm only accepts mock_ payment ids" });
    }
    const order = await markOrderPaid(db, {
      gatewayTxnId: body.gatewayTxnId,
      rawPayload: { mock: true },
    });
    return {
      ok: true,
      order,
      checkoutId: order.checkoutId ?? null,
      orders: order.orders ?? [order],
    };
  });

  /**
   * Return-URL confirm: after Razorpay redirects back, verify the payment link
   * with the gateway (never trust client linkStatus / paymentId alone).
   */
  app.post(
    "/payments/confirm-return",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const body = ConfirmReturnBody.parse(req.body);
      try {
        const result = await confirmPaymentFromGateway(db, {
          publicId: body.publicId,
          paymentLinkId: body.paymentLinkId,
          source: "confirm-return",
        });
        if (!result.ok) {
          if ("error" in result && result.error) {
            const code =
              result.error === "not_found"
                ? 404
                : result.error === "unavailable"
                  ? 503
                  : result.error === "amount_missing" || result.error === "amount_mismatch"
                    ? 409
                    : 400;
            if (result.error === "amount_mismatch") {
              req.log.error({ publicId: body.publicId }, "confirm-return amount mismatch");
            }
            return reply.code(code).send({ error: result.message });
          }
          return result;
        }
        return result;
      } catch (e) {
        return sendCaughtError(reply, e);
      }
    },
  );
}
