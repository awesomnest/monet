BEGIN;

-- Resolve protected objects in the migration schema and search temporary objects last.
SELECT set_config('search_path', format('%I, pg_temp', current_schema()), true);

-- Pre-seed common household and grocery subcategories (up to 3 levels) so manual
-- classification and AI suggestions map into specific, planned buckets right away.
DO $$
DECLARE
  v_item RECORD;
  v_parent_id UUID;
  v_parent_depth INTEGER;
BEGIN
  FOR v_item IN
    SELECT * FROM (VALUES
      -- Top-level roots
      ('0192a000-0000-7000-8000-00000000000a'::uuid, 'Drogéria',                     'Personal Care',            NULL::uuid, NULL::text, NULL::text, 10),
      ('0192a000-0000-7000-8000-00000000000b'::uuid, 'Domáce zvieratá',              'Pets',                     NULL::uuid, NULL::text, NULL::text, 11),
      -- Level 2 under Potraviny / Groceries
      ('0192a000-0000-7000-8000-000000000014'::uuid, 'Mliečne výrobky',              'Dairy',                    '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     4),
      ('0192a000-0000-7000-8000-000000000015'::uuid, 'Pečivo',                       'Bakery',                   '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     5),
      ('0192a000-0000-7000-8000-000000000016'::uuid, 'Vajcia',                       'Eggs',                     '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     6),
      ('0192a000-0000-7000-8000-000000000017'::uuid, 'Ryby a morské plody',          'Fish & Seafood',           '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     7),
      ('0192a000-0000-7000-8000-000000000018'::uuid, 'Údeniny a lahôdky',            'Deli & Cold Cuts',         '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     8),
      ('0192a000-0000-7000-8000-000000000019'::uuid, 'Nápoje',                       'Beverages',                '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     9),
      ('0192a000-0000-7000-8000-00000000001a'::uuid, 'Trvanlivé potraviny',          'Pantry & Dry Goods',       '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     10),
      ('0192a000-0000-7000-8000-00000000001b'::uuid, 'Omáčky a dochucovadlá',        'Sauces & Condiments',      '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     11),
      ('0192a000-0000-7000-8000-00000000001c'::uuid, 'Sladkosti a pochutiny',        'Sweets & Snacks',          '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     12),
      ('0192a000-0000-7000-8000-00000000001d'::uuid, 'Mrazené potraviny',            'Frozen Foods',             '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     13),
      ('0192a000-0000-7000-8000-00000000001e'::uuid, 'Hotové jedlá',                 'Prepared Meals',           '0192a000-0000-7000-8000-000000000001'::uuid, 'Potraviny',       'Groceries',     14),
      -- Level 2 under Bývanie / Housing, Doprava / Transport, Zdravie / Health, Deti / Children, Drogéria / Personal Care, Domáce zvieratá / Pets
      ('0192a000-0000-7000-8000-000000000021'::uuid, 'Domácnosť a čistenie',         'Household & Cleaning',     '0192a000-0000-7000-8000-000000000002'::uuid, 'Bývanie',         'Housing',       1),
      ('0192a000-0000-7000-8000-000000000022'::uuid, 'Dom a záhrada',                'Home & Garden',            '0192a000-0000-7000-8000-000000000002'::uuid, 'Bývanie',         'Housing',       2),
      ('0192a000-0000-7000-8000-000000000031'::uuid, 'Pohonné hmoty',                'Fuel',                     '0192a000-0000-7000-8000-000000000003'::uuid, 'Doprava',         'Transport',     1),
      ('0192a000-0000-7000-8000-000000000032'::uuid, 'Verejná doprava a parkovanie', 'Public Transit & Parking', '0192a000-0000-7000-8000-000000000003'::uuid, 'Doprava',         'Transport',     2),
      ('0192a000-0000-7000-8000-000000000049'::uuid, 'Lekáreň',                      'Pharmacy',                 '0192a000-0000-7000-8000-000000000004'::uuid, 'Zdravie',         'Health',        1),
      ('0192a000-0000-7000-8000-000000000071'::uuid, 'Detská výživa',                'Baby Food',                '0192a000-0000-7000-8000-000000000007'::uuid, 'Deti',            'Children',      1),
      ('0192a000-0000-7000-8000-000000000072'::uuid, 'Plienky a starostlivosť',      'Diapers & Baby Care',      '0192a000-0000-7000-8000-000000000007'::uuid, 'Deti',            'Children',      2),
      ('0192a000-0000-7000-8000-000000000073'::uuid, 'Hračky',                       'Toys',                     '0192a000-0000-7000-8000-000000000007'::uuid, 'Deti',            'Children',      3),
      ('0192a000-0000-7000-8000-0000000000a1'::uuid, 'Kozmetika a hygiena',          'Cosmetics & Hygiene',      '0192a000-0000-7000-8000-00000000000a'::uuid, 'Drogéria',        'Personal Care', 1),
      ('0192a000-0000-7000-8000-0000000000b1'::uuid, 'Krmivo pre zvieratá',          'Pet Food',                 '0192a000-0000-7000-8000-00000000000b'::uuid, 'Domáce zvieratá', 'Pets',          1),
      -- Level 3 under Mliečne výrobky / Dairy & Nápoje / Beverages
      ('0192a000-0000-7000-8000-000000000041'::uuid, 'Mlieko a smotana',             'Milk & Cream',             '0192a000-0000-7000-8000-000000000014'::uuid, 'Mliečne výrobky', 'Dairy',         1),
      ('0192a000-0000-7000-8000-000000000042'::uuid, 'Syry',                         'Cheese',                   '0192a000-0000-7000-8000-000000000014'::uuid, 'Mliečne výrobky', 'Dairy',         2),
      ('0192a000-0000-7000-8000-000000000043'::uuid, 'Jogurty a dezerty',            'Yogurt & Dairy Desserts',  '0192a000-0000-7000-8000-000000000014'::uuid, 'Mliečne výrobky', 'Dairy',         3),
      ('0192a000-0000-7000-8000-000000000044'::uuid, 'Maslo a tuky',                 'Butter & Fats',            '0192a000-0000-7000-8000-000000000014'::uuid, 'Mliečne výrobky', 'Dairy',         4),
      ('0192a000-0000-7000-8000-000000000045'::uuid, 'Voda a nealko',                'Water & Soft Drinks',      '0192a000-0000-7000-8000-000000000019'::uuid, 'Nápoje',          'Beverages',     1),
      ('0192a000-0000-7000-8000-000000000046'::uuid, 'Džúsy',                        'Juices',                   '0192a000-0000-7000-8000-000000000019'::uuid, 'Nápoje',          'Beverages',     2),
      ('0192a000-0000-7000-8000-000000000047'::uuid, 'Káva a čaj',                   'Coffee & Tea',             '0192a000-0000-7000-8000-000000000019'::uuid, 'Nápoje',          'Beverages',     3),
      ('0192a000-0000-7000-8000-000000000048'::uuid, 'Alkohol',                      'Alcohol',                  '0192a000-0000-7000-8000-000000000019'::uuid, 'Nápoje',          'Beverages',     4)
    ) AS t(id, name_sk, name_en, parent_id, parent_sk, parent_en, sort_order)
  LOOP
    IF EXISTS (
      SELECT 1 FROM categories c
      WHERE c.id = v_item.id
        OR (
          c.deleted_at IS NULL
          AND (
            lower(c.name_sk) = lower(v_item.name_sk)
            OR lower(c.name_en) = lower(v_item.name_en)
          )
        )
    ) THEN
      CONTINUE;
    END IF;

    v_parent_id := NULL;
    IF v_item.parent_id IS NOT NULL THEN
      SELECT c.id INTO v_parent_id
      FROM categories c
      WHERE c.deleted_at IS NULL
        AND (
          c.id = v_item.parent_id
          OR lower(c.name_sk) = lower(v_item.parent_sk)
          OR lower(c.name_en) = lower(v_item.parent_en)
        )
      ORDER BY CASE WHEN c.id = v_item.parent_id THEN 0 ELSE 1 END, c.sort_order ASC, c.id ASC
      LIMIT 1;

      IF v_parent_id IS NULL THEN
        CONTINUE;
      END IF;

      WITH RECURSIVE tree AS (
        SELECT c.id, c.parent_id, 1 AS depth
        FROM categories c
        WHERE c.id = v_parent_id AND c.deleted_at IS NULL
        UNION ALL
        SELECT p.id, p.parent_id, tree.depth + 1
        FROM categories p
        JOIN tree ON tree.parent_id = p.id
        WHERE p.deleted_at IS NULL AND tree.depth < 10
      )
      SELECT MAX(depth) INTO v_parent_depth FROM tree;

      IF v_parent_depth IS NULL OR v_parent_depth >= 3 THEN
        CONTINUE;
      END IF;
    END IF;

    INSERT INTO categories (id, name_sk, name_en, parent_id, sort_order, updated_at)
    VALUES (v_item.id, v_item.name_sk, v_item.name_en, v_parent_id, v_item.sort_order, now())
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
END;
$$;

COMMIT;
