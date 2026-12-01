-- CreateEnum
CREATE TYPE "ReceiptBatchItemStatus" AS ENUM ('QUEUED', 'IMPORTED', 'FAILED', 'DUPLICATE');

-- CreateEnum
CREATE TYPE "ReceiptBatchPauseReason" AS ENUM ('DAILY_LIMIT', 'FS_BLOCKED');

-- AlterTable
ALTER TABLE "receipts" ADD COLUMN     "batch_item_id" UUID;

-- CreateTable
CREATE TABLE "receipt_import_batches" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "beneficiary_id" UUID,
    "imported_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "receipt_import_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receipt_import_batch_items" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "uid" VARCHAR(40),
    "status" "ReceiptBatchItemStatus" NOT NULL,
    "failure_reason" VARCHAR(40),
    "pause_reason" "ReceiptBatchPauseReason",
    "resume_at" TIMESTAMPTZ(3),

    CONSTRAINT "receipt_import_batch_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "receipt_import_batches_imported_by_created_at_idx" ON "receipt_import_batches"("imported_by", "created_at");

-- CreateIndex
CREATE INDEX "receipt_import_batch_items_status_resume_at_idx" ON "receipt_import_batch_items"("status", "resume_at");

-- CreateIndex
CREATE UNIQUE INDEX "receipt_import_batch_items_batch_id_position_key" ON "receipt_import_batch_items"("batch_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "receipts_batch_item_id_key" ON "receipts"("batch_item_id");

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_batch_item_id_fkey" FOREIGN KEY ("batch_item_id") REFERENCES "receipt_import_batch_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_import_batches" ADD CONSTRAINT "receipt_import_batches_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_import_batches" ADD CONSTRAINT "receipt_import_batches_beneficiary_id_fkey" FOREIGN KEY ("beneficiary_id") REFERENCES "persons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_import_batches" ADD CONSTRAINT "receipt_import_batches_imported_by_fkey" FOREIGN KEY ("imported_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_import_batch_items" ADD CONSTRAINT "receipt_import_batch_items_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "receipt_import_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
