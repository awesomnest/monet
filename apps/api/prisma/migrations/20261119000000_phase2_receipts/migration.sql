-- CreateEnum
CREATE TYPE "ReceiptStatus" AS ENUM ('NEW', 'PROCESSING', 'PROCESSED', 'NEEDS_REVIEW', 'FAILED', 'DUPLICATE');

-- CreateEnum
CREATE TYPE "FailureReason" AS ENUM ('QR_NOT_FOUND', 'QR_INVALID', 'FS_TIMEOUT', 'FS_UNAVAILABLE', 'JSON_PARSE_ERROR', 'FS_NOT_FOUND', 'FS_BLOCKED', 'UNKNOWN_ERROR');

-- CreateEnum
CREATE TYPE "ItemKind" AS ENUM ('ITEM', 'DISCOUNT', 'RETURN', 'ROUNDING', 'DEPOSIT');

-- CreateEnum
CREATE TYPE "NormalizedUnit" AS ENUM ('KG', 'L', 'PIECE');

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "merchant_id" UUID,
ADD COLUMN     "receipt_id" UUID;

-- CreateTable
CREATE TABLE "merchants" (
    "id" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "ico" VARCHAR(20),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "merchants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "merchant_locations" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "address_key" VARCHAR(400) NOT NULL,
    "street" VARCHAR(200),
    "number" VARCHAR(50),
    "municipality" VARCHAR(200),
    "postal_code" VARCHAR(20),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "merchant_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receipts" (
    "id" UUID NOT NULL,
    "uid" VARCHAR(40) NOT NULL,
    "status" "ReceiptStatus" NOT NULL,
    "failure_reason" "FailureReason",
    "duplicate_of_receipt_id" UUID,
    "account_id" UUID NOT NULL,
    "beneficiary_id" UUID,
    "merchant_id" UUID,
    "location_id" UUID,
    "issued_at" TIMESTAMPTZ(3),
    "occurred_on" DATE,
    "total_amount" DECIMAL(14,2),
    "currency" "Currency" NOT NULL DEFAULT 'EUR',
    "receipt_type" VARCHAR(20),
    "cash_register_code" VARCHAR(50),
    "review_reasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "raw_json" JSONB,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "imported_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receipt_items" (
    "id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "raw_name" VARCHAR(200) NOT NULL,
    "item_type" VARCHAR(10) NOT NULL,
    "kind" "ItemKind" NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "total_price" DECIMAL(14,2) NOT NULL,
    "unit_price" DECIMAL(14,4),
    "vat_rate" DECIMAL(5,2),
    "normalized_unit" "NormalizedUnit",
    "normalized_unit_price" DECIMAL(14,4),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "receipt_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "merchants_ico_key" ON "merchants"("ico");

-- CreateIndex
CREATE UNIQUE INDEX "merchant_locations_merchant_id_address_key_key" ON "merchant_locations"("merchant_id", "address_key");

-- CreateIndex
CREATE INDEX "receipts_uid_idx" ON "receipts"("uid");

-- CreateIndex
CREATE INDEX "receipts_status_created_at_idx" ON "receipts"("status", "created_at");

-- CreateIndex
CREATE INDEX "receipts_occurred_on_idx" ON "receipts"("occurred_on");

-- CreateIndex
CREATE UNIQUE INDEX "receipt_items_receipt_id_position_key" ON "receipt_items"("receipt_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_receipt_id_key" ON "transactions"("receipt_id");

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merchant_locations" ADD CONSTRAINT "merchant_locations_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_beneficiary_id_fkey" FOREIGN KEY ("beneficiary_id") REFERENCES "persons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "merchant_locations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_imported_by_fkey" FOREIGN KEY ("imported_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_duplicate_of_receipt_id_fkey" FOREIGN KEY ("duplicate_of_receipt_id") REFERENCES "receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_items" ADD CONSTRAINT "receipt_items_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Rules enforced by the database (plan sections 11 to 13)
-- ---------------------------------------------------------------------------

-- A receipt identifier is unique among real receipts. A DUPLICATE row keeps the same uid
-- and points to the original through duplicate_of_receipt_id.
CREATE UNIQUE INDEX "receipts_uid_unique_not_duplicate" ON "receipts" ("uid") WHERE "status" <> 'DUPLICATE';

ALTER TABLE "receipts"
  ADD CONSTRAINT "receipts_uid_shape" CHECK ("uid" ~ '^O-[0-9A-F]{32}$'),
  ADD CONSTRAINT "receipts_duplicate_has_original"
    CHECK (("status" = 'DUPLICATE') = ("duplicate_of_receipt_id" IS NOT NULL)),
  ADD CONSTRAINT "receipts_failed_has_reason"
    CHECK (("status" = 'FAILED') = ("failure_reason" IS NOT NULL)),
  ADD CONSTRAINT "receipts_total_positive" CHECK ("total_amount" IS NULL OR "total_amount" > 0);

-- A receipt can fill at most one transaction. The unique index on transactions.receipt_id
-- (created above) is the other half of "one receipt, one transaction".

-- Receipts are never deleted. Items may be replaced when a receipt is reprocessed.
REVOKE DELETE, TRUNCATE ON TABLE "receipts" FROM "app";
REVOKE DELETE, TRUNCATE ON TABLE "merchants" FROM "app";
