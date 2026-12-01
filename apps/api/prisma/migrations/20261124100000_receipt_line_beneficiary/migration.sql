ALTER TABLE receipt_items ADD COLUMN inherits_beneficiary boolean NOT NULL DEFAULT true;

-- Existing imports copied the receipt beneficiary. Keep line-specific assignments,
-- including any recorded overrides that now happen to equal the receipt value.
UPDATE receipt_items AS line SET inherits_beneficiary = false
FROM receipts AS receipt
WHERE line.receipt_id = receipt.id
  AND (line.beneficiary_id IS DISTINCT FROM receipt.beneficiary_id
    OR EXISTS (
      SELECT 1 FROM audit_logs AS audit
      WHERE audit.entity_type = 'receipt_item' AND audit.entity_id = line.id::text
        AND audit.action = 'receipt_item.update'
        AND audit.before->>'beneficiaryId' IS DISTINCT FROM audit.after->>'beneficiaryId'
    ));
