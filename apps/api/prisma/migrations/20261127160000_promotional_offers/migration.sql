-- CreateEnum
CREATE TYPE "OfferSource" AS ENUM ('MANUAL', 'AI_LEAFLET', 'FEED_SYNC');

-- CreateTable
CREATE TABLE "promotional_offers" (
  "id" UUID NOT NULL,
  "merchant_id" UUID NOT NULL,
  "product_id" UUID,
  "product_variant_id" UUID,
  "raw_title" VARCHAR(200) NOT NULL,
  "promo_price" DECIMAL(14, 2) NOT NULL,
  "regular_price" DECIMAL(14, 2),
  "quantity" DECIMAL(12, 3) NOT NULL DEFAULT 1,
  "unit" "NormalizedUnit",
  "size_amount" DECIMAL(12, 3),
  "size_unit" "NormalizedUnit",
  "normalized_unit" "NormalizedUnit",
  "normalized_unit_price" DECIMAL(14, 4),
  "loyalty_program" VARCHAR(60),
  "valid_from" DATE NOT NULL,
  "valid_to" DATE NOT NULL,
  "source" "OfferSource" NOT NULL DEFAULT 'MANUAL',
  "external_key" VARCHAR(200),
  "created_by_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "promotional_offers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "promotional_offers_promo_price_positive" CHECK ("promo_price" > 0),
  CONSTRAINT "promotional_offers_quantity_positive" CHECK ("quantity" > 0),
  CONSTRAINT "promotional_offers_valid_dates_check" CHECK ("valid_to" >= "valid_from")
);

-- CreateIndex
CREATE UNIQUE INDEX "promotional_offers_merchant_id_external_key_key" ON "promotional_offers"("merchant_id", "external_key");
CREATE INDEX "promotional_offers_valid_from_valid_to_idx" ON "promotional_offers"("valid_from", "valid_to");
CREATE INDEX "promotional_offers_product_id_valid_to_idx" ON "promotional_offers"("product_id", "valid_to");

-- AddForeignKey
ALTER TABLE "promotional_offers"
  ADD CONSTRAINT "promotional_offers_merchant_id_fkey"
  FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "promotional_offers"
  ADD CONSTRAINT "promotional_offers_product_id_fkey"
  FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "promotional_offers"
  ADD CONSTRAINT "promotional_offers_product_variant_id_fkey"
  FOREIGN KEY ("product_variant_id") REFERENCES "product_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "promotional_offers"
  ADD CONSTRAINT "promotional_offers_created_by_id_fkey"
  FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
