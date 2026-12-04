ALTER TABLE "cook_profiles" ADD COLUMN IF NOT EXISTS "area_name" varchar(80);

CREATE TABLE IF NOT EXISTS "localities" (
  "id" serial PRIMARY KEY,
  "name" varchar(80) NOT NULL,
  "name_key" varchar(80) NOT NULL,
  "pin_code" varchar(6) NOT NULL,
  "district" varchar(80),
  "state" varchar(60),
  "lat" numeric(10, 7),
  "lng" numeric(10, 7),
  "source" varchar(20) DEFAULT 'INDIA_POST' NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "localities_name_pin_uidx" ON "localities" ("name_key", "pin_code");
CREATE INDEX IF NOT EXISTS "localities_pin_idx" ON "localities" ("pin_code");
CREATE INDEX IF NOT EXISTS "localities_lat_idx" ON "localities" ("lat");
-- Prefix search (name_key LIKE 'q%') regardless of DB collation.
CREATE INDEX IF NOT EXISTS "localities_name_key_prefix_idx" ON "localities" ("name_key" varchar_pattern_ops);
