import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Razorpay rejects payment links whose `expire_by` is < 15 min in the future. */
export const RAZORPAY_MIN_LINK_TTL_SEC = 15 * 60;
/** Payment link lifetime. Stays above Razorpay's minimum even with clock skew / latency. */
export const PAYMENT_LINK_TTL_SEC = 20 * 60;
/** Unpaid soft hold outlives the link so a hold never expires while its link is still payable. */
export const UNPAID_HOLD_TTL_SEC = PAYMENT_LINK_TTL_SEC + 5 * 60;

/** Unix `expire_by` for a new link, clamped to Razorpay's minimum (+1 min safety). */
export function paymentLinkExpireBy(nowMs = Date.now(), requestedUnix?: number): number {
  const nowSec = Math.floor(nowMs / 1000);
  const minUnix = nowSec + RAZORPAY_MIN_LINK_TTL_SEC + 60;
  return Math.max(requestedUnix ?? nowSec + PAYMENT_LINK_TTL_SEC, minUnix);
}

/** Razorpay Payment Link `description` max length. */
export const PAYMENT_LINK_DESCRIPTION_MAX = 2048;
/** Razorpay UPI QR `description` practical max (we keep this tight for the QR UI). */
export const UPI_QR_DESCRIPTION_MAX = 100;

export type PaymentDescriptionLine = { qty: number; itemName: string };

/**
 * Customer-visible text on Razorpay Payment Link / QR.
 * Always ends with the public id so webhook fallbacks that parse description still match.
 * Example: `2× Idli, 1× Sambar · CSK Homemade · LM-1001`
 */
export function buildPaymentDescription(opts: {
  orderPublicId: string;
  lines?: PaymentDescriptionLine[];
  kitchenName?: string | null;
  /** Free-form summary when there are no plate lines (e.g. catering). */
  summary?: string | null;
  maxLen?: number;
}): string {
  const maxLen = opts.maxLen ?? PAYMENT_LINK_DESCRIPTION_MAX;
  const id = opts.orderPublicId.trim();
  const kitchen = opts.kitchenName?.trim() || "";
  const summary = opts.summary?.trim() || "";

  const parts: string[] = [];
  const lines = (opts.lines ?? [])
    .map((l) => ({
      qty: Math.max(1, Math.floor(Number(l.qty) || 1)),
      itemName: String(l.itemName ?? "").trim(),
    }))
    .filter((l) => l.itemName.length > 0);

  if (lines.length) {
    // Prefer as many items as fit; drop the rest with "+N more".
    const fmt = (l: PaymentDescriptionLine) => `${l.qty}× ${l.itemName}`;
    let items = lines.map(fmt).join(", ");
    const suffixBits = [kitchen, id].filter(Boolean);
    const suffix = suffixBits.length ? ` · ${suffixBits.join(" · ")}` : "";
    let candidate = `${items}${suffix}`;
    if (candidate.length > maxLen) {
      for (let keep = lines.length - 1; keep >= 1; keep--) {
        const omitted = lines.length - keep;
        items = `${lines.slice(0, keep).map(fmt).join(", ")}, +${omitted} more`;
        candidate = `${items}${suffix}`;
        if (candidate.length <= maxLen) break;
      }
      if (candidate.length > maxLen) {
        // Last resort: truncate item blob, keep id.
        const room = Math.max(0, maxLen - `… · ${id}`.length);
        const head = (kitchen ? `${items} · ${kitchen}` : items).slice(0, room).trim();
        candidate = head ? `${head}… · ${id}` : id;
      }
    }
    parts.push(candidate);
  } else if (summary) {
    const candidate = kitchen ? `${summary} · ${kitchen} · ${id}` : `${summary} · ${id}`;
    parts.push(
      candidate.length <= maxLen
        ? candidate
        : `${candidate.slice(0, Math.max(0, maxLen - `… · ${id}`.length)).trim()}… · ${id}`,
    );
  } else {
    const fallback = kitchen ? `LocalMeals · ${kitchen} · ${id}` : `LocalMeals ${id}`;
    parts.push(fallback.length <= maxLen ? fallback : `LocalMeals ${id}`.slice(0, maxLen));
  }

  return parts[0]!.slice(0, maxLen);
}

/** Truncate a description without dropping the trailing public id (webhook / support lookup). */
export function clampPaymentDescription(
  description: string,
  maxLen: number,
  orderPublicId: string,
): string {
  const id = orderPublicId.trim();
  const d = description.trim();
  if (d.length <= maxLen) return d;
  const tail = `… · ${id}`;
  if (tail.length >= maxLen) return id.slice(0, maxLen);
  return `${d.slice(0, maxLen - tail.length).trimEnd()}${tail}`;
}

