-- =============================================================================
-- Unique 5-digit Cashier PIN enforcement + PIN-only cashier detection RPC
-- =============================================================================
-- Allows cashiers to unlock the POS solely with their unique 5-digit PIN
-- (without picking their name from a dropdown) while keeping bcrypt hashes in
-- deny-all `public.cashier_pins` and enforcing per-tenant brute-force lockout.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Tenant-level throttle for PIN-only lookup guesses
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenant_pin_throttle (
    tenant_id UUID PRIMARY KEY,
    failed_count INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.tenant_pin_throttle ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tenant_pin_throttle FROM anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. Update set_cashier_pin to enforce unique PINs within each shop
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_cashier_pin(
    p_tenant_id UUID,
    p_user_id UUID,
    p_pin TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_target public.users%ROWTYPE;
    v_conflict BOOLEAN;
BEGIN
    IF p_tenant_id IS NULL OR p_user_id IS NULL THEN
        RETURN jsonb_build_object('status', 'invalid_pin');
    END IF;
    IF NOT public.is_tenant_owner(p_tenant_id) THEN
        RETURN jsonb_build_object('status', 'forbidden');
    END IF;
    IF p_pin IS NULL OR p_pin !~ '^[0-9]{4,6}$' THEN
        RETURN jsonb_build_object('status', 'invalid_pin');
    END IF;

    SELECT * INTO v_target
      FROM public.users u
     WHERE u.id = p_user_id
       AND u.tenant_id = p_tenant_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('status', 'no_user');
    END IF;
    IF v_target.role <> 'cashier' THEN
        RETURN jsonb_build_object('status', 'not_cashier');
    END IF;

    -- Ensure each cashier in the shop has a unique PIN so code-only login
    -- unambiguously identifies one cashier.
    SELECT EXISTS (
        SELECT 1
          FROM public.cashier_pins cp
          JOIN public.users u ON u.id = cp.user_id
         WHERE cp.tenant_id = p_tenant_id
           AND cp.user_id <> p_user_id
           AND u.role = 'cashier'
           AND cp.pin_hash = public.crypt(p_pin, cp.pin_hash)
    ) INTO v_conflict;

    IF v_conflict THEN
        RETURN jsonb_build_object('status', 'duplicate_pin');
    END IF;

    INSERT INTO public.cashier_pins AS cp
        (user_id, tenant_id, pin_hash, failed_count, locked_until, updated_at)
    VALUES
        (p_user_id, p_tenant_id, public.crypt(p_pin, public.gen_salt('bf', 10)), 0, NULL, now())
    ON CONFLICT (user_id) DO UPDATE
        SET pin_hash = EXCLUDED.pin_hash,
            tenant_id = EXCLUDED.tenant_id,
            failed_count = 0,
            locked_until = NULL,
            updated_at = now();

    -- Reset any stale tenant lookup throttle once an owner assigns/resets a PIN.
    DELETE FROM public.tenant_pin_throttle WHERE tenant_id = p_tenant_id;

    RETURN jsonb_build_object('status', 'ok');
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. verify_cashier_pin_by_code — detect & verify a cashier solely by 5-digit PIN
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_cashier_pin_by_code(
    p_tenant_id UUID,
    p_pin TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_now TIMESTAMPTZ := now();
    v_throttle RECORD;
    v_match RECORD;
    v_has_pins BOOLEAN;
    v_failed INTEGER;
BEGIN
    IF p_tenant_id IS NULL OR p_pin IS NULL OR p_pin !~ '^[0-9]{4,6}$' THEN
        RETURN jsonb_build_object('status', 'invalid', 'attempts_left', 0);
    END IF;

    SELECT t.failed_count, t.locked_until
      INTO v_throttle
      FROM public.tenant_pin_throttle t
     WHERE t.tenant_id = p_tenant_id;

    IF FOUND AND v_throttle.locked_until IS NOT NULL AND v_throttle.locked_until > v_now THEN
        RETURN jsonb_build_object(
            'status', 'locked',
            'retry_after', EXTRACT(EPOCH FROM (v_throttle.locked_until - v_now))::INTEGER
        );
    END IF;

    SELECT EXISTS (
        SELECT 1
          FROM public.cashier_pins cp
          JOIN public.users u ON u.id = cp.user_id
         WHERE cp.tenant_id = p_tenant_id
           AND u.role = 'cashier'
    ) INTO v_has_pins;

    IF NOT v_has_pins THEN
        RETURN jsonb_build_object('status', 'no_pin');
    END IF;

    SELECT
        u.id,
        u.tenant_id,
        u.shop_name,
        u.full_name,
        u.email,
        u.phone,
        u.role,
        u.is_active,
        u.created_at,
        cp.locked_until
      INTO v_match
      FROM public.cashier_pins cp
      JOIN public.users u ON u.id = cp.user_id
     WHERE cp.tenant_id = p_tenant_id
       AND u.role = 'cashier'
       AND cp.pin_hash = public.crypt(p_pin, cp.pin_hash)
     LIMIT 1;

    IF NOT FOUND THEN
        v_failed := CASE
            WHEN v_throttle.locked_until IS NOT NULL AND v_throttle.locked_until <= v_now THEN 1
            ELSE COALESCE(v_throttle.failed_count, 0) + 1
        END;

        IF v_failed >= 5 THEN
            INSERT INTO public.tenant_pin_throttle (tenant_id, failed_count, locked_until, updated_at)
            VALUES (p_tenant_id, v_failed, v_now + INTERVAL '15 minutes', v_now)
            ON CONFLICT (tenant_id) DO UPDATE
                SET failed_count = EXCLUDED.failed_count,
                    locked_until = EXCLUDED.locked_until,
                    updated_at = EXCLUDED.updated_at;
            RETURN jsonb_build_object('status', 'locked', 'retry_after', 900);
        END IF;

        INSERT INTO public.tenant_pin_throttle (tenant_id, failed_count, locked_until, updated_at)
        VALUES (p_tenant_id, v_failed, NULL, v_now)
        ON CONFLICT (tenant_id) DO UPDATE
            SET failed_count = EXCLUDED.failed_count,
                locked_until = NULL,
                updated_at = EXCLUDED.updated_at;

        RETURN jsonb_build_object('status', 'invalid', 'attempts_left', 5 - v_failed);
    END IF;

    IF NOT v_match.is_active THEN
        RETURN jsonb_build_object('status', 'inactive');
    END IF;

    IF v_match.locked_until IS NOT NULL AND v_match.locked_until > v_now THEN
        RETURN jsonb_build_object(
            'status', 'locked',
            'retry_after', EXTRACT(EPOCH FROM (v_match.locked_until - v_now))::INTEGER
        );
    END IF;

    UPDATE public.cashier_pins
       SET failed_count = 0,
           locked_until = NULL,
           updated_at = v_now
     WHERE user_id = v_match.id;

    DELETE FROM public.tenant_pin_throttle WHERE tenant_id = p_tenant_id;

    RETURN jsonb_build_object(
        'status', 'ok',
        'id', v_match.id,
        'tenant_id', v_match.tenant_id,
        'shop_name', v_match.shop_name,
        'full_name', v_match.full_name,
        'email', v_match.email,
        'phone', v_match.phone,
        'role', v_match.role,
        'is_active', v_match.is_active,
        'created_at', v_match.created_at
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.verify_cashier_pin_by_code(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_cashier_pin_by_code(UUID, TEXT) TO anon, authenticated;

COMMIT;
