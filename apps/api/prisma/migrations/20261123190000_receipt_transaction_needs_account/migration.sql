-- EPIC-004 review (#169): no transaction may reference a receipt without a paying account, in any status.
-- The earlier CHECK only covered PROCESSED receipts. A CHECK cannot look across tables, so two triggers
-- guard both sides: a transaction pointing at an accountless receipt, and a receipt losing its account.

CREATE FUNCTION "transactions_receipt_has_account"() RETURNS trigger AS $$
BEGIN
  IF NEW."receipt_id" IS NOT NULL AND EXISTS (
    SELECT 1 FROM "receipts" WHERE "id" = NEW."receipt_id" AND "account_id" IS NULL
  ) THEN
    RAISE EXCEPTION 'transaction references a receipt without an account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "transactions_receipt_has_account"
  BEFORE INSERT OR UPDATE OF "receipt_id" ON "transactions"
  FOR EACH ROW EXECUTE FUNCTION "transactions_receipt_has_account"();

CREATE FUNCTION "receipts_keep_account_while_booked"() RETURNS trigger AS $$
BEGIN
  IF NEW."account_id" IS NULL AND EXISTS (
    SELECT 1 FROM "transactions" WHERE "receipt_id" = NEW."id"
  ) THEN
    RAISE EXCEPTION 'receipt with a transaction needs an account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "receipts_keep_account_while_booked"
  BEFORE UPDATE OF "account_id" ON "receipts"
  FOR EACH ROW EXECUTE FUNCTION "receipts_keep_account_while_booked"();
