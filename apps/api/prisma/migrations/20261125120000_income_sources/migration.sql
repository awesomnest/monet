CREATE TYPE "IncomeSourceKind" AS ENUM ('SALARY', 'RENTAL', 'INTEREST', 'DIVIDEND', 'FREELANCE', 'OTHER');

CREATE TABLE income_sources (
  id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  label varchar(100) NOT NULL CHECK (length(btrim(label)) > 0),
  kind "IncomeSourceKind" NOT NULL,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(3) NOT NULL,
  PRIMARY KEY (id)
);

CREATE UNIQUE INDEX income_sources_account_id_id_key ON income_sources(account_id, id);

ALTER TABLE transactions
  ADD COLUMN income_source_id uuid,
  ADD CONSTRAINT transaction_income_source_type CHECK (income_source_id IS NULL OR type = 'INCOME'),
  ADD CONSTRAINT transactions_account_id_income_source_id_fkey
    FOREIGN KEY (account_id, income_source_id) REFERENCES income_sources(account_id, id) ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE transaction_templates
  ADD COLUMN income_source_id uuid,
  ADD CONSTRAINT template_income_source_type CHECK (income_source_id IS NULL OR type = 'INCOME'),
  ADD CONSTRAINT transaction_templates_account_id_income_source_id_fkey
    FOREIGN KEY (account_id, income_source_id) REFERENCES income_sources(account_id, id) ON DELETE RESTRICT ON UPDATE NO ACTION;
