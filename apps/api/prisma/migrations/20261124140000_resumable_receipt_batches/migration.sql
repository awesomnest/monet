ALTER TABLE receipt_import_batches
  ALTER COLUMN account_id DROP NOT NULL,
  ADD COLUMN submission_key uuid,
  ADD COLUMN expected_count integer CHECK (expected_count BETWEEN 1 AND 2000),
  ADD COLUMN submitted_at timestamptz(3),
  ADD CONSTRAINT receipt_import_batch_draft CHECK ((expected_count IS NULL) = (submission_key IS NULL));

CREATE UNIQUE INDEX receipt_import_batches_imported_by_submission_key_key
  ON receipt_import_batches (imported_by, submission_key);

ALTER TABLE receipt_import_batch_items
  ADD COLUMN original_receipt_id uuid,
  ADD COLUMN duplicate_of_position integer;
