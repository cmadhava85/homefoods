import { createHash, randomUUID } from "node:crypto";
import {
  classifyPaymentWebhook,
  extractWhatsAppWebhook,
  getWhatsAppProvider,
  isMockWhatsApp,
  normalizeLogisticsWebhookPayload,
  type WhatsAppProvider,
} from "@localmeals/adapters";
import { whatsappDeliveryEvents, type Db } from "@localmeals/db";
import { createServiceLogger, LogEvent } from "@localmeals/observability";
import { handleWhatsAppInbound } from "../wa/dispatch.js";
import { handlePaymentWebhook } from "./paymentWebhooks.js";
import { enqueueOutbox } from "./outboxEnqueue.js";
import { processWaInboundOnce } from "./waInboundDedupe.js";
import { applyPartnerShipmentUpdate } from "./partnerLogistics.js";

const log = createServiceLogger("localmeals-api");

export async function dispatchStoredWebhook(
  db: Db,
  provider: "razorpay" | "whatsapp" | "logistics",
  rawBody: string,
): Promise<object> {
  const body: unknown = JSON.parse(rawBody);
  if (provider === "razorpay") return handlePaymentWebhook(db, classifyPaymentWebhook(body));
  if (provider === "logistics") {
    const event = normalizeLogisticsWebhookPayload(body);
    const order = await applyPartnerShipmentUpdate(db, event);
    return {
      ok: true,
      publicId: order.publicId,
      status: order.status,
      partnerShipmentId: order.partnerShipmentId,
    };
  }
  const { messages, statuses } = extractWhatsAppWebhook(body);
  for (const status of statuses) {
    await db.transaction(async (tx) => {
      const eventKey = createHash("sha256").update(JSON.stringify(status)).digest("hex");
      const [inserted] = await tx.insert(whatsappDeliveryEvents).values({ eventKey, ...status })
        .onConflictDoNothing().returning({ eventKey: whatsappDeliveryEvents.eventKey });
      if (inserted && status.status === "failed") {
        log.error({ event: LogEvent.WA_SEND_FAILED, messageId: status.messageId, errors: status.errors }, "WhatsApp delivery failed after send acceptance");
        await enqueueOutbox(tx, "PaymentOpsAlert", {
          reason: "whatsapp_delivery_failed", messageId: status.messageId, errors: status.errors ?? [],
        });
      }
    });
  }
  const outcomes: object[] = [];
  const wa = getWhatsAppProvider();
  const deferredWhatsApp: WhatsAppProvider = isMockWhatsApp(wa) ? wa : {
    async send(message) {
      const messageId = `queued_${randomUUID()}`;
      await enqueueOutbox(db, "WhatsAppReply", { ...message, queueId: messageId });
      return { messageId };
    },
    verifyWebhook: (query) => wa.verifyWebhook(query),
  };
  for (const message of messages) {
    if (!message.from || (!message.text && !message.image && !message.location && !message.unsupportedType)) {
      continue;
    }
    const from = message.from;
    const outcome = await processWaInboundOnce(db, { wamid: message.messageId, from }, () =>
      handleWhatsAppInbound({
        db, from, text: message.text ?? "", image: message.image, localeHint: message.locale,
        location: message.location, unsupportedType: message.unsupportedType,
        whatsapp: deferredWhatsApp,
      }),
    );
    outcomes.push(outcome.duplicate ? { ok: true, duplicate: true } : outcome.result);
  }
  if (outcomes.length === 1 && !statuses.length) return outcomes[0];
  return {
    ok: true, count: outcomes.length, statusCount: statuses.length,
    ...(!outcomes.length && !statuses.length ? { ignored: true } : {}),
  };
}
