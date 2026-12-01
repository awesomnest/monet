-- CreateEnum
CREATE TYPE "EventRecurrence" AS ENUM ('NONE', 'MONTHLY', 'YEARLY');

-- CreateEnum
CREATE TYPE "EventDateRule" AS ENUM ('FIXED_DATE', 'EASTER');

-- AlterTable
ALTER TABLE "events"
  ADD COLUMN "recurrence" "EventRecurrence" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "date_rule" "EventDateRule" NOT NULL DEFAULT 'FIXED_DATE',
  ADD COLUMN "recurrence_month" INTEGER,
  ADD COLUMN "recurrence_day" INTEGER,
  ADD COLUMN "easter_offset_days" INTEGER,
  ADD COLUMN "lead_days" INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN "series_id" UUID,
  ADD COLUMN "occurrence_year" INTEGER,
  ADD COLUMN "occurrence_month" INTEGER;

-- Constraints
ALTER TABLE "events"
  ADD CONSTRAINT "events_recurrence_month_check" CHECK ("recurrence_month" IS NULL OR ("recurrence_month" >= 1 AND "recurrence_month" <= 12)),
  ADD CONSTRAINT "events_recurrence_day_check" CHECK ("recurrence_day" IS NULL OR ("recurrence_day" >= 1 AND "recurrence_day" <= 31)),
  ADD CONSTRAINT "events_easter_offset_days_check" CHECK ("easter_offset_days" IS NULL OR ("easter_offset_days" >= -60 AND "easter_offset_days" <= 60)),
  ADD CONSTRAINT "events_lead_days_check" CHECK ("lead_days" >= 0 AND "lead_days" <= 180),
  ADD CONSTRAINT "events_occurrence_month_check" CHECK ("occurrence_month" IS NULL OR ("occurrence_month" >= 1 AND "occurrence_month" <= 12));

-- CreateIndex
CREATE INDEX "events_series_id_idx" ON "events"("series_id");

-- CreateIndex
CREATE INDEX "events_recurrence_idx" ON "events"("recurrence");
