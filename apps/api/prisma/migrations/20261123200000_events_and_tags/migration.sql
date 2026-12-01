CREATE TYPE "TagEntityType" AS ENUM ('TRANSACTION', 'RECEIPT_ITEM', 'EVENT');

CREATE TABLE "events" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(500),
    "budget" DECIMAL(14,2),
    "start_date" DATE,
    "end_date" DATE,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "events_budget_nonnegative" CHECK ("budget" >= 0),
    CONSTRAINT "events_dates_ordered" CHECK ("start_date" <= "end_date")
);

ALTER TABLE "transactions" ADD COLUMN "event_id" UUID,
    ADD CONSTRAINT "transactions_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "transactions_event_requires_no_receipt" CHECK ("event_id" IS NULL OR "receipt_id" IS NULL);
CREATE INDEX "transactions_event_id_idx" ON "transactions"("event_id");

ALTER TABLE "receipt_items" ADD COLUMN "event_id" UUID,
    ADD CONSTRAINT "receipt_items_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "receipt_items_event_id_idx" ON "receipt_items"("event_id");

CREATE TABLE "tags" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tags_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "tags_active_name_key" ON "tags" (lower("name")) WHERE "deleted_at" IS NULL;

CREATE TABLE "tag_assignments" (
    "tag_id" UUID NOT NULL,
    "entity_type" "TagEntityType" NOT NULL,
    "entity_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tag_assignments_pkey" PRIMARY KEY ("tag_id", "entity_type", "entity_id"),
    CONSTRAINT "tag_assignments_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "tags"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "tag_assignments_entity_type_entity_id_idx" ON "tag_assignments"("entity_type", "entity_id");

REVOKE DELETE, TRUNCATE ON TABLE "events", "tags" FROM "app";
