CREATE INDEX "refresh_tokens_expires_at_idx" ON "refresh_tokens"("expires_at");
CREATE INDEX "receipts_status_updated_at_idx" ON "receipts"("status", "updated_at");
