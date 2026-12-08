import type {GhanaMomoChannel} from '../../../../src/lib/ghanaMomo.ts';
import {getDatabaseConfig} from '../../_lib/env.ts';
import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../../_lib/http.ts';
import {authorizePosMomoAccess} from '../../_lib/pos-momo-auth.ts';
import {initiatePosMomoPrompt} from '../../_lib/pos-momo-service.ts';
import {BackendError} from '../../_lib/supabase.ts';

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getDatabaseConfig(request);
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  const parsed = await readJsonBody<Record<string, unknown>>(request, 16 * 1024);
  if (!parsed.ok) return parsed.response;

  const requestedTenantId =
    typeof parsed.value.tenantId === 'string' ? parsed.value.tenantId : null;

  const auth = await authorizePosMomoAccess(request, cfgRes.config, {
    requestedTenantId,
    allowedRoles: ['cashier', 'shop_owner', 'super_admin'],
  });
  if (!auth.ok) return auth.response;

  const customerPhone =
    typeof parsed.value.customerPhone === 'string' ? parsed.value.customerPhone : '';
  const amountPesewasRaw = parsed.value.amountPesewas;
  const amountPesewas =
    typeof amountPesewasRaw === 'number' && Number.isInteger(amountPesewasRaw)
      ? amountPesewasRaw
      : typeof parsed.value.amountGhs === 'number' && Number.isFinite(parsed.value.amountGhs)
        ? Math.round(parsed.value.amountGhs * 100)
        : 0;

  const channelRaw =
    typeof parsed.value.channel === 'string' && parsed.value.channel.trim()
      ? (parsed.value.channel.trim().toUpperCase() as GhanaMomoChannel)
      : undefined;

  try {
    const transaction = await initiatePosMomoPrompt(cfgRes.config, {
      tenantId: auth.context.tenantId,
      cashierId: auth.context.user.userId,
      shiftId: typeof parsed.value.shiftId === 'string' ? parsed.value.shiftId : null,
      shopName: typeof parsed.value.shopName === 'string' ? parsed.value.shopName : undefined,
      customerPhone,
      amountMinor: amountPesewas,
      channel: channelRaw,
      reference:
        typeof parsed.value.reference === 'string' ? parsed.value.reference : undefined,
      otpCode: typeof parsed.value.otpCode === 'string' ? parsed.value.otpCode : undefined,
      sessionId:
        typeof parsed.value.sessionId === 'string' ? parsed.value.sessionId : undefined,
    });

    return json({transaction});
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'momo_initiate_failed', err.message);
    }
    return apiError(500, 'momo_initiate_failed', 'Could not send MoMo payment prompt.');
  }
}
