ALTER TABLE accounts ADD COLUMN default_affects_balance boolean NOT NULL DEFAULT true;
ALTER TABLE transactions ADD COLUMN affects_balance boolean NOT NULL DEFAULT true;
ALTER TABLE receipts ADD COLUMN affects_balance boolean;
ALTER TABLE receipt_import_batches ADD COLUMN affects_balance boolean;

CREATE TABLE balance_adjustments (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON UPDATE CASCADE,
  occurred_on date NOT NULL,
  bank_balance numeric(14, 2) NOT NULL,
  ledger_balance numeric(40, 2) NOT NULL,
  amount numeric(40, 2) NOT NULL CHECK (amount <> 0 AND amount = bank_balance - ledger_balance),
  created_by uuid NOT NULL REFERENCES users(id) ON UPDATE CASCADE,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX balance_adjustments_account_id_occurred_on_idx ON balance_adjustments(account_id, occurred_on);
REVOKE UPDATE, DELETE ON balance_adjustments FROM app;