export type CreatePaymentInput = {
  orderPublicId: string;
  amountPaise: number;
  customerMobile: string;
  idempotencyKey: string;
  /** Durable journey id — echoed in Razorpay notes for webhook correlation. */
  traceId?: string;
  notes?: Record<string, string>;
  /**
   * Shown on Razorpay hosted Payment Link / QR. Prefer {@link buildPaymentDescription}.
   * Defaults to `LocalMeals ${orderPublicId}`.
   */
  description?: string;
  /** Unix seconds; defaults to now + PAYMENT_LINK_TTL_SEC, never below Razorpay's 15-min minimum. */
  expireAtUnix?: number;
  /**
   * Razorpay `reference_id` (must be unique per link). Defaults to orderPublicId; catering passes a
   * per-phase id (CAT-…-A1 / -B1) because one booking has several links.
   */
  referenceId?: string;
  /** Return URL after payment. Defaults to `${WEB_ORIGIN}/pay/${orderPublicId}`. */
  callbackUrl?: string;
};

export type CreatePaymentResult = {
  gatewayTxnId: string;
  paymentUrl: string;
  provider: "mock" | "razorpay";
  /** UPI QR only: image to show the customer (scan with any UPI app). */
  qrImageUrl?: string;
};

/** Normalized gateway webhook kinds LocalMeals acts on. */
export type GatewayWebhookKind =
  | "PAYMENT_CAPTURED"
  | "PAYMENT_FAILED"
  | "PAYMENT_AUTHORIZED"
  | "REFUND_PROCESSED"
  | "REFUND_FAILED"
  | "TRANSFER_PROCESSED"
  | "TRANSFER_FAILED"
  | "PAYOUT_PROCESSED"
  | "PAYOUT_FAILED"
  | "PAYOUT_REVERSED"
  | "SETTLEMENT_PROCESSED"
  | "ROUTE_ACCOUNT"
  | "DISPUTE"
  | "IGNORED";

export type GatewayWebhookEvent = {
  kind: GatewayWebhookKind;
  event: string;
  /** Payment link id (plink_…) — matches orders.gateway_txn_id for our createPayment. */
  gatewayTxnId?: string;
  paymentId?: string;
  refundId?: string;
  /** Refund receipt we sent (lm_<orderId>_<mode>) — pins a refund webhook to one line. */
  refundReceipt?: string;
  /** Razorpay dispute id (disp_…) for payment.dispute.* events. */
  disputeId?: string;
  transferId?: string;
  payoutId?: string;
  settlementGatewayId?: string;
  accountId?: string;
  amountPaise?: number;
  currency?: string;
  utr?: string;
  status?: string;
  orderPublicId?: string;
  notes?: Record<string, string>;
  raw: unknown;
};

/** @deprecated Prefer GatewayWebhookEvent — kept for mock simple captures. */
export type PaymentCapture = {
  gatewayTxnId: string;
  status: "captured" | "paid" | "ignored" | string;
  raw: unknown;
};

export type RefundPaymentInput = {
  /** Razorpay payment id `pay_…` (preferred) or payment link `plink_…` to resolve. */
  paymentId: string;
  amountPaise: number;
  notes?: Record<string, string>;
  receipt?: string;
};

export type RefundPaymentResult = {
  refundId: string;
  paymentId: string;
  amountPaise: number;
  status: string;
  provider: "mock" | "razorpay";
};

export type TransferToAccountInput = {
  /** Linked account id (`acc_…`) stored as cook.payoutBeneficiaryRef */
  accountId: string;
  amountPaise: number;
  notes?: Record<string, string>;
};

export type TransferToAccountResult = {
  transferId: string;
  amountPaise: number;
  status: string;
  provider: "mock" | "razorpay";
};

export type PaymentProvider = {
  createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult>;
  /** Single-use, fixed-amount Razorpay UPI QR (0.99% vs 2% for links). gatewayTxnId = qr_… */
  createUpiQr(input: CreatePaymentInput): Promise<CreatePaymentResult & { qrImageUrl: string }>;
  verifyWebhookSignature(headers: Record<string, string | undefined>, rawBody: string): boolean;
  parseWebhook?(body: unknown): GatewayWebhookEvent | null;
  /** Create a refund against a captured Razorpay payment. */
  refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult>;
  /** Resolve `pay_…` from a payment link id when webhook didn't stamp it. */
  resolvePaymentId(paymentLinkOrPayId: string): Promise<string | null>;
  /** Fetch payment link status (paid / created / expired) for return-URL confirm. */
  getPaymentLinkStatus?(
    paymentLinkId: string,
  ): Promise<{ status: string; paymentId: string | null; amountPaise?: number }>;
  /** Cancel an open payment link (plink_…) so it cannot be paid after hold expiry. */
  cancelPaymentLink?(paymentLinkId: string): Promise<void>;
  /** Route direct transfer to a cook linked account (EOD). */
  transferToLinkedAccount(input: TransferToAccountInput): Promise<TransferToAccountResult>;
};

function razorpayBasicAuth(): string {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    throw new Error("RAZORPAY_KEY_ID/SECRET missing — use MOCK_PAYMENTS=true locally");
  }
  return Buffer.from(`${keyId}:${keySecret}`).toString("base64");
}

/**
 * Razorpay caps Idempotency-Key at 64 chars. Truncating would make keys that differ only in their
 * tail (e.g. a re-order's `|addl|<id>` suffix) collide and replay the old link, so hash long keys.
 */
export function gatewayIdempotencyHeader(key: string): string {
  return key.length <= 64 ? key : createHash("sha256").update(key).digest("hex");
}

