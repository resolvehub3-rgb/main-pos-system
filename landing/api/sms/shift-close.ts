import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../_lib/http.ts';
import {authorizeTenantAccess, isUuid} from '../_lib/sms-auth.ts';
import {getSmsDispatchConfig} from '../_lib/sms-env.ts';
import {triggerShiftClosingSms} from '../_lib/sms-service.ts';
import {BackendError} from '../_lib/supabase.ts';

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsDispatchConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  const parsed = await readJsonBody<Record<string, unknown>>(request, 16 * 1024);
  if (!parsed.ok) return parsed.response;

  const shiftId = typeof parsed.value.shiftId === 'string' ? parsed.value.shiftId.trim() : '';
  if (!isUuid(shiftId)) {
    return apiError(400, 'invalid_shift_id', 'A valid shift UUID is required.');
  }

  const tenantIdParam =
    typeof parsed.value.tenantId === 'string' ? parsed.value.tenantId.trim() : null;

  const auth = await authorizeTenantAccess(request, cfgRes.config, {
    requestedTenantId: tenantIdParam,
    allowedRoles: ['cashier', 'shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  try {
    const result = await triggerShiftClosingSms({
      cfg: cfgRes.config,
      tenantId: auth.context.tenantId,
      shiftId,
    });

    if (result.skipped) {
      return json({
        ok: true,
        skipped: true,
        reason: result.reason,
        log: result.log ?? null,
      });
    }

    if (!result.sent) {
      return json(
        {
          ok: false,
          skipped: false,
          error: result.error,
          log: result.log ?? null,
        },
        502,
      );
    }

    return json({
      ok: true,
      skipped: false,
      log: result.log ?? null,
    });
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'shift_closing_sms_error', err.message);
    }
    return apiError(500, 'shift_closing_sms_error', 'Failed to process shift closing SMS.');
  }
}
