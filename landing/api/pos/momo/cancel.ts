import {getDatabaseConfig} from '../../_lib/env.ts';
import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../../_lib/http.ts';
import {authorizePosMomoAccess} from '../../_lib/pos-momo-auth.ts';
import {cancelPosMomoPrompt} from '../../_lib/pos-momo-service.ts';
import {BackendError} from '../../_lib/supabase.ts';

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getDatabaseConfig(request);
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  const parsed = await readJsonBody<{tenantId?: unknown; reference?: unknown}>(
    request,
    8 * 1024,
  );
  if (!parsed.ok) return parsed.response;

  const tenantId =
    typeof parsed.value.tenantId === 'string' ? parsed.value.tenantId : null;
  const reference =
    typeof parsed.value.reference === 'string' ? parsed.value.reference.trim() : '';

  const auth = await authorizePosMomoAccess(request, cfgRes.config, {
    requestedTenantId: tenantId,
    allowedRoles: ['cashier', 'shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  if (!reference) {
    return apiError(400, 'missing_reference', 'Transaction reference is required.');
  }

  try {
    const transaction = await cancelPosMomoPrompt(
      cfgRes.config,
      auth.context.tenantId,
      reference,
    );
    return json({cancelled: true, transaction});
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'momo_cancel_failed', err.message);
    }
    return apiError(500, 'momo_cancel_failed', 'Could not cancel MoMo payment prompt.');
  }
}