export function gatewayRefundIdempotencyHeader(key: string): string {
  if (/^[A-Za-z0-9_-]{10,40}$/.test(key)) return key;
  return `rfnd_${createHash("sha256").update(key).digest("hex").slice(0, 35)}`;
}

async function razorpayFetch<T>(
  path: string,
  init: RequestInit & { idempotencyKey?: string; refundIdempotencyKey?: string } = {},
): Promise<T> {
  const { idempotencyKey, refundIdempotencyKey, headers: extra, ...rest } = init;
  const headers: Record<string, string> = {
    Authorization: `Basic ${razorpayBasicAuth()}`,
    "Content-Type": "application/json",
    ...(extra as Record<string, string> | undefined),
  };
  if (idempotencyKey) headers["Idempotency-Key"] = gatewayIdempotencyHeader(idempotencyKey);
  if (refundIdempotencyKey) {
    headers["X-Refund-Idempotency"] = gatewayRefundIdempotencyHeader(refundIdempotencyKey);
  }
  const { fetchWithTimeout, UpstreamHttpError } = await import("./fetchWithTimeout.js");
  const timeoutMs = Number(process.env.RAZORPAY_TIMEOUT_MS ?? 10_000);
  try {
    const { json } = await fetchWithTimeout(
      `https://api.razorpay.com/v1${path}`,
      { ...rest, headers },
      {
        timeoutMs,
        retries: idempotencyKey ? 2 : 0,
        retryOnTransient: Boolean(idempotencyKey),
        provider: "razorpay",
        path,
      },
    );
    const body = (json ?? {}) as T & { error?: { description?: string } };
    return body;
  } catch (err) {
    if (err instanceof UpstreamHttpError) {
      throw Object.assign(new Error(err.message), { statusCode: err.statusCode, name: "UpstreamError" });
    }
    throw err;
  }
}

function safeEqualHex(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a, "utf8");
    const bb = Buffer.from(b, "utf8");
    if (ba.length !== bb.length) return false;
    return timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function entityOf(payload: Record<string, unknown>, key: string): Record<string, unknown> {
  const wrap = asRecord(payload[key]);
  return asRecord(wrap.entity ?? wrap);
}

function notesOf(entity: Record<string, unknown>): Record<string, string> {
  const n = asRecord(entity.notes);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(n)) {
    if (v != null) out[k] = String(v);
  }
  return out;
}

/** plink_ / qr_ that match orders.gateway_txn_id — never Razorpay order_…. */
function linkIdCandidate(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim();
  if (s.startsWith("plink_") || s.startsWith("qr_")) return s;
  return undefined;
}

/**
 * Resolve Payment Link / QR id from a Razorpay payment entity (+ optional sibling entities).
 * payment.captured often only has notes.orderPublicId; also try top-level fields Razorpay
 * sometimes attaches, and description "LocalMeals LM-…".
 */
function gatewayLinkIdFromPayment(
  pay: Record<string, unknown>,
  notes: Record<string, string>,
  extras: { link?: Record<string, unknown>; qr?: Record<string, unknown> } = {},
): string | undefined {
  return (
    linkIdCandidate(extras.link?.id) ??
    linkIdCandidate(extras.qr?.id) ??
    linkIdCandidate(notes.payment_link_id) ??
    linkIdCandidate(notes.gatewayTxnId) ??
    linkIdCandidate(notes.plink_id) ??
    linkIdCandidate(notes.qr_id) ??
    linkIdCandidate(notes.qr_code_id) ??
    linkIdCandidate(pay.payment_link_id) ??
    linkIdCandidate(pay.qr_code_id)
  );
}

function orderPublicIdFromPayment(
  pay: Record<string, unknown>,
  notes: Record<string, string>,
  extras: { link?: Record<string, unknown>; qr?: Record<string, unknown> } = {},
): string | undefined {
  if (notes.orderPublicId) return notes.orderPublicId;
  const linkRef =
    extras.link?.reference_id != null ? String(extras.link.reference_id) : undefined;
  if (linkRef && /^(LM|CHK)-/i.test(linkRef)) return linkRef;
  const desc = typeof pay.description === "string" ? pay.description : "";
  const m = desc.match(/\b((?:LM|CHK)-[A-Za-z0-9]+)\b/);
  return m?.[1];
}

/**
 * Classify Razorpay (or mock) webhook body into a LocalMeals action.
 * Always returns an event — unknown events → IGNORED (HTTP 200 ack).
 */
