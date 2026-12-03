CREATE TABLE service_food_categories (
  category_id UUID NOT NULL,
  CONSTRAINT service_food_categories_pkey PRIMARY KEY (category_id),
  CONSTRAINT service_food_categories_category_id_fkey FOREIGN KEY (category_id)
    REFERENCES categories (id) ON DELETE CASCADE ON UPDATE CASCADE
);

-- Approval is a deployment operation performed by the database owner. The
-- runtime role needs to read the decisions but cannot grant itself access.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE service_food_categories FROM app;

CREATE INDEX item_mappings_product_id_idx ON item_mappings (product_id);

CREATE VIEW service_food_products AS
SELECT product.id, product.category_id
FROM products AS product
JOIN service_food_categories AS approved ON approved.category_id = product.category_id
JOIN categories AS category ON category.id = approved.category_id
WHERE product.is_active AND category.deleted_at IS NULL;

CREATE VIEW service_food_catalogue AS
SELECT product.id, jsonb_build_object(
  'productId', product.id,
  'name', product.name,
  'brand', brand.name,
  'category', jsonb_build_object('nameEn', category.name_en, 'nameSk', category.name_sk),
  'unit', product.default_unit,
  'variants', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'variantId', variant.id,
      'name', variant.name,
      'packageSize', variant.size_amount::text,
      'packageUnit', variant.size_unit
    ) ORDER BY variant.id)
    FROM product_variants AS variant
    WHERE variant.product_id = product.id
  ), '[]'::jsonb),
  'mappings', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'mappingId', mapping.id,
      'variantId', variant.id
    ) ORDER BY mapping.id)
    FROM item_mappings AS mapping
    LEFT JOIN product_variants AS variant
      ON variant.id = mapping.product_variant_id AND variant.product_id = product.id
    WHERE mapping.product_id = product.id
  ), '[]'::jsonb)
) AS payload
FROM service_food_products AS food
JOIN products AS product ON product.id = food.id
JOIN categories AS category ON category.id = food.category_id
LEFT JOIN brands AS brand ON brand.id = product.brand_id;

CREATE VIEW service_food_purchases AS
SELECT line.id, jsonb_build_object(
  'lineId', line.id,
  'receiptId', receipt.id,
  'productId', food.id,
  'variantId', variant.id,
  'classification', 'food',
  'quantity', line.quantity::text,
  'unit', CASE
    WHEN line.quantity = trunc(line.quantity) THEN 'PIECE'
    -- MONET normalizes a fractional receipt quantity without a package size to KG.
    WHEN line.normalized_unit = 'KG' THEN 'KG'
    ELSE NULL
  END,
  'merchantId', merchant.id,
  'merchantLabel', CASE WHEN merchant.name IS DISTINCT FROM merchant.ico THEN merchant.name END,
  'purchaseDate', to_char(receipt.occurred_on, 'YYYY-MM-DD')
) AS payload
FROM receipt_items AS line
JOIN receipts AS receipt ON receipt.id = line.receipt_id
JOIN service_food_products AS food ON food.id = line.product_id
LEFT JOIN product_variants AS variant
  ON variant.id = line.product_variant_id AND variant.product_id = food.id
LEFT JOIN merchants AS merchant ON merchant.id = receipt.merchant_id
WHERE line.kind = 'ITEM' AND line.quantity > 0
  AND receipt.status IN ('PROCESSED', 'NEEDS_REVIEW') AND receipt.occurred_on IS NOT NULL;

CREATE VIEW service_food_offers AS
SELECT offer.id, jsonb_build_object(
  'offerId', offer.id,
  'productId', food.id,
  'variantId', variant.id,
  'merchantId', merchant.id,
  'merchantLabel', CASE WHEN merchant.name IS DISTINCT FROM merchant.ico THEN merchant.name END,
  -- The existing leaflet and shopping application stores offers exclusively as EUR.
  'currency', 'EUR',
  'unit', offer.unit,
  'packageSize', CASE WHEN offer.size_amount IS NOT NULL AND offer.size_unit IS NOT NULL
    THEN offer.size_amount::text ELSE variant.size_amount::text END,
  'packageUnit', CASE WHEN offer.size_amount IS NOT NULL AND offer.size_unit IS NOT NULL
    THEN offer.size_unit ELSE variant.size_unit END,
  'promotionPrice', offer.promo_price::text,
  'validFrom', to_char(offer.valid_from, 'YYYY-MM-DD'),
  'validTo', to_char(offer.valid_to, 'YYYY-MM-DD'),
  'loyaltyTerms', offer.loyalty_program
) AS payload
FROM promotional_offers AS offer
JOIN service_food_products AS food ON food.id = offer.product_id
JOIN merchants AS merchant ON merchant.id = offer.merchant_id
LEFT JOIN product_variants AS variant
  ON variant.id = offer.product_variant_id AND variant.product_id = food.id
WHERE offer.promo_price > 0;

CREATE FUNCTION food_catalogue_projection(record_id UUID) RETURNS JSONB
LANGUAGE SQL STABLE
RETURN (SELECT payload FROM service_food_catalogue WHERE id = record_id);

CREATE FUNCTION food_purchases_projection(record_id UUID) RETURNS JSONB
LANGUAGE SQL STABLE
RETURN (SELECT payload FROM service_food_purchases WHERE id = record_id);

CREATE FUNCTION food_offers_projection(record_id UUID) RETURNS JSONB
LANGUAGE SQL STABLE
RETURN (SELECT payload FROM service_food_offers WHERE id = record_id);
