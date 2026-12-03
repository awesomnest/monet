BEGIN;

-- Resolve protected objects in the migration schema and search temporary objects last.
SELECT set_config('search_path', format('%I, pg_temp', current_schema()), true);

CREATE FUNCTION food_set_category_approval(p_actor_id UUID, p_category_id UUID, p_approved BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
BEGIN
    IF p_approved IS NULL THEN
        RAISE EXCEPTION 'Category approval must be a boolean' USING ERRCODE = '22023';
    END IF;

    -- Prevent a concurrent demotion or deactivation until this decision commits.
    PERFORM 1 FROM users
    WHERE id = p_actor_id AND role = 'ADMIN' AND is_active AND NOT must_change_password
    FOR SHARE;
    IF NOT FOUND THEN
        RETURN 'forbidden';
    END IF;

    -- Serialize approval and removal for this category with updates and soft deletion.
    PERFORM 1 FROM categories
    WHERE id = p_category_id AND deleted_at IS NULL
    FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RETURN 'not_found';
    END IF;

    IF p_approved THEN
        INSERT INTO service_food_categories (category_id) VALUES (p_category_id)
        ON CONFLICT (category_id) DO NOTHING;
    ELSE
        DELETE FROM service_food_categories WHERE category_id = p_category_id;
    END IF;

    IF FOUND THEN
        INSERT INTO audit_logs (actor_id, entity_type, entity_id, action, "before", "after")
        VALUES (
            p_actor_id,
            'food_service_category',
            p_category_id::text,
            CASE WHEN p_approved THEN 'food_service_category.approve' ELSE 'food_service_category.remove' END,
            jsonb_build_object('approved', NOT p_approved),
            jsonb_build_object('approved', p_approved)
        );
    END IF;

    RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION food_set_category_approval(UUID, UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION food_set_category_approval(UUID, UUID, BOOLEAN) TO app;

COMMIT;
