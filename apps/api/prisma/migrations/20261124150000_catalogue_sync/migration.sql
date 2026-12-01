CREATE TABLE catalogue_sync_entries (
  source_key varchar(120) PRIMARY KEY,
  kind varchar(12) NOT NULL,
  entity_id uuid NOT NULL,
  base jsonb NOT NULL,
  synced_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT catalogue_sync_entries_kind_entity_id_key UNIQUE (kind, entity_id)
);
