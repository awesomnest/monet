-- CreateEnum
CREATE TYPE "BudgetCadence" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY');

-- Drop legacy single-month constraint and unique index
ALTER TABLE "category_budgets" DROP CONSTRAINT "category_budgets_month_start";
DROP INDEX "category_budgets_active_month_category_key";

-- Evolve category_budgets for multi-cadence, recurring schedules, and optional overall household scope
ALTER TABLE "category_budgets" RENAME COLUMN "month" TO "starts_on";
ALTER TABLE "category_budgets"
  ADD COLUMN "ends_on" DATE,
  ADD COLUMN "cadence" "BudgetCadence" NOT NULL DEFAULT 'MONTHLY',
  ADD COLUMN "is_recurring" BOOLEAN NOT NULL DEFAULT false,
  ALTER COLUMN "category_id" DROP NOT NULL;

-- Backfill legacy one-month rows so they remain one-time monthly budgets
UPDATE "category_budgets"
SET "ends_on" = "starts_on"
WHERE "ends_on" IS NULL;

-- Integrity constraints
ALTER TABLE "category_budgets"
  ADD CONSTRAINT "category_budgets_date_order"
    CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on"),
  ADD CONSTRAINT "category_budgets_recurrence_bounds"
    CHECK ("is_recurring" = true OR "ends_on" = "starts_on"),
  ADD CONSTRAINT "category_budgets_starts_on_aligned"
    CHECK (
      ("cadence" = 'DAILY')
      OR ("cadence" = 'WEEKLY' AND EXTRACT(ISODOW FROM "starts_on") = 1)
      OR ("cadence" = 'MONTHLY' AND EXTRACT(DAY FROM "starts_on") = 1)
      OR ("cadence" = 'YEARLY' AND EXTRACT(MONTH FROM "starts_on") = 1 AND EXTRACT(DAY FROM "starts_on") = 1)
    ),
  ADD CONSTRAINT "category_budgets_ends_on_aligned"
    CHECK (
      "ends_on" IS NULL
      OR ("cadence" = 'DAILY')
      OR ("cadence" = 'WEEKLY' AND EXTRACT(ISODOW FROM "ends_on") = 1)
      OR ("cadence" = 'MONTHLY' AND EXTRACT(DAY FROM "ends_on") = 1)
      OR ("cadence" = 'YEARLY' AND EXTRACT(MONTH FROM "ends_on") = 1 AND EXTRACT(DAY FROM "ends_on") = 1)
    );

-- Partial unique indexes preventing duplicate active one-time or recurring starts per scope & cadence
CREATE UNIQUE INDEX "category_budgets_active_cat_key"
  ON "category_budgets" ("cadence", "category_id", "is_recurring", "starts_on")
  WHERE "deleted_at" IS NULL AND "category_id" IS NOT NULL;

CREATE UNIQUE INDEX "category_budgets_active_overall_key"
  ON "category_budgets" ("cadence", "is_recurring", "starts_on")
  WHERE "deleted_at" IS NULL AND "category_id" IS NULL;

CREATE INDEX "category_budgets_cadence_starts_idx"
  ON "category_budgets" ("cadence", "starts_on")
  WHERE "deleted_at" IS NULL;
