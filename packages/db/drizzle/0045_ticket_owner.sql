CREATE TYPE "ticket_owner" AS ENUM ('COOK', 'PLATFORM');

ALTER TABLE "support_tickets"
  ADD COLUMN "owner" "ticket_owner" DEFAULT 'PLATFORM' NOT NULL;

-- Backfill from category (partner logistics unknown → delivery issues stay COOK for SELF-era data).
UPDATE "support_tickets" SET "owner" = 'COOK'
WHERE "category" IN ('QUALITY', 'WRONG_ITEM', 'MISSING_DELIVERY', 'DELAY');

UPDATE "support_tickets" SET "owner" = 'PLATFORM'
WHERE "category" IN ('PAYMENT', 'FOODBORNE', 'COOK_OPS', 'DOOR_NO_ANSWER', 'OTHER')
   OR "source" = 'COOK';

CREATE INDEX IF NOT EXISTS "support_tickets_owner_status_idx"
  ON "support_tickets" ("owner", "status");
