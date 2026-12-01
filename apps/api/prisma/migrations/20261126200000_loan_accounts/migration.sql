-- MVP3 Slice 2: optional loan metadata on LOAN accounts and loan_payment_group_id on transactions.
ALTER TABLE "accounts"
  ADD COLUMN "lender_name" VARCHAR(100),
  ADD COLUMN "original_principal" DECIMAL(14, 2),
  ADD COLUMN "interest_rate_pct" DECIMAL(6, 4),
  ADD COLUMN "maturity_date" DATE,
  ADD COLUMN "monthly_payment" DECIMAL(14, 2);

ALTER TABLE "accounts"
  ADD CONSTRAINT "accounts_loan_terms_only_on_loan_chk"
    CHECK (
      ("lender_name" IS NULL
        AND "original_principal" IS NULL
        AND "interest_rate_pct" IS NULL
        AND "maturity_date" IS NULL
        AND "monthly_payment" IS NULL)
      OR "type" = 'LOAN'
    ),
  ADD CONSTRAINT "accounts_loan_original_principal_pos_chk"
    CHECK ("original_principal" IS NULL OR "original_principal" > 0),
  ADD CONSTRAINT "accounts_loan_interest_rate_range_chk"
    CHECK ("interest_rate_pct" IS NULL OR ("interest_rate_pct" >= 0 AND "interest_rate_pct" <= 100)),
  ADD CONSTRAINT "accounts_loan_monthly_payment_pos_chk"
    CHECK ("monthly_payment" IS NULL OR "monthly_payment" > 0);

ALTER TABLE "transactions"
  ADD COLUMN "loan_payment_group_id" UUID;

CREATE INDEX "transactions_loan_payment_group_id_idx"
  ON "transactions" ("loan_payment_group_id");
