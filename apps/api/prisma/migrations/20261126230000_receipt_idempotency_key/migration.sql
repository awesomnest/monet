-- AlterTable
ALTER TABLE "receipts" ADD COLUMN "idempotency_key" VARCHAR(100);

-- CreateIndex
CREATE UNIQUE INDEX "receipts_imported_by_idempotency_key_key" ON "receipts"("imported_by", "idempotency_key");
