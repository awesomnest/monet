-- CreateEnum
CREATE TYPE "ShoppingListStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ShoppingListItemStatus" AS ENUM ('PENDING', 'CHECKED', 'PURCHASED');

-- CreateTable
CREATE TABLE "shopping_lists" (
  "id" UUID NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "status" "ShoppingListStatus" NOT NULL DEFAULT 'ACTIVE',
  "is_template" BOOLEAN NOT NULL DEFAULT false,
  "event_id" UUID,
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "shopping_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shopping_list_items" (
  "id" UUID NOT NULL,
  "list_id" UUID NOT NULL,
  "product_id" UUID,
  "product_variant_id" UUID,
  "custom_name" VARCHAR(200),
  "quantity" DECIMAL(12, 3) NOT NULL DEFAULT 1,
  "unit" "NormalizedUnit",
  "note" VARCHAR(200),
  "status" "ShoppingListItemStatus" NOT NULL DEFAULT 'PENDING',
  "preferred_merchant_id" UUID,
  "purchased_receipt_item_id" UUID,
  "requested_by_id" UUID,
  "position" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "shopping_list_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "shopping_list_items_quantity_positive" CHECK ("quantity" > 0)
);

-- AlterTable
ALTER TABLE "receipts" ADD COLUMN "shopping_list_id" UUID;

-- CreateIndex
CREATE INDEX "shopping_lists_status_idx" ON "shopping_lists"("status");
CREATE INDEX "shopping_lists_event_id_idx" ON "shopping_lists"("event_id");
CREATE INDEX "shopping_list_items_list_id_status_idx" ON "shopping_list_items"("list_id", "status");
CREATE INDEX "shopping_list_items_product_id_idx" ON "shopping_list_items"("product_id");
CREATE INDEX "receipts_shopping_list_id_idx" ON "receipts"("shopping_list_id");

-- AddForeignKey
ALTER TABLE "shopping_lists"
  ADD CONSTRAINT "shopping_lists_event_id_fkey"
  FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "shopping_lists"
  ADD CONSTRAINT "shopping_lists_created_by_id_fkey"
  FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "shopping_list_items"
  ADD CONSTRAINT "shopping_list_items_list_id_fkey"
  FOREIGN KEY ("list_id") REFERENCES "shopping_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "shopping_list_items"
  ADD CONSTRAINT "shopping_list_items_product_id_fkey"
  FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "shopping_list_items"
  ADD CONSTRAINT "shopping_list_items_product_variant_id_fkey"
  FOREIGN KEY ("product_variant_id") REFERENCES "product_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "shopping_list_items"
  ADD CONSTRAINT "shopping_list_items_preferred_merchant_id_fkey"
  FOREIGN KEY ("preferred_merchant_id") REFERENCES "merchants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "shopping_list_items"
  ADD CONSTRAINT "shopping_list_items_requested_by_id_fkey"
  FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "receipts"
  ADD CONSTRAINT "receipts_shopping_list_id_fkey"
  FOREIGN KEY ("shopping_list_id") REFERENCES "shopping_lists"("id") ON DELETE SET NULL ON UPDATE CASCADE;
