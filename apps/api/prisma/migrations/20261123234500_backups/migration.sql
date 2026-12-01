CREATE TYPE "BackupKind" AS ENUM ('DAILY', 'MANUAL', 'UPGRADE');
CREATE TYPE "BackupStatus" AS ENUM ('DISABLED', 'PENDING', 'VERIFIED', 'FAILED');

CREATE TABLE "backups" (
  "id" VARCHAR(64) NOT NULL,
  "kind" "BackupKind" NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  "completed_at" TIMESTAMPTZ(3),
  "status" "BackupStatus" NOT NULL DEFAULT 'PENDING',
  "checksum" VARCHAR(64),
  "size_bytes" BIGINT,
  "error" VARCHAR(64),
  "cloud_status" "BackupStatus" NOT NULL DEFAULT 'DISABLED',
  "cloud_uploaded_at" TIMESTAMPTZ(3),
  "cloud_error" VARCHAR(64),
  "restore_status" "BackupStatus",
  "restore_request_id" UUID,
  "restored_at" TIMESTAMPTZ(3),
  "restore_error" VARCHAR(64),
  CONSTRAINT "backups_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "backups_created_at_idx" ON "backups" ("created_at");
