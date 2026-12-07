import {apiError, json, methodGuard, notConfigured} from '../_lib/http.ts';
import {authorizeTenantAccess} from '../_lib/sms-auth.ts';
import {getSmsBaseConfig} from '../_lib/sms-env.ts';
import {listSmsLogs} from '../_lib/sms-service.ts';
import {BackendError} from '../_lib/supabase.ts';

export async function GET(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'GET');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsBaseConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  let tenantIdParam: string | null = null;
  let statusFilter: string | null = null;
  let refresh = false;
  let limit = 40;

  try {
    const url = new URL(request.url, 'http://localhost');
    tenantIdParam = url.searchParams.get('tenantId');
    statusFilter = url.searchParams.get('status');
    refresh = url.searchParams.get('refresh') === 'true';
    const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '40', 10);
    if (Number.isFinite(rawLimit)) limit = rawLimit;
  } catch {
    // defaults apply
  }

  const auth = await authorizeTenantAccess(request, cfgRes.config, {
    requestedTenantId: tenantIdParam,
    allowedRoles: ['shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  try {
    const logs = await listSmsLogs(cfgRes.config, auth.context.tenantId, {
      statusFilter,
      limit,
      refreshPending: refresh,
    });
    return json({logs});
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'sms_history_error', err.message);
    }
    return apiError(500, 'sms_history_error', 'Could not load SMS notification history.');
  }
}
