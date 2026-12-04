CREATE TABLE "whatsapp_outbound_attempts" (
  "attempt_key" varchar(64) PRIMARY KEY NOT NULL,
  "outbox_id" bigint NOT NULL REFERENCES "outbox"("id") ON DELETE CASCADE,
  "status" varchar(16) NOT NULL,
  "lease_token" uuid,
  "locked_until" timestamptz,
  "provider_message_id" varchar(100),
  "last_error" text,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "whatsapp_outbound_attempts_outbox_idx"
  ON "whatsapp_outbound_attempts" ("outbox_id");
