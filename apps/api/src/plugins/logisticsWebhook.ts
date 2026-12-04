import type { FastifyInstance } from "fastify";
import type { Db } from "@localmeals/db";
import {
  normalizeLogisticsWebhookPayload,
  verifyLogisticsWebhookAuth,
} from "@localmeals/adapters";
import { sendCaughtError } from "../httpErrors.js";
import { receiveWebhook } from "../services/webhookInbox.js";
import { LogisticsWebhookBody } from "./logisticsWebhook.contract.js";

/**
 * Partner logistics webhook (Shadowfax / Porter / HTTP gateway).
 * Auth: `X-Logistics-Secret` and/or HMAC `X-Logistics-Signature` (sha256 hex of raw body).
 * Body: LocalMeals shape or common vendor aliases — see docs/LOGISTICS.md.
 * Prefer echoed `traceId` from createShipment metadata for Cloud Logging joins.
 */
export async function logisticsWebhook(app: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  app.post("/webhooks/logistics", async (req, reply) => {
    const rawBody =
      (req as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    const auth = verifyLogisticsWebhookAuth({
      headers: req.headers as Record<string, unknown>,
      rawBody,
    });
    if (!auth.ok) {
      return reply.code(auth.status).send({ error: auth.error });
    }

    try {
      normalizeLogisticsWebhookPayload(req.body);
      LogisticsWebhookBody.parse(req.body);
      const receipt = await receiveWebhook(db, "logistics", rawBody);
      req.log.info(
        { provider: "logistics", webhookId: receipt.id, status: receipt.status },
        "logistics callback durably accepted",
      );
      return reply.code(200).send({
        ok: true,
        queued: receipt.status !== "PROCESSED",
      });
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });
}
