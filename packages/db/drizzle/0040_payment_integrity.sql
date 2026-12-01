-- Refund liability: COOK (payout lost / clawed back) or PLATFORM (cook keeps what they earned).
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "refund_liability" varchar(16);
--> statement-breakpoint
-- Cook payout (net of commission) still owed on a REFUNDED line; EOD settles it when > 0.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cook_payout_paise" integer;
--> statement-breakpoint
-- Exact amount this line added to the cook's settlement — the ceiling for any later clawback.
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "settled_payout_paise" integer;
--> statement-breakpoint
-- paid_paise now counts Route transfers too, so a failed catch-up never re-pays the first transfer.
UPDATE "settlements"
SET "paid_paise" = "net_paise"
WHERE "status" IN ('COMPLETED', 'TRANSFER_INITIATED', 'TRANSFER_PROCESSED', 'PAYOUT_PROCESSED')
  AND "paid_paise" < "net_paise";
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_disputes" (
  "id" serial PRIMARY KEY NOT NULL,
  "gateway_dispute_id" varchar(100) NOT NULL,
  "payment_id" varchar(100),
  "amount_paise" integer DEFAULT 0 NOT NULL,
  "status" varchar(32) NOT NULL,
  "reason" text,
  "order_ids" integer[] DEFAULT '{}' NOT NULL,
  "held_order_ids" integer[] DEFAULT '{}' NOT NULL,
  "raw_payload" jsonb,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_disputes_gateway_uidx" ON "payment_disputes" ("gateway_dispute_id");
