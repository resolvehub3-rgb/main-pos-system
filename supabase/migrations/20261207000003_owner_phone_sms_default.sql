-- =============================================================================
-- Migration: 20261207000003_owner_phone_sms_default.sql
-- Description: Ensures shop owner registration seeds `sms_reporting_settings`
--              with the owner's registered phone number so it is automatically
--              configured for SMS alerts, and backfills existing shops.
--
-- SAFETY / IDEMPOTENCY:
--   - Additive and safe to re-run on top of 20261030000001 and 20261206000001.
--   - Preserves SECURITY DEFINER boundaries (auth.uid(), 'shop_owner' pinning).
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.create_tenant_with_owner(
    p_shop_name TEXT,
    p_shop_address TEXT DEFAULT NULL,
    p_owner_name TEXT DEFAULT NULL,
    p_owner_phone TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT;
    v_full_name TEXT;
    v_phone TEXT;
    v_existing_tenant UUID;
    v_tenant UUID;
    v_slug TEXT;
    v_slug_base TEXT;
    v_suffix INT := 0;
    v_branch UUID;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Not authenticated'
            USING ERRCODE = '42501',
                  HINT = 'Sign in (or confirm your email) before creating a shop.';
    END IF;

    IF p_shop_name IS NULL OR btrim(p_shop_name) = '' THEN
        RAISE EXCEPTION 'Shop name is required'
            USING ERRCODE = '22023';
    END IF;

    SELECT email INTO v_email FROM auth.users WHERE id = v_uid;
    IF v_email IS NULL THEN
        RAISE EXCEPTION 'No verified identity for this session'
            USING ERRCODE = '42501';
    END IF;

    -- IDEMPOTENCY: if this identity already owns an active shop, return it.
    SELECT tm.tenant_id INTO v_existing_tenant
      FROM public.tenant_memberships tm
     WHERE tm.user_id = v_uid
       AND tm.role = 'shop_owner'
       AND tm.is_active = true
     LIMIT 1;
    IF v_existing_tenant IS NOT NULL THEN
        RETURN v_existing_tenant;
    END IF;

    v_full_name := COALESCE(NULLIF(btrim(COALESCE(p_owner_name, '')), ''), split_part(v_email, '@', 1));
    v_phone := NULLIF(btrim(COALESCE(p_owner_phone, '')), '');

    -- Unique slug: base from the shop name, then a numeric suffix on collision.
    v_slug_base := lower(regexp_replace(btrim(p_shop_name), '[^a-z0-9]+', '-', 'g'));
    v_slug_base := trim(both '-' from v_slug_base);
    IF v_slug_base = '' THEN
        v_slug_base := 'shop';
    END IF;
    v_slug := v_slug_base;
    WHILE EXISTS (SELECT 1 FROM public.tenants t WHERE t.slug = v_slug) LOOP
        v_suffix := v_suffix + 1;
        v_slug := v_slug_base || '-' || v_suffix;
    END LOOP;

    INSERT INTO public.tenants (name, slug, address, phone, email, currency, is_active, subscription_status)
    VALUES (btrim(p_shop_name), v_slug, NULLIF(btrim(COALESCE(p_shop_address, '')), ''), v_phone, v_email,
            'GHS', true, 'trial')
    RETURNING id INTO v_tenant;

    INSERT INTO public.branches (tenant_id, name, code, is_main, is_active, address, phone)
    VALUES (v_tenant, btrim(p_shop_name) || ' Main Branch', 'MAIN', true, true,
            NULLIF(btrim(COALESCE(p_shop_address, '')), ''), v_phone)
    RETURNING id INTO v_branch;

    INSERT INTO public.profiles (id, full_name, email, phone, role)
    VALUES (v_uid, v_full_name, v_email, v_phone, 'shop_owner')
    ON CONFLICT (id) DO UPDATE
        SET full_name = EXCLUDED.full_name,
            phone = COALESCE(EXCLUDED.phone, public.profiles.phone);

    INSERT INTO public.tenant_memberships (tenant_id, user_id, role, is_active, branch_id)
    VALUES (v_tenant, v_uid, 'shop_owner', true, v_branch)
    ON CONFLICT (tenant_id, user_id) DO UPDATE
        SET role = 'shop_owner', is_active = true;

    -- Seed SMS alert recipient with the registered owner's phone number
    IF v_phone IS NOT NULL AND to_regclass('public.sms_reporting_settings') IS NOT NULL THEN
        INSERT INTO public.sms_reporting_settings (tenant_id, recipient_phone, timezone)
        VALUES (v_tenant, v_phone, 'Africa/Accra')
        ON CONFLICT (tenant_id) DO UPDATE
            SET recipient_phone = EXCLUDED.recipient_phone
            WHERE COALESCE(btrim(public.sms_reporting_settings.recipient_phone), '') = '';
    END IF;

    RETURN v_tenant;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_tenant_with_owner(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.create_tenant_with_owner(TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- Backfill any existing tenants that already have a phone number but no SMS recipient set
DO $$
BEGIN
    IF to_regclass('public.sms_reporting_settings') IS NOT NULL THEN
        INSERT INTO public.sms_reporting_settings (tenant_id, recipient_phone, timezone)
        SELECT t.id, btrim(t.phone), COALESCE(NULLIF(btrim(t.timezone), ''), 'Africa/Accra')
          FROM public.tenants t
         WHERE COALESCE(btrim(t.phone), '') <> ''
        ON CONFLICT (tenant_id) DO UPDATE
            SET recipient_phone = EXCLUDED.recipient_phone
            WHERE COALESCE(btrim(public.sms_reporting_settings.recipient_phone), '') = '';
    END IF;
END $$;

COMMIT;
