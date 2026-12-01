CREATE TABLE transaction_templates (
  id uuid PRIMARY KEY,
  name varchar(100) NOT NULL,
  type "TransactionType" NOT NULL CHECK (type IN ('INCOME', 'EXPENSE')),
  account_id uuid NOT NULL REFERENCES accounts(id) ON UPDATE CASCADE,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL ON UPDATE CASCADE,
  beneficiary_id uuid REFERENCES persons(id) ON DELETE SET NULL ON UPDATE CASCADE,
  description varchar(500),
  CONSTRAINT transaction_templates_name_key UNIQUE (name)
);
