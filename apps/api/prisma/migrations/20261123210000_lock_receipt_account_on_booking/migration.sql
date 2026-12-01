-- Serialize booking against changes to a receipt's paying account. The lock
-- also covers a receipt whose account is set at the time of the insert.
CREATE OR REPLACE FUNCTION "transactions_receipt_has_account"() RETURNS trigger AS $$
DECLARE
  linked_account uuid;
BEGIN
  IF NEW."receipt_id" IS NOT NULL THEN
    SELECT "account_id" INTO linked_account
      FROM "receipts" WHERE "id" = NEW."receipt_id" FOR SHARE;
    IF FOUND AND linked_account IS NULL THEN
      RAISE EXCEPTION 'transaction references a receipt without an account' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
