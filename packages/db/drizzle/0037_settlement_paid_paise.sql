-- Amount already paid to the cook outside Route (UPI / bank). Lets a late catch-up
-- append onto a paid day reopen only the unpaid difference instead of vanishing.
ALTER TABLE "settlements" ADD COLUMN IF NOT EXISTS "paid_paise" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE "settlements" s
SET "paid_paise" = p.total
FROM (
  SELECT "settlement_id", SUM("amount_paise")::int AS total
  FROM "cook_ledger"
  WHERE "entry_type" = 'MANUAL_PAYOUT' AND "settlement_id" IS NOT NULL
  GROUP BY "settlement_id"
) p
WHERE s."id" = p."settlement_id";
--> statement-breakpoint
-- Paid days that later received a catch-up append: reopen them so the difference shows in Admin.
UPDATE "settlements"
SET "manual_paid_at" = NULL, "status" = 'AWAITING_MANUAL_PAY'
WHERE "manual_paid_at" IS NOT NULL AND "paid_paise" < "net_paise";