export function classifyPaymentWebhook(body: unknown): GatewayWebhookEvent {
  const b = asRecord(body);

  // Local / simplified test shape
  if (typeof b.gatewayTxnId === "string" && b.gatewayTxnId) {
    const status = String(b.status ?? "captured").toLowerCase();
    if (status === "captured" || status === "paid") {
      return {
        kind: "PAYMENT_CAPTURED",
        event: "mock.capture",
        gatewayTxnId: b.gatewayTxnId,
        status,
        raw: body,
      };
    }
    if (status === "failed") {
      return {
        kind: "PAYMENT_FAILED",
        event: "mock.fail",
        gatewayTxnId: b.gatewayTxnId,
        status,
        raw: body,
      };
    }
  }

  const event = String(b.event ?? "").toLowerCase();
  const payload = asRecord(b.payload);

  switch (event) {
    case "payment_link.paid": {
      const link = entityOf(payload, "payment_link");
      const pay = entityOf(payload, "payment");
      const notes = { ...notesOf(link), ...notesOf(pay) };
      return {
        kind: "PAYMENT_CAPTURED",
        event,
        gatewayTxnId: link.id ? String(link.id) : undefined,
        paymentId: pay.id ? String(pay.id) : undefined,
        orderPublicId: notes.orderPublicId ?? (link.reference_id ? String(link.reference_id) : undefined),
        amountPaise: typeof link.amount_paid === "number" ? link.amount_paid : undefined,
        currency: pay.currency != null || link.currency != null
          ? String(pay.currency ?? link.currency)
          : undefined,
        notes,
        status: "captured",
        raw: body,
      };
    }
    case "qr_code.credited": {
      const qr = entityOf(payload, "qr_code");
      const pay = entityOf(payload, "payment");
      const notes = { ...notesOf(qr), ...notesOf(pay) };
      return {
        kind: "PAYMENT_CAPTURED",
        event,
        gatewayTxnId: qr.id ? String(qr.id) : undefined,
        paymentId: pay.id ? String(pay.id) : undefined,
        orderPublicId: notes.orderPublicId,
        amountPaise: typeof pay.amount === "number" ? pay.amount : undefined,
        currency: pay.currency != null || qr.currency != null
          ? String(pay.currency ?? qr.currency)
          : undefined,
        notes,
        status: "captured",
        raw: body,
      };
    }
    case "payment.captured": {
      const pay = entityOf(payload, "payment");
      const link = entityOf(payload, "payment_link");
      const qr = entityOf(payload, "qr_code");
      const notes = { ...notesOf(link), ...notesOf(qr), ...notesOf(pay) };
      const extras = { link, qr };
      return {
        kind: "PAYMENT_CAPTURED",
        event,
        gatewayTxnId: gatewayLinkIdFromPayment(pay, notes, extras),
        paymentId: pay.id ? String(pay.id) : undefined,
        orderPublicId: orderPublicIdFromPayment(pay, notes, extras),
        amountPaise: typeof pay.amount === "number" ? pay.amount : undefined,
        currency: pay.currency != null ? String(pay.currency) : undefined,
        notes,
        status: "captured",
        raw: body,
      };
    }
    case "payment.authorized": {
      const pay = entityOf(payload, "payment");
      const link = entityOf(payload, "payment_link");
      const qr = entityOf(payload, "qr_code");
      const notes = { ...notesOf(link), ...notesOf(qr), ...notesOf(pay) };
      const extras = { link, qr };
      return {
        kind: "PAYMENT_AUTHORIZED",
        event,
        gatewayTxnId: gatewayLinkIdFromPayment(pay, notes, extras),
        paymentId: pay.id ? String(pay.id) : undefined,
        orderPublicId: orderPublicIdFromPayment(pay, notes, extras),
        notes,
        status: "authorized",
        raw: body,
      };
    }
    case "payment.failed": {
      // UPI often emits payment.failed for declined/abandoned attempts before a
      // later success on the same payment link — do not kill the order.
      const pay = entityOf(payload, "payment");
      const link = entityOf(payload, "payment_link");
      const qr = entityOf(payload, "qr_code");
      const notes = { ...notesOf(link), ...notesOf(qr), ...notesOf(pay) };
      const extras = { link, qr };
      return {
        kind: "IGNORED",
        event,
        gatewayTxnId: gatewayLinkIdFromPayment(pay, notes, extras),
        paymentId: pay.id ? String(pay.id) : undefined,
        orderPublicId: orderPublicIdFromPayment(pay, notes, extras),
        notes,
        status: "failed_attempt",
        raw: body,
      };
    }
    case "payment_link.expired":
    case "payment_link.cancelled": {
      const link = entityOf(payload, "payment_link");
      const pay = entityOf(payload, "payment");
      const entity = link.id ? link : pay;
      const notes = notesOf(entity);
      return {
        kind: "PAYMENT_FAILED",
        event,
        gatewayTxnId: link.id
          ? String(link.id)
          : notes.gatewayTxnId ?? notes.payment_link_id,
        paymentId: pay.id ? String(pay.id) : undefined,
        orderPublicId: notes.orderPublicId ?? (link.reference_id ? String(link.reference_id) : undefined),
        notes,
        status: "failed",
        raw: body,
      };
    }
    case "refund.processed":
    case "refund.created": {
      const refund = entityOf(payload, "refund");
      const pay = entityOf(payload, "payment");
      const notes = { ...notesOf(pay), ...notesOf(refund) };
      return {
        kind: "REFUND_PROCESSED",
        event,
        refundId: refund.id ? String(refund.id) : undefined,
        refundReceipt: typeof refund.receipt === "string" && refund.receipt ? refund.receipt : undefined,
        paymentId: pay.id ? String(pay.id) : refund.payment_id ? String(refund.payment_id) : undefined,
        gatewayTxnId: notes.gatewayTxnId ?? notes.payment_link_id,
        orderPublicId: notes.orderPublicId,
        amountPaise: typeof refund.amount === "number" ? refund.amount : undefined,
        notes,
        status: String(refund.status ?? "processed"),
        raw: body,
      };
    }
    case "refund.failed": {
      const refund = entityOf(payload, "refund");
      const pay = entityOf(payload, "payment");
      const notes = { ...notesOf(pay), ...notesOf(refund) };
      return {
        kind: "REFUND_FAILED",
        event,
        refundId: refund.id ? String(refund.id) : undefined,
        refundReceipt: typeof refund.receipt === "string" && refund.receipt ? refund.receipt : undefined,
        paymentId: pay.id ? String(pay.id) : refund.payment_id ? String(refund.payment_id) : undefined,
        amountPaise: typeof refund.amount === "number" ? refund.amount : undefined,
        gatewayTxnId: notes.gatewayTxnId ?? notes.payment_link_id,
        orderPublicId: notes.orderPublicId,
        notes,
        status: "failed",
        raw: body,
      };
    }
    case "transfer.processed": {
      const transfer = entityOf(payload, "transfer");
      const notes = notesOf(transfer);
      return {
        kind: "TRANSFER_PROCESSED",
        event,
        transferId: transfer.id ? String(transfer.id) : undefined,
        accountId: transfer.recipient ? String(transfer.recipient) : undefined,
        amountPaise: typeof transfer.amount === "number" ? transfer.amount : undefined,
        settlementGatewayId: notes.settlementId ?? notes.gatewayBatchId,
        notes,
        status: String(transfer.status ?? "processed"),
        raw: body,
      };
    }
    case "transfer.failed": {
      const transfer = entityOf(payload, "transfer");
      const notes = notesOf(transfer);
      return {
        kind: "TRANSFER_FAILED",
        event,
        transferId: transfer.id ? String(transfer.id) : undefined,
        accountId: transfer.recipient ? String(transfer.recipient) : undefined,
        amountPaise: typeof transfer.amount === "number" ? transfer.amount : undefined,
        settlementGatewayId: notes.settlementId ?? notes.gatewayBatchId,
        notes,
        status: "failed",
        raw: body,
      };
    }
    case "payout.processed":
    case "payout.updated": {
      const payout = entityOf(payload, "payout");
      const notes = notesOf(payout);
      return {
        kind: "PAYOUT_PROCESSED",
        event,
        payoutId: payout.id ? String(payout.id) : undefined,
        amountPaise: typeof payout.amount === "number" ? payout.amount : undefined,
        utr: payout.utr ? String(payout.utr) : undefined,
        settlementGatewayId: notes.settlementId ?? notes.gatewayBatchId ?? (payout.id ? String(payout.id) : undefined),
        notes,
        status: String(payout.status ?? "processed"),
        raw: body,
      };
    }
    case "payout.failed":
    case "payout.rejected": {
      const payout = entityOf(payload, "payout");
      const notes = notesOf(payout);
      return {
        kind: "PAYOUT_FAILED",
        event,
        payoutId: payout.id ? String(payout.id) : undefined,
        settlementGatewayId: notes.settlementId ?? notes.gatewayBatchId,
        notes,
        status: "failed",
        raw: body,
      };
    }
    case "payout.reversed": {
      const payout = entityOf(payload, "payout");
      const notes = notesOf(payout);
      return {
        kind: "PAYOUT_REVERSED",
        event,
        payoutId: payout.id ? String(payout.id) : undefined,
        settlementGatewayId: notes.settlementId ?? notes.gatewayBatchId,
        notes,
        status: "reversed",
        raw: body,
      };
    }
    case "settlement.processed": {
      const settlement = entityOf(payload, "settlement");
      return {
        kind: "SETTLEMENT_PROCESSED",
        event,
        settlementGatewayId: settlement.id ? String(settlement.id) : undefined,
        amountPaise: typeof settlement.amount === "number" ? settlement.amount : undefined,
        utr: settlement.utr ? String(settlement.utr) : undefined,
        status: String(settlement.status ?? "processed"),
        raw: body,
      };
    }
    case "product.route.activated":
    case "product.route.under_review":
    case "product.route.needs_clarification":
    case "account.activated":
    case "account.under_review":
    case "account.needs_clarification":
    case "account.updated": {
      const account = entityOf(payload, "account");
      const product = entityOf(payload, "merchant_product");
      return {
        kind: "ROUTE_ACCOUNT",
        event,
        accountId: account.id
          ? String(account.id)
          : product.merchant_id
            ? String(product.merchant_id)
            : undefined,
        status: String(
          account.activation_status ?? product.activation_status ?? event,
        ),
        raw: body,
      };
    }
    case "payment.dispute.created":
    case "payment.dispute.under_review":
    case "payment.dispute.action_required":
    case "payment.dispute.won":
    case "payment.dispute.lost":
    case "payment.dispute.closed": {
      const dispute = entityOf(payload, "dispute");
      const pay = entityOf(payload, "payment");
      const notes = notesOf(pay);
      const outcome = String(dispute.status ?? "").toLowerCase();
      return {
        kind: "DISPUTE",
        event,
        disputeId: dispute.id ? String(dispute.id) : undefined,
        paymentId: pay.id ? String(pay.id) : dispute.payment_id ? String(dispute.payment_id) : undefined,
        gatewayTxnId: gatewayLinkIdFromPayment(pay, notes),
        orderPublicId: orderPublicIdFromPayment(pay, notes),
        amountPaise: typeof dispute.amount === "number" ? dispute.amount : undefined,
        notes: { ...notes, ...(dispute.reason_code ? { reasonCode: String(dispute.reason_code) } : {}) },
        status: event === "payment.dispute.closed" && (outcome === "won" || outcome === "lost")
          ? outcome
          : event.slice("payment.dispute.".length),
        raw: body,
      };
    }
    default:
      return { kind: "IGNORED", event: event || "unknown", raw: body };
  }
}

