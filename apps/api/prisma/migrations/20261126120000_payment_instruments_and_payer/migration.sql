CREATE TYPE "PaymentInstrumentKind" AS ENUM ('DEBIT_CARD');

CREATE TABLE payment_instruments (
  id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  label varchar(100) NOT NULL CHECK (length(btrim(label)) > 0),
  kind "PaymentInstrumentKind" NOT NULL,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(3) NOT NULL,
  PRIMARY KEY (id)
);

CREATE UNIQUE INDEX payment_instruments_account_id_id_key ON payment_instruments(account_id, id);

CREATE TABLE payment_instrument_persons (
  payment_instrument_id uuid NOT NULL REFERENCES payment_instruments(id) ON DELETE CASCADE ON UPDATE CASCADE,
  person_id uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  PRIMARY KEY (payment_instrument_id, person_id)
);

CREATE INDEX payment_instrument_persons_person_id_idx ON payment_instrument_persons(person_id);

ALTER TABLE transactions
  ADD COLUMN payment_instrument_id uuid,
  ADD COLUMN payer_person_id uuid REFERENCES persons(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT transaction_payment_instrument_type CHECK (payment_instrument_id IS NULL OR type = 'EXPENSE'),
  ADD CONSTRAINT transaction_payer_type CHECK (payer_person_id IS NULL OR type = 'EXPENSE'),
  ADD CONSTRAINT transactions_account_id_payment_instrument_id_fkey
    FOREIGN KEY (account_id, payment_instrument_id) REFERENCES payment_instruments(account_id, id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE transaction_templates
  ADD COLUMN payment_instrument_id uuid,
  ADD COLUMN payer_person_id uuid REFERENCES persons(id) ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT template_payment_instrument_type CHECK (payment_instrument_id IS NULL OR type = 'EXPENSE'),
  ADD CONSTRAINT template_payer_type CHECK (payer_person_id IS NULL OR type = 'EXPENSE'),
  ADD CONSTRAINT transaction_templates_account_id_payment_instrument_id_fkey
    FOREIGN KEY (account_id, payment_instrument_id) REFERENCES payment_instruments(account_id, id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE receipts
  ADD COLUMN payment_instrument_id uuid,
  ADD COLUMN payer_person_id uuid REFERENCES persons(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT receipt_payment_instrument_requires_account CHECK (payment_instrument_id IS NULL OR account_id IS NOT NULL),
  ADD CONSTRAINT receipts_account_id_payment_instrument_id_fkey
    FOREIGN KEY (account_id, payment_instrument_id) REFERENCES payment_instruments(account_id, id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE receipt_import_batches
  ADD COLUMN payment_instrument_id uuid,
  ADD COLUMN payer_person_id uuid REFERENCES persons(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT receipt_batch_payment_instrument_requires_account CHECK (payment_instrument_id IS NULL OR account_id IS NOT NULL),
  ADD CONSTRAINT receipt_import_batches_account_id_payment_instrument_id_fkey
    FOREIGN KEY (account_id, payment_instrument_id) REFERENCES payment_instruments(account_id, id) ON DELETE RESTRICT ON UPDATE NO ACTION;
