BEGIN;

-- Keep the elevated trigger functions in the migration schema, even when called by app.
SELECT set_config('search_path', format('%I, pg_temp', current_schema()), true);

CREATE TABLE "service_food_feed_clock" (
    "id" BOOLEAN PRIMARY KEY DEFAULT true CHECK ("id"),
    "generation" BIGINT NOT NULL DEFAULT 0
);
INSERT INTO "service_food_feed_clock" DEFAULT VALUES;

CREATE TABLE "service_food_feed_dirty" (
    "transaction_id" BIGINT NOT NULL,
    "source" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    PRIMARY KEY ("transaction_id", "source", "source_id")
);

CREATE TABLE "service_food_feed_events" (
    "position" BIGSERIAL PRIMARY KEY,
    "feed" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "written_at" TIMESTAMPTZ(3) NOT NULL,
    "payload" JSONB
);
CREATE INDEX "service_food_feed_events_feed_position_idx"
    ON "service_food_feed_events" ("feed", "position");
CREATE INDEX "service_food_feed_events_feed_entity_id_position_idx"
    ON "service_food_feed_events" ("feed", "entity_id", "position" DESC);
CREATE INDEX "products_category_id_idx" ON "products" ("category_id");
CREATE INDEX "products_brand_id_idx" ON "products" ("brand_id");
CREATE INDEX "receipts_merchant_id_idx" ON "receipts" ("merchant_id");
CREATE INDEX "promotional_offers_merchant_id_idx" ON "promotional_offers" ("merchant_id");

-- Enqueue source keys. Expanding dependencies at commit after taking the clock
-- lock lets a concurrent writer see changes from the preceding committed writer.
CREATE FUNCTION food_feed_queue_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE
    source_name TEXT := coalesce(TG_ARGV[1], TG_TABLE_NAME);
    old_key UUID;
    new_key UUID;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        CASE TG_ARGV[0]
            WHEN 'product_id' THEN old_key := OLD.product_id;
            WHEN 'category_id' THEN old_key := OLD.category_id;
            ELSE old_key := OLD.id;
        END CASE;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        CASE TG_ARGV[0]
            WHEN 'product_id' THEN new_key := NEW.product_id;
            WHEN 'category_id' THEN new_key := NEW.category_id;
            ELSE new_key := NEW.id;
        END CASE;
    END IF;

    INSERT INTO service_food_feed_dirty (transaction_id, source, source_id)
    SELECT txid_current(), source_name, key
    FROM (VALUES (old_key), (new_key)) keys(key)
    WHERE key IS NOT NULL
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END;
$$;

CREATE FUNCTION food_feed_flush_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
DECLARE
    transaction_key BIGINT := NEW.transaction_id;
    changed_at TIMESTAMPTZ(3);
BEGIN
    -- One of the deferred events flushes all coalesced keys. The rest are no-ops.
    IF NOT EXISTS (SELECT 1 FROM service_food_feed_dirty WHERE transaction_id = transaction_key) THEN
        RETURN NULL;
    END IF;

    -- Serialize journal producers through commit. A sequence alone could allocate
    -- an earlier position to a transaction that becomes visible after a later one.
    -- Updating even for a no-op forces stale repeatable-read writers to retry.
    UPDATE service_food_feed_clock SET generation = generation + 1 WHERE id;
    changed_at := clock_timestamp();

    WITH dirty AS (
        DELETE FROM service_food_feed_dirty WHERE transaction_id = transaction_key
        RETURNING source, source_id
    ), catalogue AS (
        SELECT source_id AS id FROM dirty WHERE source IN ('products', 'product_variants', 'item_mappings')
        UNION
        SELECT p.id FROM products p JOIN dirty d ON d.source_id = p.brand_id WHERE d.source = 'brands'
        UNION
        SELECT p.id FROM products p JOIN dirty d ON d.source_id = p.category_id
        WHERE d.source IN ('categories', 'service_food_categories')
    ), classified_products AS (
        SELECT source_id AS id FROM dirty WHERE source IN ('products', 'product_variants')
        UNION
        SELECT p.id FROM products p JOIN dirty d ON d.source_id = p.category_id
        WHERE d.source IN ('categories', 'service_food_categories')
    ), purchases AS (
        SELECT source_id AS id FROM dirty WHERE source IN ('receipt_items', 'receipt_item_corrections')
        UNION
        SELECT i.id FROM receipt_items i JOIN dirty d ON d.source_id = i.receipt_id WHERE d.source = 'receipts'
        UNION
        SELECT i.id FROM receipt_items i JOIN classified_products p ON p.id = i.product_id
        UNION
        SELECT i.id FROM receipt_items i JOIN receipts r ON r.id = i.receipt_id
        JOIN dirty d ON d.source_id = r.merchant_id WHERE d.source = 'merchants'
    ), offers AS (
        SELECT source_id AS id FROM dirty WHERE source = 'promotional_offers'
        UNION
        SELECT o.id FROM promotional_offers o JOIN classified_products p ON p.id = o.product_id
        UNION
        SELECT o.id FROM promotional_offers o JOIN dirty d ON d.source_id = o.merchant_id WHERE d.source = 'merchants'
    ), projected AS MATERIALIZED (
        SELECT 'catalogue' AS feed, id, food_catalogue_projection(id) AS payload FROM catalogue
        UNION ALL
        SELECT 'purchases', id, food_purchases_projection(id) FROM purchases
        UNION ALL
        SELECT 'offers', id, food_offers_projection(id) FROM offers
    )
    INSERT INTO service_food_feed_events (feed, entity_id, version, written_at, payload)
    SELECT p.feed, p.id, coalesce(previous.version, 0) + 1,
           greatest(changed_at, previous.written_at + interval '1 millisecond'), p.payload
    FROM projected p
    LEFT JOIN LATERAL (
        SELECT event.version, event.written_at, event.payload FROM service_food_feed_events event
        WHERE event.feed = p.feed AND event.entity_id = p.id
        ORDER BY event.position DESC LIMIT 1
    ) previous ON true
    WHERE p.payload IS DISTINCT FROM previous.payload
       OR (p.feed = 'purchases' AND p.payload IS NOT NULL AND EXISTS (
           SELECT 1 FROM dirty WHERE source = 'receipt_item_corrections' AND source_id = p.id
       ))
    ORDER BY p.feed, p.id;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER service_food_feed_flush
