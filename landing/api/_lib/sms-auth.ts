/**
 * Tenant-scoped authorization for SMS reporting API endpoints.
 *
 * Verifies the caller's Supabase Auth JWT via `requireSession`, then checks
 * authoritative `public.tenant_memberships` and `public.profiles` rows via
 * the service role so roles or tenant ownership are never trusted from the client.
 */

import type {CommerceConfig} from './env.ts';
import type {SmsBaseConfig} from './sms-env.ts';
import {apiError} from './http.ts';
import {requireSession, type AuthenticatedUser} from './session.ts';
import {selectRows} from './supabase.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

function asDbCfg(cfg: SmsBaseConfig): CommerceConfig {
  return {
    supabaseUrl: cfg.supabaseUrl,
    supabaseServiceRoleKey: cfg.supabaseServiceRoleKey,
    authJwtSecret: cfg.authJwtSecret,
    tablePrefix: '',
    moolreApiUser: '',
    moolreApiKey: '',
    moolreAccountNumber: '',
    moolreApiUrl: 'https://sandbox.moolre.com',
    moolreMode: 'sandbox',
    appBaseUrl: 'http://localhost:3000',
    installerBucket: 'installers',
    downloadLinkTtlSeconds: 300,
    checkoutEnabled: true,
    publishPrices: true,
    downloadAccessMode: 'entitlement',
  };
}

interface MembershipRow {
  tenant_id: string;
  role: 'super_admin' | 'shop_owner' | 'cashier';
  is_active: boolean;
}

interface ProfileRow {
  id: string;
  role: 'super_admin' | 'shop_owner' | 'cashier';
}

export interface AuthorizedTenantContext {
  user: AuthenticatedUser;
  tenantId: string;
  role: 'super_admin' | 'shop_owner' | 'cashier';
}

export type TenantAuthResult =
  | {ok: true; context: AuthorizedTenantContext}
  | {ok: false; response: Response};

export async function authorizeTenantAccess(
  request: Request,
  smsConfig: SmsBaseConfig,
  options: {
    requestedTenantId?: string | null;
    allowedRoles: Array<'super_admin' | 'shop_owner' | 'cashier'>;
  },
): Promise<TenantAuthResult> {
  const dbCfg = asDbCfg(smsConfig);
  const session = await requireSession(request, dbCfg);
  if (!session.ok) return session;

  const user = session.user;
  const requestedTenantId = options.requestedTenantId?.trim() || null;
  if (requestedTenantId !== null && !isUuid(requestedTenantId)) {
    return {
      ok: false,
      response: apiError(400, 'invalid_tenant_id', 'Invalid shop identifier.'),
    };
  }

  // Check if user is platform super_admin first
  const profiles = await selectRows<ProfileRow>(
    dbCfg,
    'profiles',
    `select=id,role&id=eq.${encodeURIComponent(user.userId)}&limit=1`,
  );
  const profile = profiles[0];
  if (profile?.role === 'super_admin') {
    if (!options.allowedRoles.includes('super_admin')) {
      return {
        ok: false,
        response: apiError(403, 'forbidden', 'Your role cannot perform this action.'),
      };
    }
    if (!requestedTenantId) {
      return {
        ok: false,
        response: apiError(400, 'tenant_required', 'Specify tenantId when acting as super admin.'),
      };
    }
    return {
      ok: true,
      context: {user, tenantId: requestedTenantId, role: 'super_admin'},
    };
  }

  // Look up active tenant_memberships for auth.uid()
  const tenantFilter = requestedTenantId
    ? `&tenant_id=eq.${encodeURIComponent(requestedTenantId)}`
    : '';
  const memberships = await selectRows<MembershipRow>(
    dbCfg,
    'tenant_memberships',
    `select=tenant_id,role,is_active&user_id=eq.${encodeURIComponent(
      user.userId,
    )}&is_active=eq.true${tenantFilter}&limit=5`,
  );

  if (memberships.length === 0) {
    return {
      ok: false,
      response: apiError(
        403,
        'forbidden_tenant',
        'You do not have active access to this shop workspace.',
      ),
    };
  }

  const membership = memberships[0];
  if (!options.allowedRoles.includes(membership.role)) {
    return {
      ok: false,
      response: apiError(
        403,
        'forbidden_role',
        'Only the shop owner can manage or view automated SMS reporting.',
      ),
    };
  }

  return {
    ok: true,
    context: {
      user,
      tenantId: membership.tenant_id,
      role: membership.role,
    },
  };
}
