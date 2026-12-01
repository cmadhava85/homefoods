CREATE TABLE IF NOT EXISTS "repeat_plans" (
  "id" serial PRIMARY KEY NOT NULL,
  "cook_id" uuid NOT NULL REFERENCES "cook_profiles"("id") ON DELETE cascade,
  "customer_mobile" varchar(15) NOT NULL REFERENCES "users"("mobile_number") ON DELETE cascade,
  "meal_type" "meal_period" DEFAULT 'LUNCH' NOT NULL,
  "days_of_week" integer[] NOT NULL,
  "qty" integer DEFAULT 1 NOT NULL,
  "spice" "spice_level" DEFAULT 'NORMAL' NOT NULL,
  "paused_until" date,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "repeat_plans_cook_mobile_meal_uidx"
  ON "repeat_plans" ("cook_id", "customer_mobile", "meal_type");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "repeat_plans_mobile_idx" ON "repeat_plans" ("customer_mobile");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "area_waitlist" (
  "id" serial PRIMARY KEY NOT NULL,
  "pin_code" varchar(6) NOT NULL,
  "customer_mobile" varchar(15) NOT NULL REFERENCES "users"("mobile_number") ON DELETE cascade,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "area_waitlist_pin_mobile_uidx"
  ON "area_waitlist" ("pin_code", "customer_mobile");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "area_waitlist_pin_idx" ON "area_waitlist" ("pin_code");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "referral_codes" (
  "customer_mobile" varchar(15) PRIMARY KEY NOT NULL REFERENCES "users"("mobile_number") ON DELETE cascade,
  "code" varchar(16) NOT NULL UNIQUE,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "referrals" (
  "id" serial PRIMARY KEY NOT NULL,
  "referrer_mobile" varchar(15) NOT NULL REFERENCES "users"("mobile_number") ON DELETE cascade,
  "referee_mobile" varchar(15) NOT NULL REFERENCES "users"("mobile_number") ON DELETE cascade,
  "rewarded_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "referrals_referee_uidx" ON "referrals" ("referee_mobile");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "referrals_referrer_idx" ON "referrals" ("referrer_mobile");