export class MockPaymentProvider implements PaymentProvider {
  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    const gatewayTxnId = `mock_txn_${input.referenceId ?? input.orderPublicId}`;
    const base = process.env.WEB_ORIGIN ?? "http://localhost:3000";
    const returnUrl = input.callbackUrl ?? `${base}/pay/${input.orderPublicId}`;
    return {
      gatewayTxnId,
      paymentUrl: `${returnUrl}?txn=${gatewayTxnId}`,
      provider: "mock",
    };
  }

  async createUpiQr(input: CreatePaymentInput) {
    const gatewayTxnId = `mock_qr_${input.orderPublicId}`;
    const base = process.env.WEB_ORIGIN ?? "http://localhost:3000";
    return {
      gatewayTxnId,
      paymentUrl: `${base}/pay/${input.orderPublicId}?txn=${gatewayTxnId}`,
      // Placeholder image for local/staging mocks (no real UPI payload).
      qrImageUrl: `data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220"><rect width="220" height="220" fill="#fff" stroke="#0d5840" stroke-width="8"/><text x="110" y="105" font-size="18" text-anchor="middle" font-family="sans-serif">MOCK UPI QR</text><text x="110" y="130" font-size="11" text-anchor="middle" font-family="sans-serif">${input.orderPublicId}</text></svg>`,
      )}`,
      provider: "mock" as const,
    };
  }

  verifyWebhookSignature(
    _headers: Record<string, string | undefined>,
    _rawBody: string,
  ): boolean {
    return true;
  }

  parseWebhook(body: unknown): GatewayWebhookEvent | null {
    return classifyPaymentWebhook(body);
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    return {
      refundId: `mock_rfnd_${input.paymentId}`,
      paymentId: input.paymentId.startsWith("pay_")
        ? input.paymentId
        : `mock_pay_${input.paymentId}`,
      amountPaise: input.amountPaise,
      status: "processed",
      provider: "mock",
    };
  }

  async resolvePaymentId(paymentLinkOrPayId: string): Promise<string | null> {
    if (paymentLinkOrPayId.startsWith("pay_")) return paymentLinkOrPayId;
    if (paymentLinkOrPayId.startsWith("mock_txn_")) {
      return `mock_pay_${paymentLinkOrPayId.replace(/^mock_txn_/, "")}`;
    }
    if (paymentLinkOrPayId.startsWith("mock_qr_")) {
      return `mock_pay_${paymentLinkOrPayId.replace(/^mock_qr_/, "")}`;
    }
    return `mock_pay_${paymentLinkOrPayId}`;
  }

  async getPaymentLinkStatus(paymentLinkId: string) {
    return {
      status: paymentLinkId.startsWith("mock_") ? "paid" : "created",
      paymentId: await this.resolvePaymentId(paymentLinkId),
      amountPaise: undefined as number | undefined,
    };
  }

  async cancelPaymentLink(_paymentLinkId: string): Promise<void> {
    /* mock — no-op */
  }

  async transferToLinkedAccount(
    input: TransferToAccountInput,
  ): Promise<TransferToAccountResult> {
    return {
      transferId: `mock_trf_${input.accountId.slice(0, 8)}_${input.amountPaise}`,
      amountPaise: input.amountPaise,
      status: "processed",
      provider: "mock",
    };
  }
}

/** Razorpay Payment Links + refunds + Route transfers + webhook HMAC. */
export class RazorpayPaymentProvider implements PaymentProvider {
  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:3000";
    const expireAtUnix = paymentLinkExpireBy(Date.now(), input.expireAtUnix);
    const description = (
      input.description?.trim() ||
      buildPaymentDescription({ orderPublicId: input.orderPublicId })
    ).slice(0, PAYMENT_LINK_DESCRIPTION_MAX);
    const payload = {
      amount: input.amountPaise,
      currency: "INR",
      accept_partial: false,
      reference_id: (input.referenceId ?? input.orderPublicId).slice(0, 40),
      description,
      customer: {
        contact: input.customerMobile.replace(/^\+/, ""),
      },
      notify: { sms: false, email: false },
      reminder_enable: false,
      /** Matches unpaid soft-hold so links cannot be paid after order cancel/expiry. */
      expire_by: expireAtUnix,
      callback_url: input.callbackUrl ?? `${webOrigin}/pay/${input.orderPublicId}`,
      callback_method: "get",
      notes: {
        orderPublicId: input.orderPublicId,
        idempotencyKey: input.idempotencyKey.slice(0, 100),
        ...(input.traceId ? { traceId: input.traceId.slice(0, 40) } : {}),
        ...input.notes,
      },
    };

    const json = await razorpayFetch<{
      id?: string;
      short_url?: string;
    }>("/payment_links", {
      method: "POST",
      body: JSON.stringify(payload),
      idempotencyKey: input.idempotencyKey,
    });

    if (!json.id || !json.short_url) {
      throw new Error("Razorpay payment link missing id/short_url");
    }

    return {
      gatewayTxnId: json.id,
      paymentUrl: json.short_url,
      provider: "razorpay",
    };
  }

  async createUpiQr(input: CreatePaymentInput) {
    const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:3000";
    const description = clampPaymentDescription(
      input.description?.trim() ||
        buildPaymentDescription({
          orderPublicId: input.orderPublicId,
          maxLen: UPI_QR_DESCRIPTION_MAX,
        }),
      UPI_QR_DESCRIPTION_MAX,
      input.orderPublicId,
    );
    const json = await razorpayFetch<{ id?: string; image_url?: string }>("/payments/qr_codes", {
      method: "POST",
      body: JSON.stringify({
        type: "upi_qr",
        name: "LocalMeals",
        usage: "single_use",
        fixed_amount: true,
        payment_amount: input.amountPaise,
        description,
        close_by: paymentLinkExpireBy(Date.now(), input.expireAtUnix),
        notes: {
          orderPublicId: input.orderPublicId,
          idempotencyKey: input.idempotencyKey.slice(0, 100),
          ...(input.traceId ? { traceId: input.traceId.slice(0, 40) } : {}),
          ...input.notes,
        },
      }),
      idempotencyKey: `qr|${input.idempotencyKey}`,
    });
    if (!json.id || !json.image_url) throw new Error("Razorpay QR missing id/image_url");
    return {
      gatewayTxnId: json.id,
      paymentUrl: `${webOrigin}/pay/${input.orderPublicId}`,
      qrImageUrl: json.image_url,
      provider: "razorpay" as const,
    };
  }

  verifyWebhookSignature(
    headers: Record<string, string | undefined>,
    rawBody: string,
  ): boolean {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) return false;
    const signature =
      headers["x-razorpay-signature"] ?? headers["X-Razorpay-Signature"];
    if (!signature || !rawBody) return false;
    const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
    return safeEqualHex(expected, signature);
  }

  parseWebhook(body: unknown): GatewayWebhookEvent | null {
    return classifyPaymentWebhook(body);
  }

  async resolvePaymentId(paymentLinkOrPayId: string): Promise<string | null> {
    if (paymentLinkOrPayId.startsWith("pay_")) return paymentLinkOrPayId;
    if (paymentLinkOrPayId.startsWith("qr_")) {
      const list = await razorpayFetch<{ items?: Array<{ id?: string; status?: string }> }>(
        `/payments/qr_codes/${paymentLinkOrPayId}/payments`,
      );
      const captured = list.items?.find((p) => p.status === "captured") ?? list.items?.[0];
      return captured?.id ?? null;
    }
    if (!paymentLinkOrPayId.startsWith("plink_")) return null;
    const link = await this.fetchPaymentLink(paymentLinkOrPayId);
    const first = link.payments?.[0];
    if (!first) return null;
    if (typeof first === "string") return first;
    return first.payment_id ?? first.id ?? null;
  }

  async getPaymentLinkStatus(paymentLinkId: string) {
    // UPI QR ids are qr_… — Payment Links API 404s them. confirm-return + worker
    // reconcile both call this helper, so QR must resolve the same way as resolvePaymentId.
    if (paymentLinkId.startsWith("qr_")) {
      const list = await razorpayFetch<{
        items?: Array<{ id?: string; status?: string; amount?: number }>;
      }>(`/payments/qr_codes/${paymentLinkId}/payments`);
      const captured = list.items?.find((p) => p.status === "captured");
      if (captured) {
        return {
          status: "paid",
          paymentId: captured.id ?? null,
          amountPaise: typeof captured.amount === "number" ? captured.amount : undefined,
        };
      }
      const any = list.items?.[0];
      return {
        status: "created",
        paymentId: any?.id ?? null,
        amountPaise: typeof any?.amount === "number" ? any.amount : undefined,
      };
    }

    const link = await this.fetchPaymentLink(paymentLinkId);
    const first = link.payments?.[0];
    let paymentId: string | null = null;
    if (typeof first === "string") paymentId = first;
    else if (first) paymentId = first.payment_id ?? first.id ?? null;
    const amountPaise =
      typeof link.amount_paid === "number"
        ? link.amount_paid
        : typeof link.amount === "number"
          ? link.amount
          : undefined;
    return { status: String(link.status ?? "unknown"), paymentId, amountPaise };
  }

  private async fetchPaymentLink(paymentLinkId: string) {
    return razorpayFetch<{
      id?: string;
      status?: string;
      amount?: number;
      amount_paid?: number;
      payments?: Array<string | { payment_id?: string; id?: string }>;
    }>(`/payment_links/${paymentLinkId}`);
  }

  async cancelPaymentLink(paymentLinkId: string): Promise<void> {
    const path = paymentLinkId.startsWith("plink_")
      ? `/payment_links/${paymentLinkId}/cancel`
      : paymentLinkId.startsWith("qr_")
        ? `/payments/qr_codes/${paymentLinkId}/close`
        : null;
    if (!path) return;
    try {
      await razorpayFetch(path, {
        method: "POST",
        body: JSON.stringify({}),
      });
    } catch (err) {
      // Already paid/expired/cancelled — expire/cancel paths must stay best-effort.
      const msg = err instanceof Error ? err.message : String(err);
      if (/already|expired|cancelled|canceled|closed|paid/i.test(msg)) return;
      throw err;
    }
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    const paymentId =
      (await this.resolvePaymentId(input.paymentId)) ??
      (input.paymentId.startsWith("pay_") ? input.paymentId : null);
    if (!paymentId) {
      throw new Error(`Cannot resolve Razorpay payment id from ${input.paymentId}`);
    }
    const json = await razorpayFetch<{
      id?: string;
      payment_id?: string;
      amount?: number;
      status?: string;
    }>(`/payments/${paymentId}/refund`, {
      method: "POST",
      body: JSON.stringify({
        amount: input.amountPaise,
        // "optimum" (Instant Refund) costs ₹7.99+ per refund; normal is free (5–7 days, UPI ~1–3).
        speed: "normal",
        notes: input.notes ?? {},
        receipt: input.receipt?.slice(0, 40),
      }),
      idempotencyKey: input.receipt ?? `rfnd_${paymentId}_${input.amountPaise}`,
      refundIdempotencyKey: input.receipt ?? `rfnd_${paymentId}_${input.amountPaise}`,
    });
    if (!json.id) throw new Error("Razorpay refund missing id");
    return {
      refundId: json.id,
      paymentId: json.payment_id ?? paymentId,
      amountPaise: json.amount ?? input.amountPaise,
      status: json.status ?? "processed",
      provider: "razorpay",
    };
  }

  async transferToLinkedAccount(
    input: TransferToAccountInput,
  ): Promise<TransferToAccountResult> {
    const json = await razorpayFetch<{
      id?: string;
      amount?: number;
      status?: string;
    }>("/transfers", {
      method: "POST",
      body: JSON.stringify({
        account: input.accountId,
        amount: input.amountPaise,
        currency: "INR",
        notes: input.notes ?? {},
      }),
      idempotencyKey: [
        input.accountId,
        input.notes?.settlementId ?? "",
        input.notes?.businessDate ?? "",
        String(input.amountPaise),
      ].join("|"),
    });
    if (!json.id) throw new Error("Razorpay transfer missing id");
    return {
      transferId: json.id,
      amountPaise: json.amount ?? input.amountPaise,
      status: json.status ?? "created",
      provider: "razorpay",
    };
  }
}

export function getPaymentProvider(): PaymentProvider {
  if (process.env.MOCK_PAYMENTS !== "false") {
    return new MockPaymentProvider();
  }
  return new RazorpayPaymentProvider();
}

export function isMockPayments(): boolean {
  return process.env.MOCK_PAYMENTS !== "false";
}

/**
 * True when a charge was created/captured under the mock provider (mock_txn_ / mock_qr_ /
 * synthetic pay_LM-… ids). Live Razorpay must not be called for these — even if
 * MOCK_PAYMENTS was flipped to false after the order was paid.
 */
export function isMockPaymentRef(
  ref: string | null | undefined,
  rawPayload?: unknown,
): boolean {
  if (rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)) {
    const raw = rawPayload as Record<string, unknown>;
    if (raw.mock === true) return true;
    if (typeof raw.paymentLinkId === "string" && raw.paymentLinkId.startsWith("mock_")) {
      return true;
    }
  }
  if (!ref) return false;
  if (/^(mock_|plink_mock)/i.test(ref)) return true;
  // Older mock confirm stored razorpayPaymentId as pay_<orderPublicId>.
  if (/^pay_(LM|CHK)-/i.test(ref)) return true;
  return false;
}

/**
 * Razorpay Route `/transfers` to cook linked accounts (`acc_…`).
 * Default OFF — this MID is RBI/PA-blocked; EOD uses Admin Mark paid instead.
 * Set `RAZORPAY_ROUTE_ENABLED=true` only after Razorpay re-enables Route for the MID.
 */
export function isRazorpayRouteEnabled(): boolean {
  return process.env.RAZORPAY_ROUTE_ENABLED === "true";
}

/** Events to enable on the Razorpay Dashboard webhook. */
export const RAZORPAY_WEBHOOK_EVENTS = [
  "payment_link.paid",
  "payment_link.expired",
  "payment_link.cancelled",
  "qr_code.credited",
  "payment.authorized",
  "payment.captured",
  "payment.failed",
  "refund.created",
  "refund.processed",
  "refund.failed",
  "payment.dispute.created",
  "payment.dispute.won",
  "payment.dispute.lost",
  "payment.dispute.closed",
  "transfer.processed",
  "transfer.failed",
  "settlement.processed",
  "payout.processed",
  "payout.updated",
  "payout.failed",
  "payout.reversed",
  "payout.rejected",
  "product.route.activated",
  "product.route.under_review",
  "product.route.needs_clarification",
] as const;
