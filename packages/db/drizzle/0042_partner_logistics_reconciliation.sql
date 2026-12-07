ALTER TABLE "orders" ADD COLUMN "partner_shipment_checked_at" timestamptz;
--> statement-breakpoint
CREATE INDEX "orders_partner_reconcile_idx"
  ON "orders" ("partner_shipment_checked_at", "updated_at")
  WHERE "logistics_mode" = 'PARTNER' AND "partner_shipment_id" IS NOT NULL;
