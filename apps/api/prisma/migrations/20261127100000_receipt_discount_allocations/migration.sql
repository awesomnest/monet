-- Additive migration: per-item and lump-sum receipt discount allocations (e.g. Tesco Clubcard).
CREATE TYPE "DiscountAllocationSource" AS ENUM ('AUTO_INLINE', 'AUTO_PROPORTIONAL', 'MANUAL');

CREATE TABLE "receipt_item_discount_allocations" (
    "id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "discount_item_id" UUID NOT NULL,
    "target_item_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "source" "DiscountAllocationSource" NOT NULL DEFAULT 'MANUAL',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "receipt_item_discount_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "receipt_item_discount_allocations_amount_positive" CHECK ("amount" > 0),
    CONSTRAINT "receipt_item_discount_allocations_distinct_items" CHECK ("discount_item_id" <> "target_item_id")
);

CREATE UNIQUE INDEX "receipt_item_discount_allocations_discount_item_id_target_item_id_key"
    ON "receipt_item_discount_allocations"("discount_item_id", "target_item_id");
CREATE INDEX "receipt_item_discount_allocations_receipt_id_idx"
    ON "receipt_item_discount_allocations"("receipt_id");
CREATE INDEX "receipt_item_discount_allocations_target_item_id_idx"
    ON "receipt_item_discount_allocations"("target_item_id");

ALTER TABLE "receipt_item_discount_allocations"
    ADD CONSTRAINT "receipt_item_discount_allocations_receipt_id_fkey"
    FOREIGN KEY ("receipt_id") REFERENCES "receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "receipt_item_discount_allocations"
    ADD CONSTRAINT "receipt_item_discount_allocations_discount_item_id_fkey"
    FOREIGN KEY ("discount_item_id") REFERENCES "receipt_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "receipt_item_discount_allocations"
    ADD CONSTRAINT "receipt_item_discount_allocations_target_item_id_fkey"
    FOREIGN KEY ("target_item_id") REFERENCES "receipt_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
