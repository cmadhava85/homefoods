CREATE TABLE "webhook_inbox" (
  "id" bigserial PRIMARY KEY,
  "provider" varchar(20) NOT NULL,
  "event_key" varchar(64) NOT NULL,
  "raw_body" text NOT NULL,
  "status" varchar(20) DEFAULT 'PENDING' NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "locked_until" timestamptz,
  "lease_token" uuid,
  "next_attempt_at" timestamptz DEFAULT now() NOT NULL,
  "processed_at" timestamptz,
  "last_error" text,
  "result" jsonb,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_inbox_event_uidx" ON "webhook_inbox" ("provider", "event_key");
--> statement-breakpoint
CREATE INDEX "webhook_inbox_retry_idx" ON "webhook_inbox" ("status", "next_attempt_at");
--> statement-breakpoint
ALTER TABLE "wa_inbound_dedupe" ADD COLUMN "processed_at" timestamptz DEFAULT now();
--> statement-breakpoint
ALTER TABLE "wa_inbound_dedupe" ADD COLUMN "locked_until" timestamptz;
--> statement-breakpoint
ALTER TABLE "wa_inbound_dedupe" ADD COLUMN "lease_token" uuid;
--> statement-breakpoint
ALTER TABLE "wa_inbound_dedupe" ALTER COLUMN "wamid" TYPE text;
--> statement-breakpoint
CREATE TABLE "whatsapp_delivery_events" (
  "event_key" varchar(64) PRIMARY KEY,
  "message_id" text NOT NULL,
  "recipient_mobile" varchar(20),
  "status" varchar(20) NOT NULL,
  "event_timestamp" varchar(40),
  "errors" jsonb,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "whatsapp_delivery_message_idx" ON "whatsapp_delivery_events" ("message_id");