AFTER INSERT ON service_food_feed_dirty DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION food_feed_flush_source();

CREATE TRIGGER service_food_feed_products
AFTER INSERT OR UPDATE OF id, name, brand_id, category_id, default_unit, is_active OR DELETE ON products
FOR EACH ROW EXECUTE FUNCTION food_feed_queue_source('id');

CREATE TRIGGER service_food_feed_variants
AFTER INSERT OR UPDATE OF id, product_id, name, size_amount, size_unit OR DELETE ON product_variants
FOR EACH ROW EXECUTE FUNCTION food_feed_queue_source('product_id');

CREATE TRIGGER service_food_feed_mappings
AFTER INSERT OR UPDATE OF id, product_id, product_variant_id OR DELETE ON item_mappings
FOR EACH ROW EXECUTE FUNCTION food_feed_queue_source('product_id');

CREATE TRIGGER service_food_feed_brands
AFTER INSERT OR UPDATE OF id, name OR DELETE ON brands
FOR EACH ROW EXECUTE FUNCTION food_feed_queue_source('id');

CREATE TRIGGER service_food_feed_categories
AFTER INSERT OR UPDATE OF id, name_en, name_sk, deleted_at OR DELETE ON categories
FOR EACH ROW EXECUTE FUNCTION food_feed_queue_source('id');

CREATE TRIGGER service_food_feed_classification
AFTER INSERT OR UPDATE OF category_id OR DELETE ON service_food_categories
FOR EACH ROW EXECUTE FUNCTION food_feed_queue_source('category_id');

CREATE TRIGGER service_food_feed_receipt_items
AFTER INSERT OR UPDATE OF id, receipt_id, kind, quantity, normalized_unit, product_id, product_variant_id OR DELETE ON receipt_items
FOR EACH ROW EXECUTE FUNCTION food_feed_queue_source('id');

-- A corrected price can leave the public purchase fields unchanged. Advance
-- that line's version without adding its price fields to the purchase journal.
CREATE TRIGGER service_food_feed_receipt_item_corrections
AFTER UPDATE OF reviewed_total_price, total_price, unit_price, normalized_unit_price ON receipt_items
FOR EACH ROW WHEN (
    ROW(OLD.reviewed_total_price, OLD.total_price, OLD.unit_price, OLD.normalized_unit_price)
    IS DISTINCT FROM
    ROW(NEW.reviewed_total_price, NEW.total_price, NEW.unit_price, NEW.normalized_unit_price)
) EXECUTE FUNCTION food_feed_queue_source('id', 'receipt_item_corrections');

CREATE TRIGGER service_food_feed_receipts
AFTER INSERT OR UPDATE OF id, status, merchant_id, occurred_on OR DELETE ON receipts
FOR EACH ROW EXECUTE FUNCTION food_feed_queue_source('id');

CREATE TRIGGER service_food_feed_merchants
AFTER INSERT OR UPDATE OF id, name, ico OR DELETE ON merchants
FOR EACH ROW EXECUTE FUNCTION food_feed_queue_source('id');

CREATE TRIGGER service_food_feed_offers
AFTER INSERT OR UPDATE OF id, product_id, product_variant_id, merchant_id, unit, quantity, size_amount, size_unit,
    promo_price, valid_from, valid_to, loyalty_program OR DELETE ON promotional_offers
FOR EACH ROW EXECUTE FUNCTION food_feed_queue_source('id');

-- Backfill only data that already meets the explicit classification rule.
INSERT INTO service_food_feed_events (feed, entity_id, version, written_at, payload)
SELECT feed, id, 1, statement_timestamp(), payload
FROM (
    SELECT 'catalogue' AS feed, id, payload FROM service_food_catalogue
    UNION ALL SELECT 'purchases', id, payload FROM service_food_purchases
    UNION ALL SELECT 'offers', id, payload FROM service_food_offers
) snapshot
ORDER BY feed, id;

-- The runtime role also performs database backups and needs read access.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
    ON service_food_feed_clock, service_food_feed_dirty, service_food_feed_events FROM app;
REVOKE USAGE, UPDATE ON SEQUENCE service_food_feed_events_position_seq FROM app;
REVOKE ALL ON FUNCTION food_feed_queue_source(), food_feed_flush_source() FROM PUBLIC;

COMMIT;
