import {asPosDbCfg, signExpenseQrToken} from '../../_lib/expense-qr.ts';
import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../../_lib/http.ts';
import {authorizePosMomoAccess} from '../../_lib/pos-momo-auth.ts';
import {isUuid} from '../../_lib/sms-auth.ts';
import {getSmsBaseConfig} from '../../_lib/sms-env.ts';
import {selectRows} from '../../_lib/supabase.ts';

interface TenantNameRow {
  id: string;
  name: string;
}

interface UserRosterRow {
  id: string;
  full_name?: string;
  role: string;
  is_active: boolean;
}

interface MembershipRow {
  user_id: string;
  role: string;
  is_active: boolean;
}

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsBaseConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);
  const cfg = cfgRes.config;
  const dbCfg = asPosDbCfg(cfg);

  const parsed = await readJsonBody<Record<string, unknown>>(request, 8 * 1024);
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;

  const requestedTenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : null;
  const requestedUserId = typeof body.userId === 'string' ? body.userId.trim() : null;
  const fallbackCashierName =
    typeof body.cashierName === 'string' && body.cashierName.trim()
      ? body.cashierName.trim()
      : 'Cashier';

  let tenantId = '';
  let userId = '';
  let shopName = 'SamTill Shop';
  let cashierName = fallbackCashierName;

  const auth = await authorizePosMomoAccess(request, dbCfg, {
    requestedTenantId,
    allowedRoles: ['cashier', 'shop_owner', 'super_admin'],
  });

  if (auth.ok) {
    tenantId = auth.context.tenantId;
    userId = auth.context.user.userId;
  } else if (
    auth.response.status === 401 &&
    request.headers.get('x-requested-with') === 'SamTill-POS' &&
    requestedTenantId &&
    requestedUserId &&
    isUuid(requestedTenantId) &&
    isUuid(requestedUserId)
  ) {
    // Allow an already-signed-in Cashier POS session (e.g., restored from local till state
    // without a fresh JWT/cookie) once we verify the cashier/owner is active for this shop.
    const tenants = await selectRows<TenantNameRow>(
      dbCfg,
      'tenants',
      `select=id,name&id=eq.${encodeURIComponent(requestedTenantId)}&limit=1`,
    );
    if (!tenants[0]?.id) {
      return apiError(403, 'forbidden_tenant', 'Shop workspace could not be verified.');
    }
    shopName = tenants[0].name || shopName;

    const users = await selectRows<UserRosterRow>(
      dbCfg,
      'users',
      `select=id,full_name,role,is_active&id=eq.${encodeURIComponent(requestedUserId)}&tenant_id=eq.${encodeURIComponent(requestedTenantId)}&limit=1`,
    );
    const activeUser = users[0];
    if (
      activeUser &&
      activeUser.is_active &&
      (activeUser.role === 'cashier' || activeUser.role === 'shop_owner' || activeUser.role === 'super_admin')
    ) {
      tenantId = requestedTenantId;
      userId = requestedUserId;
      if (activeUser.full_name) {
        cashierName = activeUser.full_name;
      }
    } else {
      const memberships = await selectRows<MembershipRow>(
        dbCfg,
        'tenant_memberships',
        `select=user_id,role,is_active&user_id=eq.${encodeURIComponent(requestedUserId)}&tenant_id=eq.${encodeURIComponent(requestedTenantId)}&limit=1`,
      );
      const member = memberships[0];
      if (
        !member ||
        !member.is_active ||
        (member.role !== 'cashier' && member.role !== 'shop_owner')
      ) {
        return apiError(401, 'authentication_required', 'Active shop staff session could not be verified.');
      }
      tenantId = requestedTenantId;
      userId = requestedUserId;
    }
  } else {
    return auth.response;
  }

  const shiftId = typeof body.shiftId === 'string' && isUuid(body.shiftId.trim())
    ? body.shiftId.trim()
    : null;

  if (shopName === 'SamTill Shop') {
    try {
      const tenants = await selectRows<TenantNameRow>(
        dbCfg,
        'tenants',
        `select=id,name&id=eq.${encodeURIComponent(tenantId)}&limit=1`,
      );
      if (tenants[0]?.name) {
        shopName = tenants[0].name;
      }
    } catch {
      // Non-fatal: use fallback shop name
    }
  }

  if (cashierName === fallbackCashierName) {
    try {
      const users = await selectRows<UserRosterRow>(
        dbCfg,
        'users',
        `select=id,full_name&id=eq.${encodeURIComponent(userId)}&limit=1`,
      );
      if (users[0]?.full_name) {
        cashierName = users[0].full_name;
      }
    } catch {
      // Non-fatal: use fallback cashier name
    }
  }

  if (!isUuid(tenantId)) {
    return apiError(400, 'invalid_tenant_id', 'Valid shop ID is required.');
  }

  const signed = await signExpenseQrToken(cfg, {
    tenantId,
    userId,
    cashierName,
    shopName,
    shiftId,
  });

  return json({
    token: signed.token,
    expiresAt: signed.expiresAt,
    shopName,
    cashierName,
  });
}
