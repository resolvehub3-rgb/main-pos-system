import {getDatabaseConfig} from '../../_lib/env.ts';
import {apiError, json, methodGuard, notConfigured} from '../../_lib/http.ts';
import {authorizePosMomoAccess} from '../../_lib/pos-momo-auth.ts';
import {checkPosMomoStatus} from '../../_lib/pos-momo-service.ts';
import {BackendError} from '../../_lib/supabase.ts';

export async function GET(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'GET');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getDatabaseConfig(request);
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  const url = new URL(request.url, 'http://localhost');
  const reference = url.searchParams.get('reference')?.trim() ?? '';
  const tenantId = url.searchParams.get('tenantId')?.trim() ?? null;

  const auth = await authorizePosMomoAccess(request, cfgRes.config, {
    requestedTenantId: tenantId,
    allowedRoles: ['cashier', 'shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  if (!reference) {
    return apiError(400, 'missing_reference', 'Transaction reference is required.');
  }

  try {
    const transaction = await checkPosMomoStatus(
      cfgRes.config,
      auth.context.tenantId,
      reference,
    );
    return json({transaction});
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'momo_status_failed', err.message);
    }
    return apiError(500, 'momo_status_failed', 'Could not check MoMo payment status.');
  }
}
