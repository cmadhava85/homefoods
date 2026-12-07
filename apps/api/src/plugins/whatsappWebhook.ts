import type { FastifyInstance } from "fastify";
import type { Db } from "@localmeals/db";
import { LogEvent } from "@localmeals/observability";
import {
  getWhatsAppProvider,
  isMockWhatsApp,
} from "@localmeals/adapters";
import { processStoredWebhook, receiveWebhook } from "../services/webhookInbox.js";
import { WhatsAppVerifyQuery, WhatsAppWebhookBody } from "./whatsappWebhook.contract.js";

export async function whatsappWebhook(app: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  app.get("/webhooks/whatsapp", async (req, reply) => {
    const q = WhatsAppVerifyQuery.parse(req.query ?? {}) as Record<string, string>;
    const wa = getWhatsAppProvider();
    if (wa.verifyWebhook(q) && q["hub.mode"] === "subscribe") {
      reply.type("text/plain").send(q["hub.challenge"] ?? "ok");
      return;
    }
    return reply.code(403).send("forbidden");
  });

  app.post("/webhooks/whatsapp", async (req, reply) => {
    const waGate = getWhatsAppProvider();
    if (!isMockWhatsApp(waGate) && waGate.verifyIncomingSignature) {
      const headers = Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]),
      ) as Record<string, string | undefined>;
      const rawBody = (req as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
      if (!waGate.verifyIncomingSignature(headers, rawBody)) {
        req.log.warn(
          { event: LogEvent.WEBHOOK_SIGNATURE_FAILED, provider: "whatsapp" },
          "whatsapp webhook signature rejected",
        );
        return reply.code(401).send({ error: "Could not verify the request" });
      }
    }

    const shape = WhatsAppWebhookBody.safeParse(req.body);
    if (!shape.success) {
      req.log.warn(
        {
          event: LogEvent.WEBHOOK_HANDLER_FAILED,
          provider: "whatsapp",
          reason: "body_shape",
          issues: shape.error.issues.slice(0, 5).map(({ path, code, message }) => ({ path, code, message })),
        },
        "whatsapp webhook body shape unexpected — continuing after signature OK",
      );
    }

    try {
      const rawBody = (req as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
      const simulator = isMockWhatsApp(waGate) && shape.success && Boolean(shape.data.from);
      const receipt = await receiveWebhook(db, "whatsapp", rawBody, !simulator);
      return (await processStoredWebhook(db, receipt.id)).result;
    } catch (err) {
      req.log.error(
        {
          event: LogEvent.WEBHOOK_HANDLER_FAILED,
          provider: "whatsapp",
          err: err instanceof Error ? err.message : String(err),
        },
        "whatsapp webhook failed; provider redelivery or stored inbox retry required",
      );
      throw err;
    }
  });
}
