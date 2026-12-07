import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../_lib/http.ts';
import {authorizeTenantAccess} from '../_lib/sms-auth.ts';
import {getSmsDispatchConfig} from '../_lib/sms-env.ts';
import {sendOwnerTestSms} from '../_lib/sms-service.ts';
import {BackendError} from '../_lib/supabase.ts';

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsDispatchConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  let body: Record<string, unknown> = {};
  const contentLength = Number.parseInt(request.headers.get('content-length') ?? '0', 10);
  if (
    (request.headers.get('content-type') ?? '').toLowerCase().includes('application/json') &&
    (!Number.isFinite(contentLength) || contentLength > 0)
  ) {
    const parsed = await readJsonBody<Record<string, unknown>>(request, 8 * 1024);
    if (!parsed.ok) return parsed.response;
    body = parsed.value;
  }

  const tenantParam = typeof body.tenantId === 'string' ? body.tenantId : null;
  const auth = await authorizeTenantAccess(request, cfgRes.config, {
    requestedTenantId: tenantParam,
    allowedRoles: ['shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  try {
    const result = await sendOwnerTestSms({
      cfg: cfgRes.config,
      tenantId: auth.context.tenantId,
      recipientPhoneOverride:
        typeof body.recipient_phone === 'string' ? body.recipient_phone : undefined,
    });

    if (!result.sent) {
      return apiError(
        502,
        'sms_delivery_failed',
        result.error || 'Could not deliver the test SMS through SasuSync.',
        {extra: {log: result.log}},
      );
    }

    return json({ok: true, log: result.log});
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'sms_test_error', err.message);
    }
    return apiError(500, 'sms_test_error', 'Unexpected error sending test SMS.');
  }
}
