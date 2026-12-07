import {constantTimeEquals} from '../_lib/codec.ts';
import {
  apiError,
  bearerToken,
  json,
  methodGuard,
  notConfigured,
} from '../_lib/http.ts';
import {authorizeTenantAccess} from '../_lib/sms-auth.ts';
import {getSmsDispatchConfig} from '../_lib/sms-env.ts';
import {runScheduledSmsReports} from '../_lib/sms-service.ts';
import {BackendError} from '../_lib/supabase.ts';

function isAuthorizedCron(request: Request, cronSecret: string | undefined): boolean {
  if (!cronSecret) return false;
  const headerSecret = request.headers.get('x-cron-secret')?.trim();
  const bearer = bearerToken(request);
  const candidate = headerSecret || bearer;
  if (!candidate) return false;
  return constantTimeEquals(candidate, cronSecret);
}

async function handleScheduled(request: Request): Promise<Response> {
  const cfgRes = getSmsDispatchConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  let tenantIdFilter: string | undefined;
  let reportTypeFilter: 'DAILY_SUMMARY' | 'MONTHLY_SUMMARY' | undefined;
  try {
    const url = new URL(request.url, 'http://localhost');
    const t = url.searchParams.get('tenantId')?.trim();
    if (t) tenantIdFilter = t;
    const rt = url.searchParams.get('reportType')?.trim();
    if (rt === 'DAILY_SUMMARY' || rt === 'MONTHLY_SUMMARY') {
      reportTypeFilter = rt;
    }
  } catch {
    // ignore URL errors
  }

  const cronAuthorized = isAuthorizedCron(request, cfgRes.config.cronSecret);
  if (!cronAuthorized) {
    // Allow an authenticated shop_owner to manually run due reports strictly for their own shop
    const auth = await authorizeTenantAccess(request, cfgRes.config, {
      requestedTenantId: tenantIdFilter ?? null,
      allowedRoles: ['shop_owner', 'super_admin'],
    });
    if (!auth.ok) {
      if (!cfgRes.config.cronSecret) {
        return apiError(
          503,
          'cron_not_configured',
          'CRON_SECRET is not configured on the server.',
        );
      }
      return auth.response;
    }
    tenantIdFilter = auth.context.tenantId;
  }

  try {
    const summary = await runScheduledSmsReports({
      cfg: cfgRes.config,
      tenantIdFilter,
      reportTypeFilter,
    });
    return json({ok: true, summary});
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'scheduled_sms_error', err.message);
    }
    return apiError(500, 'scheduled_sms_error', 'Scheduled SMS report run failed.');
  }
}

export async function GET(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'GET');
  if (wrongMethod) return wrongMethod;
  return handleScheduled(request);
}

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;
  return handleScheduled(request);
}
