-- AlterTable
ALTER TABLE "receipt_items"
  ADD COLUMN "warranty_months" INTEGER,
  ADD COLUMN "warranty_until" DATE,
  ADD COLUMN "warranty_note" VARCHAR(200);

-- CreateIndex
CREATE INDEX "receipt_items_warranty_until_idx" ON "receipt_items"("warranty_until");
