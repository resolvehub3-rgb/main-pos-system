-- =============================================================================
-- SamTill POS — delete a tenant (shop) and all of its data
-- =============================================================================
--
-- IDEMPOTENT: skips optional/unmigrated tables safely via to_regclass() so a
-- missing table such as public.parked_carts never aborts tenant deletion.
-- Run via Supabase SQL editor.
-- =============================================================================

create or replace function public.delete_tenant(p_tenant_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_table text;
  v_tables text[] := array[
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
begin
  if not public.is_super_admin() then
    raise exception 'Only a super admin may delete a shop';
  end if;

  foreach v_table in array v_tables loop
    if to_regclass('public.' || v_table) is not null then
      execute format('delete from public.%I where tenant_id = $1', v_table) using p_tenant_id;
    end if;
  end loop;

  delete from public.tenants where id = p_tenant_id;
end;
$$;

grant execute on function public.delete_tenant(uuid) to authenticated;