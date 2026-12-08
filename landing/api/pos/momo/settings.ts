import {getDatabaseConfig} from '../../_lib/env.ts';
import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../../_lib/http.ts';
import {authorizePosMomoAccess} from '../../_lib/pos-momo-auth.ts';
import {getPosMomoSettingsSafe, upsertPosMomoSettings} from '../../_lib/pos-momo-service.ts';
import {BackendError} from '../../_lib/supabase.ts';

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

  const cfgRes = getDatabaseConfig(request);
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  const auth = await authorizePosMomoAccess(request, cfgRes.config, {
    requestedTenantId: requestedTenant(request),
    allowedRoles: ['shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  try {
    const settings = await getPosMomoSettingsSafe(cfgRes.config, auth.context.tenantId);
    return json({settings});
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'momo_settings_error', err.message);
    }
    return apiError(500, 'momo_settings_error', 'Could not load Mobile Money checkout settings.');
  }
}

async function handleWrite(request: Request): Promise<Response> {
  const cfgRes = getDatabaseConfig(request);
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  const parsed = await readJsonBody<Record<string, unknown>>(request, 16 * 1024);
  if (!parsed.ok) return parsed.response;

  const auth = await authorizePosMomoAccess(request, cfgRes.config, {
    requestedTenantId: requestedTenant(request, parsed.value),
    allowedRoles: ['shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  try {
    const settings = await upsertPosMomoSettings(cfgRes.config, auth.context.tenantId, {
      enabled: typeof parsed.value.enabled === 'boolean' ? parsed.value.enabled : undefined,
      usePlatformFallback:
        typeof parsed.value.usePlatformFallback === 'boolean'
          ? parsed.value.usePlatformFallback
          : undefined,
      moolreApiUser:
        typeof parsed.value.moolreApiUser === 'string' ? parsed.value.moolreApiUser : undefined,
      moolreApiKey:
        typeof parsed.value.moolreApiKey === 'string' ? parsed.value.moolreApiKey : undefined,
      moolreAccountNumber:
        typeof parsed.value.moolreAccountNumber === 'string'
          ? parsed.value.moolreAccountNumber
          : undefined,
      moolreWebhookSecret:
        typeof parsed.value.moolreWebhookSecret === 'string'
          ? parsed.value.moolreWebhookSecret
          : undefined,
      clearCustomCredentials: parsed.value.clearCustomCredentials === true,
    });
    return json({settings});
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'momo_settings_error', err.message);
    }
    return apiError(500, 'momo_settings_error', 'Could not save Mobile Money checkout settings.');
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
