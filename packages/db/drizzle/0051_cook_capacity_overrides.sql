CREATE TABLE IF NOT EXISTS "cook_capacity_overrides" (
	"id" serial PRIMARY KEY NOT NULL,
	"cook_id" uuid NOT NULL REFERENCES "cook_profiles"("id") ON DELETE CASCADE,
	"service_date" date NOT NULL,
	"scope" varchar(10) NOT NULL,
	"max_plates" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cook_capacity_overrides_uidx" ON "cook_capacity_overrides" ("cook_id","service_date","scope");
