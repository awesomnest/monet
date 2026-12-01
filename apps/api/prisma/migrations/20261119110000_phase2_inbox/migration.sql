-- CreateEnum
CREATE TYPE "InboxItemStatus" AS ENUM ('OPEN', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "InboxItemType" AS ENUM ('UNKNOWN_PRODUCT', 'UNKNOWN_CATEGORY', 'FAILED_IMPORT', 'AI_SUGGESTION', 'POSSIBLE_DUPLICATE', 'PRICE_WARNING', 'RECEIPT_TOTAL_MISMATCH', 'ACCOUNT_REQUIRED');

-- CreateTable
CREATE TABLE "inbox_items" (
    "id" UUID NOT NULL,
    "type" "InboxItemType" NOT NULL,
    "status" "InboxItemStatus" NOT NULL DEFAULT 'OPEN',
    "entity_type" VARCHAR(50) NOT NULL,
    "entity_id" UUID NOT NULL,
    "payload" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_by" UUID,

    CONSTRAINT "inbox_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "inbox_items_status_type_idx" ON "inbox_items"("status", "type");

-- CreateIndex
CREATE INDEX "inbox_items_entity_id_idx" ON "inbox_items"("entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "inbox_items_type_entity_id_key" ON "inbox_items"("type", "entity_id");

-- AddForeignKey
ALTER TABLE "inbox_items" ADD CONSTRAINT "inbox_items_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
