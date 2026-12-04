ALTER TABLE "cook_profiles" ADD COLUMN IF NOT EXISTS "service_areas" jsonb DEFAULT '[]'::jsonb NOT NULL;
