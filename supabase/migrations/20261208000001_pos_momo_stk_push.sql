-- =============================================================================
-- Migration: 20261208000001_pos_momo_stk_push.sql
-- Description: Adds per-shop Mobile Money (Moolre STK Push) configuration and
--              real-time POS MoMo checkout transaction tracking.
--
-- SECURITY:
--   - `pos_momo_settings` holds merchant credentials and is restricted strictly
--     to shop owners via RLS (`public.is_tenant_owner`). Cashiers cannot read
--     merchant API keys directly; they call server-side `/api/pos/momo/*`.
--   - `pos_momo_transactions` tracks payment prompt states updated by signed
--     webhooks / server verification, published over Supabase Realtime for
--     instant cashier confirmation and receipt auto-print.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. public.pos_momo_settings — per-shop Moolre merchant credentials
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pos_momo_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT true,
  use_platform_fallback BOOLEAN NOT NULL DEFAULT true,
  moolre_api_user TEXT NOT NULL DEFAULT '',
  moolre_api_key TEXT NOT NULL DEFAULT '',
  moolre_account_number TEXT NOT NULL DEFAULT '',
  moolre_webhook_secret TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

DROP TRIGGER IF EXISTS pos_momo_settings_set_updated_at ON public.pos_momo_settings;
CREATE TRIGGER pos_momo_settings_set_updated_at
  BEFORE UPDATE ON public.pos_momo_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.pos_momo_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owners read pos momo settings" ON public.pos_momo_settings;
CREATE POLICY "Owners read pos momo settings"
  ON public.pos_momo_settings
  FOR SELECT
  TO authenticated
  USING (public.is_tenant_owner(tenant_id));

DROP POLICY IF EXISTS "Owners insert pos momo settings" ON public.pos_momo_settings;
CREATE POLICY "Owners insert pos momo settings"
  ON public.pos_momo_settings
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_tenant_owner(tenant_id));

DROP POLICY IF EXISTS "Owners update pos momo settings" ON public.pos_momo_settings;
CREATE POLICY "Owners update pos momo settings"
  ON public.pos_momo_settings
  FOR UPDATE
  TO authenticated
  USING (public.is_tenant_owner(tenant_id))
  WITH CHECK (public.is_tenant_owner(tenant_id));

REVOKE ALL ON public.pos_momo_settings FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.pos_momo_settings TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. public.pos_momo_transactions — live STK push & webhook state per checkout
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pos_momo_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  cashier_id TEXT NOT NULL,
  shift_id TEXT,
  reference TEXT NOT NULL UNIQUE,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'GHS',
  customer_phone TEXT NOT NULL,
  network_channel TEXT NOT NULL CHECK (network_channel IN ('MTN', 'TELECEL', 'AT')),
  network_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('otp_required', 'pending', 'paid', 'failed', 'cancelled')),
  provider TEXT NOT NULL DEFAULT 'moolre',
  provider_transaction_id TEXT,
  provider_code TEXT,
  provider_message TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS pos_momo_tx_tenant_created_idx
  ON public.pos_momo_transactions (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS pos_momo_tx_status_idx
  ON public.pos_momo_transactions (tenant_id, status, created_at DESC);

DROP TRIGGER IF EXISTS pos_momo_transactions_set_updated_at ON public.pos_momo_transactions;
CREATE TRIGGER pos_momo_transactions_set_updated_at
  BEFORE UPDATE ON public.pos_momo_transactions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.pos_momo_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read pos momo transactions" ON public.pos_momo_transactions;
CREATE POLICY "Members read pos momo transactions"
  ON public.pos_momo_transactions
  FOR SELECT
  TO authenticated
  USING (public.is_tenant_member(tenant_id));

-- Only the server service role may insert or update payment confirmation states
REVOKE ALL ON public.pos_momo_transactions FROM anon;
GRANT SELECT ON public.pos_momo_transactions TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.pos_momo_transactions FROM anon, authenticated;

-- Enable Supabase Realtime so cashiers receive instant webhook updates
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.pos_momo_transactions;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Keep delete_tenant RPC clean across new MoMo tables
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_tenant(p_tenant_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'pos_momo_transactions',
    'pos_momo_settings',
    'sms_report_logs',
    'sms_reporting_settings',
    'cash_movements',
    'inventory_movements',
    'sale_items',
    'payments',
    'sales',
    'expenses',
    'cash_register_shifts',
    'parked_carts',
    'products',
    'product_categories',
    'customers',
    'audit_logs',
    'registers',
    'branches',
    'cashier_pins',
    'tenant_memberships',
    'subscriptions',
    'users'
  ];
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only a super admin may delete a shop';
  END IF;

  FOREACH v_table IN ARRAY v_tables LOOP
    IF to_regclass('public.' || v_table) IS NOT NULL THEN
      EXECUTE format('DELETE FROM public.%I WHERE tenant_id = $1', v_table) USING p_tenant_id;
    END IF;
  END LOOP;

  DELETE FROM public.tenants WHERE id = p_tenant_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_tenant(uuid) TO authenticated;

COMMIT;
