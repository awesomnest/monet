-- CreateEnum
CREATE TYPE "TransactionRuleField" AS ENUM ('COUNTERPARTY', 'DESCRIPTION', 'IBAN');

-- CreateEnum
CREATE TYPE "TransactionRuleMatchMode" AS ENUM ('CONTAINS', 'EXACT', 'REGEX');

-- CreateTable
CREATE TABLE "transaction_rules" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "account_id" UUID,
    "transaction_type" "TransactionType",
    "field" "TransactionRuleField" NOT NULL,
    "match_mode" "TransactionRuleMatchMode" NOT NULL DEFAULT 'CONTAINS',
    "pattern" VARCHAR(200) NOT NULL,
    "category_id" UUID,
    "income_source_id" UUID,
    "beneficiary_id" UUID,
    "event_id" UUID,
    "clean_description" VARCHAR(500),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "transaction_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "transaction_rules_is_active_priority_idx" ON "transaction_rules"("is_active", "priority");

-- CreateIndex
CREATE INDEX "transaction_rules_account_id_idx" ON "transaction_rules"("account_id");

-- AddForeignKey
ALTER TABLE "transaction_rules" ADD CONSTRAINT "transaction_rules_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_rules" ADD CONSTRAINT "transaction_rules_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_rules" ADD CONSTRAINT "transaction_rules_income_source_id_fkey" FOREIGN KEY ("income_source_id") REFERENCES "income_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_rules" ADD CONSTRAINT "transaction_rules_beneficiary_id_fkey" FOREIGN KEY ("beneficiary_id") REFERENCES "persons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_rules" ADD CONSTRAINT "transaction_rules_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_rules" ADD CONSTRAINT "transaction_rules_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
