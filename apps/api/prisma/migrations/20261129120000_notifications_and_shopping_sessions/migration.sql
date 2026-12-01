-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM (
  'BUDGET_WARNING',
  'BUDGET_EXCEEDED',
  'PRICE_ALERT',
  'LEAFLET_DEAL',
  'BACKUP_FAILURE',
  'RECEIPT_ATTENTION',
  'SHOPPING_REQUEST',
  'SYSTEM_TEST'
);

-- CreateTable
CREATE TABLE "push_subscriptions" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "endpoint" VARCHAR(1000) NOT NULL,
  "p256dh" VARCHAR(255) NOT NULL,
  "auth" VARCHAR(255) NOT NULL,
  "device_label" VARCHAR(120),
  "failure_count" INTEGER NOT NULL DEFAULT 0,
  "last_used_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
  "user_id" UUID NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "privacy_mode" BOOLEAN NOT NULL DEFAULT true,
  "budget_warning" BOOLEAN NOT NULL DEFAULT true,
  "budget_exceeded" BOOLEAN NOT NULL DEFAULT true,
  "price_alerts" BOOLEAN NOT NULL DEFAULT true,
  "leaflet_deals" BOOLEAN NOT NULL DEFAULT true,
  "backup_failures" BOOLEAN NOT NULL DEFAULT true,
  "receipt_inbox" BOOLEAN NOT NULL DEFAULT true,
  "shopping_at_shop" BOOLEAN NOT NULL DEFAULT true,
  "quiet_hours_start" VARCHAR(5),
  "quiet_hours_end" VARCHAR(5),
  "updated_at" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "notification_items" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "kind" "NotificationKind" NOT NULL,
  "title" VARCHAR(160) NOT NULL,
  "body" VARCHAR(400) NOT NULL,
  "url" VARCHAR(300) NOT NULL,
  "dedupe_key" VARCHAR(200),
  "read_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "notification_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shopping_sessions" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "list_id" UUID NOT NULL,
  "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "ended_at" TIMESTAMPTZ(3),

  CONSTRAINT "shopping_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "push_subscriptions_endpoint_key" ON "push_subscriptions"("endpoint");
CREATE INDEX "push_subscriptions_user_id_idx" ON "push_subscriptions"("user_id");
CREATE UNIQUE INDEX "notification_items_user_id_dedupe_key_key" ON "notification_items"("user_id", "dedupe_key");
CREATE INDEX "notification_items_user_id_read_at_created_at_idx" ON "notification_items"("user_id", "read_at", "created_at");
CREATE INDEX "shopping_sessions_list_id_ended_at_expires_at_idx" ON "shopping_sessions"("list_id", "ended_at", "expires_at");
CREATE INDEX "shopping_sessions_user_id_ended_at_expires_at_idx" ON "shopping_sessions"("user_id", "ended_at", "expires_at");

-- AddForeignKey
ALTER TABLE "push_subscriptions"
  ADD CONSTRAINT "push_subscriptions_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "notification_preferences"
  ADD CONSTRAINT "notification_preferences_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "notification_items"
  ADD CONSTRAINT "notification_items_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "shopping_sessions"
  ADD CONSTRAINT "shopping_sessions_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "shopping_sessions"
  ADD CONSTRAINT "shopping_sessions_list_id_fkey"
  FOREIGN KEY ("list_id") REFERENCES "shopping_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE;
