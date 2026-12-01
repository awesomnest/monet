-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('BANK', 'CASH', 'SAVINGS', 'INVESTMENT', 'LOAN');

-- CreateEnum
CREATE TYPE "Currency" AS ENUM ('EUR', 'USD', 'CZK', 'PLN', 'HUF');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('INCOME', 'EXPENSE', 'TRANSFER');

-- CreateEnum
CREATE TYPE "ConversionMode" AS ENUM ('ECB', 'BANK', 'MANUAL');

-- CreateTable
CREATE TABLE "accounts" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "type" "AccountType" NOT NULL,
    "currency" "Currency" NOT NULL,
    "opening_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "opening_date" DATE NOT NULL,
    "owner_person_id" UUID,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL,
    "name_sk" VARCHAR(100) NOT NULL,
    "name_en" VARCHAR(100) NOT NULL,
    "parent_id" UUID,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transactions" (
    "id" UUID NOT NULL,
    "type" "TransactionType" NOT NULL,
    "account_id" UUID NOT NULL,
    "to_account_id" UUID,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" "Currency" NOT NULL,
    "exchange_rate" DECIMAL(18,8),
    "conversion_mode" "ConversionMode",
    "amount_eur" DECIMAL(14,2) NOT NULL,
    "account_amount" DECIMAL(14,2) NOT NULL,
    "to_amount" DECIMAL(14,2),
    "occurred_on" DATE NOT NULL,
    "description" VARCHAR(500),
    "category_id" UUID,
    "beneficiary_id" UUID,
    "created_by" UUID NOT NULL,
    "idempotency_key" VARCHAR(100),
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "categories_parent_id_idx" ON "categories"("parent_id");

-- CreateIndex
CREATE INDEX "transactions_account_id_occurred_on_idx" ON "transactions"("account_id", "occurred_on");

-- CreateIndex
CREATE INDEX "transactions_to_account_id_occurred_on_idx" ON "transactions"("to_account_id", "occurred_on");

-- CreateIndex
CREATE INDEX "transactions_occurred_on_idx" ON "transactions"("occurred_on");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_created_by_idempotency_key_key" ON "transactions"("created_by", "idempotency_key");

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_owner_person_id_fkey" FOREIGN KEY ("owner_person_id") REFERENCES "persons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_to_account_id_fkey" FOREIGN KEY ("to_account_id") REFERENCES "accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_beneficiary_id_fkey" FOREIGN KEY ("beneficiary_id") REFERENCES "persons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Money rules enforced by the database (plan section 9), so no bug in the API can
-- store an inconsistent transaction.
-- ---------------------------------------------------------------------------
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_amounts_positive"
    CHECK ("amount" > 0 AND "account_amount" > 0 AND "amount_eur" > 0 AND ("to_amount" IS NULL OR "to_amount" > 0)),
  ADD CONSTRAINT "transactions_transfer_shape"
    CHECK (
      ("type" = 'TRANSFER' AND "to_account_id" IS NOT NULL AND "to_amount" IS NOT NULL AND "to_account_id" <> "account_id"
         AND "category_id" IS NULL AND "beneficiary_id" IS NULL)
      OR
      ("type" <> 'TRANSFER' AND "to_account_id" IS NULL AND "to_amount" IS NULL)
    ),
  ADD CONSTRAINT "transactions_rate_positive"
    CHECK ("exchange_rate" IS NULL OR "exchange_rate" > 0);

ALTER TABLE "accounts"
  ADD CONSTRAINT "accounts_owner_name_not_blank" CHECK (length(btrim("name")) > 0);

-- Soft-deleted transactions are never removed. `app` may update them (set deleted_at) but
-- may not delete rows, so history cannot disappear through the API role.
REVOKE DELETE, TRUNCATE ON TABLE "transactions" FROM "app";
REVOKE DELETE, TRUNCATE ON TABLE "accounts" FROM "app";

-- ---------------------------------------------------------------------------
-- Seed: starter category tree (plan section 27). User data, so it may be renamed or deleted.
-- Fixed ids make the seed idempotent for tests and documentation.
-- ---------------------------------------------------------------------------
INSERT INTO "categories" ("id", "name_sk", "name_en", "parent_id", "sort_order", "updated_at") VALUES
  ('0192a000-0000-7000-8000-000000000001', 'Potraviny',  'Groceries',     NULL, 1, now()),
  ('0192a000-0000-7000-8000-000000000002', 'Bývanie',    'Housing',       NULL, 2, now()),
  ('0192a000-0000-7000-8000-000000000003', 'Doprava',    'Transport',     NULL, 3, now()),
  ('0192a000-0000-7000-8000-000000000004', 'Zdravie',    'Health',        NULL, 4, now()),
  ('0192a000-0000-7000-8000-000000000005', 'Zábava',     'Entertainment', NULL, 5, now()),
  ('0192a000-0000-7000-8000-000000000006', 'Oblečenie',  'Clothing',      NULL, 6, now()),
  ('0192a000-0000-7000-8000-000000000007', 'Deti',       'Children',      NULL, 7, now()),
  ('0192a000-0000-7000-8000-000000000008', 'Dary',       'Gifts',         NULL, 8, now()),
  ('0192a000-0000-7000-8000-000000000009', 'Ostatné',    'Other',         NULL, 9, now()),
  ('0192a000-0000-7000-8000-000000000011', 'Ovocie',     'Fruit',         '0192a000-0000-7000-8000-000000000001', 1, now()),
  ('0192a000-0000-7000-8000-000000000012', 'Zelenina',   'Vegetables',    '0192a000-0000-7000-8000-000000000001', 2, now()),
  ('0192a000-0000-7000-8000-000000000013', 'Mäso',       'Meat',          '0192a000-0000-7000-8000-000000000001', 3, now())
ON CONFLICT ("id") DO NOTHING;
