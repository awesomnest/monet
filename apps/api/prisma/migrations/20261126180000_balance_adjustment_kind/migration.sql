-- MVP3 Slice 1: distinguish market valuation adjustments on INVESTMENT accounts from balance reconciliations.
CREATE TYPE "BalanceAdjustmentKind" AS ENUM ('RECONCILIATION', 'VALUATION');

ALTER TABLE "balance_adjustments"
  ADD COLUMN "kind" "BalanceAdjustmentKind" NOT NULL DEFAULT 'RECONCILIATION';
