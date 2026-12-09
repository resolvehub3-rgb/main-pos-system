/**
 * POST /api/pos/provision-staff — creates a Supabase Auth login and links the
 * staff member to the shop's profiles, tenant_memberships, and users roster.
 *
 * Mirrors `supabase/functions/provision-staff/index.ts` inside the first-party
 * Node/Vercel API so shop owners can add cashiers and co-owners even when the
 * Supabase Edge Function has not been deployed separately.
 *
 * Security:
 *  - Requires a valid Supabase Auth Bearer token (`requireSession`).
 *  - Verifies the caller is an active `shop_owner` of the target `tenant_id`
 *    in `public.tenant_memberships`.
 *  - Only accepts `cashier` or `shop_owner` roles (never `super_admin`).
 *  - Keeps `SUPABASE_SERVICE_ROLE_KEY` strictly server-side and rolls back
 *    created records if any step fails.
 */

import type {CommerceConfig} from '../_lib/env.ts';
import {
  apiError,
  json,
  methodGuard,
  notConfigured,
  readJsonBody,
} from '../_lib/http.ts';
import {requireSession} from '../_lib/session.ts';
import {isUuid} from '../_lib/sms-auth.ts';
import {getSmsBaseConfig, type SmsBaseConfig} from '../_lib/sms-env.ts';
import {deleteRows, selectRows, upsertRow} from '../_lib/supabase.ts';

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
}

interface TenantRow {
  id: string;
  name: string;
}

