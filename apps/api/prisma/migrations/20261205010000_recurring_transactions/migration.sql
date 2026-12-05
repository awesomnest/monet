-- AlterEnum
ALTER TYPE "InboxItemType" ADD VALUE 'RECURRING_DUE';

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'BILL_DUE';

-- CreateEnum
CREATE TYPE "RecurringFrequency" AS ENUM ('WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY');

-- CreateEnum
CREATE TYPE "RecurringBookingMode" AS ENUM ('APPROVE_IN_INBOX', 'AUTO_BOOK');

-- CreateEnum
CREATE TYPE "RecurringOccurrenceStatus" AS ENUM ('PENDING', 'BOOKED', 'SKIPPED');

-- AlterTable
ALTER TABLE "notification_preferences" ADD COLUMN "bill_reminders" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "recurring_rules" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "frequency" "RecurringFrequency" NOT NULL,
    "interval" INTEGER NOT NULL DEFAULT 1,
    "day_of_month" INTEGER,
    "day_of_week" INTEGER,
    "next_run_on" DATE NOT NULL,
    "end_on" DATE,
    "reminder_days_before" INTEGER NOT NULL DEFAULT 3,
    "booking_mode" "RecurringBookingMode" NOT NULL DEFAULT 'APPROVE_IN_INBOX',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "type" "TransactionType" NOT NULL,
    "account_id" UUID NOT NULL,
    "to_account_id" UUID,
    "loan_account_id" UUID,
    "template_id" UUID,
    "amount" DECIMAL(14,2) NOT NULL,
    "principal_amount" DECIMAL(14,2),
    "interest_amount" DECIMAL(14,2),
    "currency" "Currency" NOT NULL,
    "category_id" UUID,
    "income_source_id" UUID,
    "payment_instrument_id" UUID,
    "payer_person_id" UUID,
    "beneficiary_id" UUID,
    "description" VARCHAR(500),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "recurring_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recurring_occurrences" (
    "id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "due_on" DATE NOT NULL,
    "status" "RecurringOccurrenceStatus" NOT NULL DEFAULT 'PENDING',
    "amount" DECIMAL(14,2) NOT NULL,
    "transaction_id" UUID,
    "loan_payment_group_id" UUID,
    "inbox_item_id" UUID,
    "processed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recurring_occurrences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recurring_rules_is_active_next_run_on_idx" ON "recurring_rules"("is_active", "next_run_on");

-- CreateIndex
CREATE INDEX "recurring_rules_account_id_idx" ON "recurring_rules"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "recurring_occurrences_rule_id_due_on_key" ON "recurring_occurrences"("rule_id", "due_on");

-- CreateIndex
CREATE INDEX "recurring_occurrences_status_due_on_idx" ON "recurring_occurrences"("status", "due_on");

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_to_account_id_fkey" FOREIGN KEY ("to_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_loan_account_id_fkey" FOREIGN KEY ("loan_account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "transaction_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_income_source_id_fkey" FOREIGN KEY ("income_source_id") REFERENCES "income_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_payment_instrument_id_fkey" FOREIGN KEY ("payment_instrument_id") REFERENCES "payment_instruments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_payer_person_id_fkey" FOREIGN KEY ("payer_person_id") REFERENCES "persons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_beneficiary_id_fkey" FOREIGN KEY ("beneficiary_id") REFERENCES "persons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_occurrences" ADD CONSTRAINT "recurring_occurrences_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "recurring_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
