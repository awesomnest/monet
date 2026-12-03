CREATE TABLE "food_service_principals" (
  "id" UUID NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "scope" VARCHAR(20) NOT NULL,
  "verifier" CHAR(64),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "rotated_at" TIMESTAMPTZ(3),
  "revoked_at" TIMESTAMPTZ(3),

  CONSTRAINT "food_service_principals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "food_service_principals_scope_check" CHECK ("scope" = 'food.read'),
  CONSTRAINT "food_service_principals_verifier_check" CHECK (
    ("revoked_at" IS NULL AND "verifier" IS NOT NULL AND "verifier" ~ '^[0-9a-f]{64}$')
    OR ("revoked_at" IS NOT NULL AND "verifier" IS NULL)
  )
);
