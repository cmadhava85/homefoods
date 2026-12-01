ALTER TABLE "cook_profiles" ADD COLUMN IF NOT EXISTS "photo_url" text;
--> statement-breakpoint
ALTER TABLE "cook_profiles" ADD COLUMN IF NOT EXISTS "bio" varchar(400);
--> statement-breakpoint
ALTER TABLE "cook_profiles" ADD COLUMN IF NOT EXISTS "cuisine_tags" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "customer_favorite_kitchens" (
  "id" serial PRIMARY KEY NOT NULL,
  "cook_id" uuid NOT NULL REFERENCES "cook_profiles"("id") ON DELETE cascade,
  "customer_mobile" varchar(15) NOT NULL REFERENCES "users"("mobile_number") ON DELETE cascade,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customer_favorite_kitchens_cook_mobile_uidx"
  ON "customer_favorite_kitchens" ("cook_id", "customer_mobile");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_favorite_kitchens_mobile_idx"
  ON "customer_favorite_kitchens" ("customer_mobile");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "customer_favorite_dishes" (
  "id" serial PRIMARY KEY NOT NULL,
  "cook_id" uuid NOT NULL REFERENCES "cook_profiles"("id") ON DELETE cascade,
  "customer_mobile" varchar(15) NOT NULL REFERENCES "users"("mobile_number") ON DELETE cascade,
  "item_name" varchar(100) NOT NULL,
  "item_name_ta" varchar(100),
  "created_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customer_favorite_dishes_cook_mobile_item_uidx"
  ON "customer_favorite_dishes" ("cook_id", "customer_mobile", "item_name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_favorite_dishes_mobile_idx"
  ON "customer_favorite_dishes" ("customer_mobile");