interface AdminCreateUserResponse {
  id?: unknown;
  created_at?: unknown;
  code?: unknown;
  error_code?: unknown;
  msg?: unknown;
  message?: unknown;
}

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsBaseConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);
  const cfg = cfgRes.config;
  const dbCfg = asDbCfg(cfg);

  const session = await requireSession(request, dbCfg);
  if (!session.ok) return session.response;

  const parsed = await readJsonBody<Record<string, unknown>>(request, 16 * 1024);
  if (!parsed.ok) return parsed.response;
  const input = parsed.value;

  const tenantId = typeof input.tenant_id === 'string' ? input.tenant_id.trim() : '';
  const fullName = typeof input.full_name === 'string' ? input.full_name.trim() : '';
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  const role = input.role;

  if (
    !isUuid(tenantId) ||
    !fullName ||
    fullName.length > 120 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254 ||
    phone.length > 40 ||
    password.length < 6 ||
    password.length > 128 ||
    (role !== 'cashier' && role !== 'shop_owner')
  ) {
    return apiError(
      400,
      'invalid_staff_details',
      'Check the staff name, email, role, and password and try again.',
    );
  }

  let isOwner = false;
  try {
    const memberships = await selectRows<MembershipRow>(
      dbCfg,
      'tenant_memberships',
      `select=tenant_id&tenant_id=eq.${encodeURIComponent(tenantId)}&user_id=eq.${encodeURIComponent(
        session.user.userId,
      )}&role=eq.shop_owner&is_active=eq.true&limit=1`,
    );
    isOwner = memberships.length > 0;
  } catch (err) {
    console.error(
      `provision-staff: could not verify owner ${session.user.userId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return apiError(503, 'verification_unavailable', 'Could not verify shop ownership. Please retry.');
  }

  if (!isOwner) {
    return apiError(403, 'forbidden', 'Only this shop’s owner can add staff.');
  }

  let tenantName = '';
  try {
    const tenants = await selectRows<TenantRow>(
      dbCfg,
      'tenants',
      `select=id,name&id=eq.${encodeURIComponent(tenantId)}&limit=1`,
    );
    if (!tenants[0]) {
      return apiError(404, 'tenant_not_found', 'Could not load the shop details. Please retry.');
    }
    tenantName = tenants[0].name;
  } catch (err) {
    console.error(
      `provision-staff: could not load tenant ${tenantId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return apiError(503, 'tenant_unavailable', 'Could not load the shop details. Please retry.');
  }

  let createdUserId = '';
  let createdAt = new Date().toISOString();
  try {
    const authRes = await fetch(`${cfg.supabaseUrl}/auth/v1/admin/users`, {
      method: 'POST',
      headers: {
        apikey: cfg.supabaseServiceRoleKey,
        authorization: `Bearer ${cfg.supabaseServiceRoleKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        user_metadata: {
          full_name: fullName,
          phone,
          role,
        },
      }),
    });

    const text = await authRes.text();
    let payload: AdminCreateUserResponse | null = null;
    if (text !== '') {
      try {
        payload = JSON.parse(text) as AdminCreateUserResponse;
      } catch {
        payload = null;
      }
    }

    if (!authRes.ok || typeof payload?.id !== 'string' || !payload.id) {
      const codeRaw =
        typeof payload?.code === 'string'
          ? payload.code
          : typeof payload?.error_code === 'string'
            ? payload.error_code
            : '';
      const msgRaw =
        typeof payload?.message === 'string'
          ? payload.message
          : typeof payload?.msg === 'string'
            ? payload.msg
            : '';
      if (
        codeRaw === 'email_exists' ||
        authRes.status === 409 ||
        /already/i.test(msgRaw)
      ) {
        return apiError(
          409,
          'email_exists',
          'That email already has a login. Use a different email address.',
        );
      }
      console.error(`provision-staff: auth.admin.createUser failed (${authRes.status}): ${msgRaw}`);
      return apiError(
        400,
        'auth_create_failed',
        'Could not create the staff login. Check the email and password and retry.',
      );
    }

    createdUserId = payload.id;
    if (typeof payload.created_at === 'string' && payload.created_at) {
      createdAt = payload.created_at;
    }
  } catch (err) {
    console.error(
      `provision-staff: auth endpoint unreachable: ${err instanceof Error ? err.message : String(err)}`,
    );
    return apiError(
      503,
      'auth_unreachable',
      'Could not reach the login service. Check your connection and retry.',
    );
  }

  let failure: string | null = null;

  try {
    await upsertRow(
      dbCfg,
      'profiles',
      {
        id: createdUserId,
        full_name: fullName,
        email,
        phone: phone || null,
        role,
      },
      'id',
    );
  } catch (err) {
    failure = 'Could not create this staff profile.';
    console.error(
      `provision-staff: profile upsert failed for ${createdUserId}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!failure) {
    try {
      await upsertRow(
        dbCfg,
        'tenant_memberships',
        {
          tenant_id: tenantId,
          user_id: createdUserId,
          role,
          is_active: true,
        },
        'tenant_id,user_id',
      );
    } catch (err) {
      failure = 'Could not add this login to the shop.';
      console.error(
        `provision-staff: membership upsert failed for ${createdUserId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (!failure) {
    try {
      await upsertRow(
        dbCfg,
        'users',
        {
          id: createdUserId,
          tenant_id: tenantId,
          shop_name: tenantName,
          full_name: fullName,
          email,
          phone: phone || null,
          role,
          is_active: true,
          created_at: createdAt,
        },
        'id',
      );
    } catch (err) {
      failure = 'Could not add this login to the shop roster.';
      console.error(
        `provision-staff: users upsert failed for ${createdUserId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (failure) {
    let rollbackFailed = false;
    const idFilter = `id=eq.${encodeURIComponent(createdUserId)}`;

    try {
      await deleteRows(dbCfg, 'users', idFilter);
    } catch (err) {
      rollbackFailed = true;
      console.error(`provision-staff: rollback users failed for ${createdUserId}:`, err);
    }

    try {
      await deleteRows(
        dbCfg,
        'tenant_memberships',
        `tenant_id=eq.${encodeURIComponent(tenantId)}&user_id=eq.${encodeURIComponent(createdUserId)}`,
      );
    } catch (err) {
      rollbackFailed = true;
      console.error(`provision-staff: rollback membership failed for ${createdUserId}:`, err);
    }

    try {
      await deleteRows(dbCfg, 'profiles', idFilter);
    } catch (err) {
      rollbackFailed = true;
      console.error(`provision-staff: rollback profile failed for ${createdUserId}:`, err);
    }

    try {
      const delRes = await fetch(
        `${cfg.supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(createdUserId)}`,
        {
          method: 'DELETE',
          headers: {
            apikey: cfg.supabaseServiceRoleKey,
            authorization: `Bearer ${cfg.supabaseServiceRoleKey}`,
          },
        },
      );
      if (!delRes.ok && delRes.status !== 404) {
        rollbackFailed = true;
        console.error(`provision-staff: rollback auth user ${createdUserId} returned ${delRes.status}`);
      }
    } catch (err) {
      rollbackFailed = true;
      console.error(`provision-staff: rollback auth user ${createdUserId} threw:`, err);
    }

    if (rollbackFailed) {
      return apiError(
        500,
        'rollback_failed',
        'Staff setup did not finish and could not be rolled back. Contact support before retrying.',
      );
    }
    return apiError(500, 'staff_link_failed', `${failure} No login was kept; please retry.`);
  }

  return json({user_id: createdUserId}, 200);
}
