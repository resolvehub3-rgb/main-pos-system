-- =============================================================================
-- Migration: 20261207000001_fix_delete_tenant_rpc.sql
-- Description: Replaces public.delete_tenant(uuid) so missing/optional tables
--              (such as public.parked_carts, which lives client-side) never
--              cause "relation public.parked_carts does not exist" errors.
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.delete_tenant(p_tenant_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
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
