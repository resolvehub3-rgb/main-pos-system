-- =============================================================================
-- Migration: 20261206000001_automated_sms_reporting.sql
-- Description: Extends SamTill POS for automated SasuSync SMS financial
--              reporting (owner settings, idempotent delivery logs, cash drawer
--              movements, shift sync compatibility, and business timezone).
--
-- SAFETY / IDEMPOTENCY:
--   - Additive and safe to re-run on top of existing SamTill POS migrations.
--   - Preserves strict tenant isolation (anon stays revoked; cashiers cannot
--     read or modify SMS reporting settings or audit/report logs).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Business timezone on public.tenants (default Africa/Accra)
-- -----------------------------------------------------------------------------
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Africa/Accra';

-- -----------------------------------------------------------------------------
-- 2. Reconcile public.cash_register_shifts & attribution columns for sync
-- -----------------------------------------------------------------------------
ALTER TABLE public.cash_register_shifts
  ADD COLUMN IF NOT EXISTS cashier_name TEXT;

ALTER TABLE public.cash_register_shifts DROP CONSTRAINT IF EXISTS cash_register_shifts_branch_id_fkey;
ALTER TABLE public.cash_register_shifts DROP CONSTRAINT IF EXISTS cash_register_shifts_register_id_fkey;
ALTER TABLE public.cash_register_shifts DROP CONSTRAINT IF EXISTS cash_register_shifts_cashier_id_fkey;

ALTER TABLE public.cash_register_shifts
  ALTER COLUMN branch_id DROP NOT NULL,
  ALTER COLUMN register_id DROP NOT NULL,
  ALTER COLUMN cashier_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shifts_tenant_start
  ON public.cash_register_shifts (tenant_id, start_time DESC);
CREATE INDEX IF NOT EXISTS idx_shifts_tenant_end
  ON public.cash_register_shifts (tenant_id, status, end_time DESC);

