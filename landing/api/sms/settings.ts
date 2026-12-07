import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../_lib/http.ts';
import {authorizeTenantAccess} from '../_lib/sms-auth.ts';
import {getSmsBaseConfig} from '../_lib/sms-env.ts';
import {getSmsSettings, upsertSmsSettings} from '../_lib/sms-service.ts';
import {BackendError} from '../_lib/supabase.ts';

function requestedTenant(request: Request, body?: Record<string, unknown>): string | null {
  try {
    const url = new URL(request.url, 'http://localhost');
    const q = url.searchParams.get('tenantId');
    if (q) return q;
  } catch {
    // ignore invalid URL
  }
  return typeof body?.tenantId === 'string' ? body.tenantId : null;
}

export async function GET(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'GET');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsBaseConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  const auth = await authorizeTenantAccess(request, cfgRes.config, {
    requestedTenantId: requestedTenant(request),
    allowedRoles: ['shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  try {
    const settings = await getSmsSettings(cfgRes.config, auth.context.tenantId);
    return json({settings});
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'sms_settings_error', err.message);
    }
    return apiError(500, 'sms_settings_error', 'Could not load SMS reporting settings.');
  }
}

async function handleWrite(request: Request): Promise<Response> {
  const cfgRes = getSmsBaseConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  const parsed = await readJsonBody<Record<string, unknown>>(request, 16 * 1024);
  if (!parsed.ok) return parsed.response;

  const auth = await authorizeTenantAccess(request, cfgRes.config, {
    requestedTenantId: requestedTenant(request, parsed.value),
    allowedRoles: ['shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  try {
    const settings = await upsertSmsSettings(cfgRes.config, auth.context.tenantId, {
      recipient_phone:
        typeof parsed.value.recipient_phone === 'string'
          ? parsed.value.recipient_phone
          : undefined,
      shift_closing_enabled:
        typeof parsed.value.shift_closing_enabled === 'boolean'
          ? parsed.value.shift_closing_enabled
          : undefined,
      daily_summary_enabled:
        typeof parsed.value.daily_summary_enabled === 'boolean'
          ? parsed.value.daily_summary_enabled
          : undefined,
      monthly_summary_enabled:
        typeof parsed.value.monthly_summary_enabled === 'boolean'
          ? parsed.value.monthly_summary_enabled
          : undefined,
      daily_report_time:
        typeof parsed.value.daily_report_time === 'string'
          ? parsed.value.daily_report_time
          : undefined,
      timezone: typeof parsed.value.timezone === 'string' ? parsed.value.timezone : undefined,
    });
    return json({settings});
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'sms_settings_error', err.message);
    }
    return apiError(500, 'sms_settings_error', 'Could not save SMS reporting settings.');
  }
}

export async function PUT(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'PUT');
  if (wrongMethod) return wrongMethod;
  return handleWrite(request);
}

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;
  return handleWrite(request);
}
