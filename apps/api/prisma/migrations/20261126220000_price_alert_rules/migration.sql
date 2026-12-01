-- CreateEnum
CREATE TYPE "PriceAlertRuleKind" AS ENUM ('MAX_PRICE', 'MIN_PRICE', 'PERCENT_CHANGE', 'MUTE');

-- CreateEnum
CREATE TYPE "PriceAlertDirection" AS ENUM ('UP', 'DOWN', 'BOTH');

-- CreateTable
CREATE TABLE "price_alert_rules" (
    "id" UUID NOT NULL,
    "kind" "PriceAlertRuleKind" NOT NULL,
    "product_id" UUID,
    "category_id" UUID,
    "unit" "NormalizedUnit",
    "target_unit_price" DECIMAL(14,4),
    "threshold_percent" INTEGER,
    "direction" "PriceAlertDirection",
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "price_alert_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "price_alert_rules_scope_chk" CHECK ((("product_id" IS NOT NULL) <> ("category_id" IS NOT NULL))),
    CONSTRAINT "price_alert_rules_fields_chk" CHECK (
      (
        "kind" IN ('MAX_PRICE', 'MIN_PRICE')
        AND "unit" IS NOT NULL
        AND "target_unit_price" IS NOT NULL
        AND "target_unit_price" > 0
        AND "threshold_percent" IS NULL
        AND "direction" IS NULL
      ) OR (
        "kind" = 'PERCENT_CHANGE'
        AND "threshold_percent" BETWEEN 1 AND 1000
        AND "direction" IS NOT NULL
        AND "target_unit_price" IS NULL
        AND "unit" IS NULL
      ) OR (
        "kind" = 'MUTE'
        AND "target_unit_price" IS NULL
        AND "threshold_percent" IS NULL
        AND "direction" IS NULL
        AND "unit" IS NULL
      )
    )
);

-- CreateIndex
CREATE INDEX "price_alert_rules_product_id_idx" ON "price_alert_rules"("product_id");

-- CreateIndex
CREATE INDEX "price_alert_rules_category_id_idx" ON "price_alert_rules"("category_id");

-- Partial unique indexes preventing duplicate active rules for the same scope and kind/unit
CREATE UNIQUE INDEX "price_alert_rules_product_unit_unique"
  ON "price_alert_rules" ("product_id", "kind", "unit")
  WHERE "deleted_at" IS NULL AND "product_id" IS NOT NULL AND "unit" IS NOT NULL;

CREATE UNIQUE INDEX "price_alert_rules_product_nounit_unique"
  ON "price_alert_rules" ("product_id", "kind")
  WHERE "deleted_at" IS NULL AND "product_id" IS NOT NULL AND "unit" IS NULL;

CREATE UNIQUE INDEX "price_alert_rules_category_unit_unique"
  ON "price_alert_rules" ("category_id", "kind", "unit")
  WHERE "deleted_at" IS NULL AND "category_id" IS NOT NULL AND "unit" IS NOT NULL;

CREATE UNIQUE INDEX "price_alert_rules_category_nounit_unique"
  ON "price_alert_rules" ("category_id", "kind")
  WHERE "deleted_at" IS NULL AND "category_id" IS NOT NULL AND "unit" IS NULL;

-- AddForeignKey
ALTER TABLE "price_alert_rules" ADD CONSTRAINT "price_alert_rules_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_alert_rules" ADD CONSTRAINT "price_alert_rules_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_alert_rules" ADD CONSTRAINT "price_alert_rules_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
