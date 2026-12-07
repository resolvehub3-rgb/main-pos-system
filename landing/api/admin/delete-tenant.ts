import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../_lib/http.ts';
import {authorizeTenantAccess, isUuid} from '../_lib/sms-auth.ts';
import {getSmsBaseConfig, type SmsBaseConfig} from '../_lib/sms-env.ts';

const CHILD_TABLES = [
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
  'users',
];

async function deleteByFilter(
  cfg: SmsBaseConfig,
  table: string,
  filter: string,
): Promise<{ok: boolean; error?: string}> {
  const res = await fetch(`${cfg.supabaseUrl}/rest/v1/${table}?${filter}`, {
    method: 'DELETE',
    headers: {
      apikey: cfg.supabaseServiceRoleKey,
      authorization: `Bearer ${cfg.supabaseServiceRoleKey}`,
    },
  });

  if (res.ok || res.status === 404) {
    return {ok: true};
  }

  const text = await res.text();
  // PostgREST PGRST205 / 42P01 means the table does not exist in this project yet — safe to skip.
  if (text.includes('PGRST205') || text.includes('does not exist')) {
    return {ok: true};
  }

  return {ok: false, error: `Failed deleting ${table} (${res.status}): ${text.slice(0, 200)}`};
}

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsBaseConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  const parsed = await readJsonBody<Record<string, unknown>>(request, 8 * 1024);
  if (!parsed.ok) return parsed.response;

  const tenantId = typeof parsed.value.tenantId === 'string' ? parsed.value.tenantId.trim() : '';
  if (!isUuid(tenantId)) {
    return apiError(400, 'invalid_tenant_id', 'A valid shop UUID is required.');
  }

  const auth = await authorizeTenantAccess(request, cfgRes.config, {
    requestedTenantId: tenantId,
    allowedRoles: ['super_admin'],
  });
  if (!auth.ok) return auth.response;

  const encodedTenant = encodeURIComponent(tenantId);
  for (const table of CHILD_TABLES) {
    const res = await deleteByFilter(cfgRes.config, table, `tenant_id=eq.${encodedTenant}`);
    if (!res.ok) {
      return apiError(500, 'delete_tenant_failed', res.error);
    }
  }

  const tenantDel = await deleteByFilter(cfgRes.config, 'tenants', `id=eq.${encodedTenant}`);
  if (!tenantDel.ok) {
    return apiError(500, 'delete_tenant_failed', tenantDel.error);
  }

  return json({ok: true, tenantId});
}
