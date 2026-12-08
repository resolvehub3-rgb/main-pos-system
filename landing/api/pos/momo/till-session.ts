import {getDatabaseConfig} from '../../_lib/env.ts';
import {apiError, json, notConfigured, readJsonBody} from '../../_lib/http.ts';
import {
  buildClearTillCookieHeader,
  buildTillCookieHeader,
  signTillSessionToken,
} from '../../_lib/pos-momo-auth.ts';
import {isUuid} from '../../_lib/sms-auth.ts';

function isHttpsRequest(request: Request): boolean {
  const proto = request.headers.get('x-forwarded-proto');
  if (proto) return proto.split(',')[0].trim().toLowerCase() === 'https';
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<Response> {
  const cfgRes = getDatabaseConfig(request);
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);
  const cfg = cfgRes.config;

  const bodyRes = await readJsonBody<{tenantId?: unknown; pin?: unknown}>(request, 8 * 1024);
  if (!bodyRes.ok) return bodyRes.response;

  const tenantId = typeof bodyRes.value.tenantId === 'string' ? bodyRes.value.tenantId.trim() : '';
  const pin = typeof bodyRes.value.pin === 'string' ? bodyRes.value.pin.trim() : '';

  if (!isUuid(tenantId)) {
    return apiError(400, 'invalid_tenant_id', 'Invalid shop identifier.');
  }
  if (!/^[0-9]{4,6}$/.test(pin)) {
    return apiError(400, 'invalid_pin', 'Enter a valid 5-digit cashier PIN.');
  }

  // Verify the PIN authoritatively via Supabase RPC using service role
  const rpcUrl = `${cfg.supabaseUrl}/rest/v1/rpc/verify_cashier_pin_by_code`;
  let rpcRes: Response;
  try {
    rpcRes = await fetch(rpcUrl, {
      method: 'POST',
      headers: {
        apikey: cfg.supabaseServiceRoleKey,
        authorization: `Bearer ${cfg.supabaseServiceRoleKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({p_tenant_id: tenantId, p_pin: pin}),
    });
  } catch {
    return apiError(503, 'backend_unreachable', 'Could not verify cashier PIN right now.');
  }

  const payload = (await rpcRes.json().catch(() => null)) as {
    status?: string;
    id?: string;
    tenant_id?: string;
    role?: string;
  } | null;

  if (!rpcRes.ok || !payload) {
    return apiError(502, 'pin_verify_failed', 'Cashier PIN verification failed.');
  }

  if (payload.status !== 'ok' || !payload.id || payload.role !== 'cashier') {
    const code = payload.status === 'locked' ? 429 : 401;
    return apiError(code, 'invalid_pin', 'Invalid or locked cashier PIN.');
  }

  const verifiedTenantId = payload.tenant_id || tenantId;
  const token = await signTillSessionToken(cfg, {
    userId: payload.id,
    tenantId: verifiedTenantId,
  });

  return new Response(JSON.stringify({token, tenantId: verifiedTenantId, userId: payload.id}), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'set-cookie': buildTillCookieHeader(token, isHttpsRequest(request)),
    },
  });
}

export async function DELETE(request: Request): Promise<Response> {
  return new Response(JSON.stringify({cleared: true}), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'set-cookie': buildClearTillCookieHeader(isHttpsRequest(request)),
    },
  });
}
