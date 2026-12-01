ALTER TABLE "receipts"
  ADD COLUMN "confirmed_separate" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "receipts_separate_is_not_duplicate"
    CHECK (NOT "confirmed_separate" OR "status" <> 'DUPLICATE');

-- Only an explicit Inbox decision can promote a duplicate outside the canonical UID index.
DROP INDEX "receipts_uid_unique_not_duplicate";
CREATE UNIQUE INDEX "receipts_uid_unique_not_duplicate" ON "receipts" ("uid")
  WHERE "status" <> 'DUPLICATE' AND NOT "confirmed_separate";

ALTER TABLE "receipt_items" ADD COLUMN "reviewed_total_price" DECIMAL(14,2);
CREATE INDEX "receipt_items_product_id_idx" ON "receipt_items" ("product_id");

INSERT INTO "inbox_items" ("id", "type", "entity_type", "entity_id", "payload", "created_at")
SELECT gen_random_uuid(), 'POSSIBLE_DUPLICATE', 'RECEIPT', "id",
  jsonb_build_object('originalReceiptId', "duplicate_of_receipt_id"), "created_at"
FROM "receipts" WHERE "status" = 'DUPLICATE'
ON CONFLICT ("type", "entity_id") DO NOTHING;
