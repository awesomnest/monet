-- EPIC-004: unreadable photos and receipts uploaded without a paying account (plan decisions 54 to 56).

-- A photo without a readable eKasa QR code has no receipt yet. Its file name lives in this Inbox item.
ALTER TYPE "InboxItemType" ADD VALUE 'UNREADABLE_QR';

-- A CHILD uploads a receipt without choosing an account. An adult picks it later from the Inbox.
ALTER TABLE "receipts" ALTER COLUMN "account_id" DROP NOT NULL;

-- No account means no transaction: the transaction is created when the account is set (decision 56).
-- The rule is checked by the application and kept visible here as a constraint on the receipt side:
-- a receipt without an account cannot be PROCESSED.
ALTER TABLE "receipts"
  ADD CONSTRAINT "receipts_processed_has_account"
    CHECK ("account_id" IS NOT NULL OR "status" NOT IN ('PROCESSED'));