ALTER TABLE public.cash_register_shifts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read own shop shifts" ON public.cash_register_shifts;
CREATE POLICY "Members read own shop shifts"
  ON public.cash_register_shifts
  FOR SELECT
  TO authenticated
  USING (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS "Members open shop shifts" ON public.cash_register_shifts;
CREATE POLICY "Members open shop shifts"
  ON public.cash_register_shifts
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS "Members update shop shifts" ON public.cash_register_shifts;
CREATE POLICY "Members update shop shifts"
  ON public.cash_register_shifts
  FOR UPDATE
  TO authenticated
  USING (public.is_tenant_member(tenant_id))
  WITH CHECK (public.is_tenant_member(tenant_id));

-- Attribution columns + reporting indexes on sales & expenses
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS shift_id UUID;

CREATE INDEX IF NOT EXISTS idx_sales_tenant_shift
  ON public.sales (tenant_id, shift_id);
CREATE INDEX IF NOT EXISTS idx_sales_tenant_created
  ON public.sales (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_tenant_shift
  ON public.expenses (tenant_id, shift_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 3. public.cash_movements — cash paid in / cash paid out per shift
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cash_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  shift_id UUID NOT NULL REFERENCES public.cash_register_shifts(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('cash_in', 'cash_out')),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_cash_movements_tenant_shift
  ON public.cash_movements (tenant_id, shift_id, created_at DESC);

ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read cash movements" ON public.cash_movements;
CREATE POLICY "Members read cash movements"
  ON public.cash_movements
  FOR SELECT
  TO authenticated
  USING (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS "Members record cash movements" ON public.cash_movements;
CREATE POLICY "Members record cash movements"
  ON public.cash_movements
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_tenant_member(tenant_id));

-- -----------------------------------------------------------------------------
-- 4. public.sms_reporting_settings — shop-owner SMS automation configuration
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sms_reporting_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE CASCADE,
  recipient_phone TEXT NOT NULL DEFAULT '',
  shift_closing_enabled BOOLEAN NOT NULL DEFAULT false,
  daily_summary_enabled BOOLEAN NOT NULL DEFAULT false,
  monthly_summary_enabled BOOLEAN NOT NULL DEFAULT false,
  daily_report_time TEXT NOT NULL DEFAULT '21:00'
    CHECK (daily_report_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone TEXT NOT NULL DEFAULT 'Africa/Accra',
  last_successful_report_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

DROP TRIGGER IF EXISTS sms_reporting_settings_set_updated_at ON public.sms_reporting_settings;
CREATE TRIGGER sms_reporting_settings_set_updated_at
  BEFORE UPDATE ON public.sms_reporting_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.sms_reporting_settings ENABLE ROW LEVEL SECURITY;

-- Strict owner-only access (cashiers cannot view or alter owner SMS settings)
DROP POLICY IF EXISTS "Owners read sms reporting settings" ON public.sms_reporting_settings;
CREATE POLICY "Owners read sms reporting settings"
  ON public.sms_reporting_settings
  FOR SELECT
  TO authenticated
  USING (public.is_tenant_owner(tenant_id));

DROP POLICY IF EXISTS "Owners insert sms reporting settings" ON public.sms_reporting_settings;
CREATE POLICY "Owners insert sms reporting settings"
  ON public.sms_reporting_settings
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_tenant_owner(tenant_id));

DROP POLICY IF EXISTS "Owners update sms reporting settings" ON public.sms_reporting_settings;
CREATE POLICY "Owners update sms reporting settings"
  ON public.sms_reporting_settings
  FOR UPDATE
  TO authenticated
  USING (public.is_tenant_owner(tenant_id))
  WITH CHECK (public.is_tenant_owner(tenant_id));

-- -----------------------------------------------------------------------------
-- 5. public.sms_report_logs — idempotent report audit & delivery tracking
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sms_report_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  report_type TEXT NOT NULL
    CHECK (report_type IN ('SHIFT_CLOSING', 'DAILY_SUMMARY', 'MONTHLY_SUMMARY', 'TEST_SMS')),
  period_key TEXT NOT NULL,
  reporting_period_start TIMESTAMPTZ NOT NULL,
  reporting_period_end TIMESTAMPTZ NOT NULL,
  shift_id UUID REFERENCES public.cash_register_shifts(id) ON DELETE SET NULL,
  recipient_phone TEXT NOT NULL,
  message_body TEXT NOT NULL,
  message_parts INT NOT NULL DEFAULT 1 CHECK (message_parts >= 1),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'submitted', 'delivered', 'failed')),
  provider_task_id TEXT,
  provider_message_id TEXT,
  provider_response JSONB,
  failure_reason TEXT,
  retry_count INT NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  next_retry_at TIMESTAMPTZ,
  financial_snapshot JSONB,
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Guarantees duplicate shift/daily/monthly reports cannot be queued or sent
CREATE UNIQUE INDEX IF NOT EXISTS sms_report_logs_idempotent_uidx
  ON public.sms_report_logs (tenant_id, report_type, period_key)
  WHERE report_type <> 'TEST_SMS';

CREATE INDEX IF NOT EXISTS sms_report_logs_tenant_created_idx
  ON public.sms_report_logs (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS sms_report_logs_retry_idx
  ON public.sms_report_logs (status, next_retry_at)
  WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS sms_report_logs_provider_task_idx
  ON public.sms_report_logs (provider_task_id)
  WHERE provider_task_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS sms_report_logs_provider_msg_idx
  ON public.sms_report_logs (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

DROP TRIGGER IF EXISTS sms_report_logs_set_updated_at ON public.sms_report_logs;
CREATE TRIGGER sms_report_logs_set_updated_at
  BEFORE UPDATE ON public.sms_report_logs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.sms_report_logs ENABLE ROW LEVEL SECURITY;

-- Only owners (and service role server handlers) can read report delivery logs
DROP POLICY IF EXISTS "Owners read sms report logs" ON public.sms_report_logs;
CREATE POLICY "Owners read sms report logs"
  ON public.sms_report_logs
  FOR SELECT
  TO authenticated
  USING (public.is_tenant_owner(tenant_id));

-- Keep anon explicitly revoked and restrict log writes to server service role
GRANT SELECT ON public.sms_report_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.sms_reporting_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.cash_register_shifts TO authenticated;
GRANT SELECT, INSERT ON public.cash_movements TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.sms_report_logs FROM anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. Keep delete_tenant RPC clean across newly synced tables
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_tenant(p_tenant_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Only a super admin may delete a shop';
  END IF;

  DELETE FROM public.sms_report_logs WHERE tenant_id = p_tenant_id;
  DELETE FROM public.sms_reporting_settings WHERE tenant_id = p_tenant_id;
  DELETE FROM public.cash_movements WHERE tenant_id = p_tenant_id;
  DELETE FROM public.inventory_movements WHERE tenant_id = p_tenant_id;
  DELETE FROM public.sales WHERE tenant_id = p_tenant_id;
  DELETE FROM public.product_categories WHERE tenant_id = p_tenant_id;
  DELETE FROM public.products WHERE tenant_id = p_tenant_id;
  DELETE FROM public.customers WHERE tenant_id = p_tenant_id;
  DELETE FROM public.expenses WHERE tenant_id = p_tenant_id;
  DELETE FROM public.cash_register_shifts WHERE tenant_id = p_tenant_id;
  DELETE FROM public.parked_carts WHERE tenant_id = p_tenant_id;
  DELETE FROM public.branches WHERE tenant_id = p_tenant_id;
  DELETE FROM public.users WHERE tenant_id = p_tenant_id;
  DELETE FROM public.tenants WHERE id = p_tenant_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_tenant(uuid) TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.cash_movements;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;

COMMIT;
