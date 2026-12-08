/**
 * Account lifecycle SMS notifications (Super-Admin registration alerts &
 * approved Shop Owner "My Account" login link alerts) via SasuSync API v1.
 *
 * SECURITY INVARIANTS:
 *  - Only server-resolved Super-Admin phone numbers receive registration alerts
 *    (browser callers can never supply or override the destination phone).
 *  - Approval SMS endpoint checks the caller's session and confirms Super-Admin
 *    authority via `admin_users` / `profiles.role = 'super_admin'` before
 *    reading the target owner's registered phone number or sending SMS.
 *  - Deterministic Idempotency-Key prevents duplicate SMS billing on retries.
 *  - Missing SasuSync credentials degrade cleanly with `{smsSent: false}` so
 *    registration and approval workflows never fail closed over optional SMS.
 */

import {normalizeGhanaPhone} from '../../../src/lib/smsReporting.ts';
import type {CommerceConfig} from './env.ts';
import {readEnv, readFlag} from './env.ts';
import {sendSasuSyncReportSms, type FetchLike} from './sasusync-client.ts';
import type {SmsDispatchConfig} from './sms-env.ts';
import {BackendError, selectRows} from './supabase.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SasuSyncCreds {
  sasusyncApiKey: string;
  sasusyncBaseUrl: string;
  sasusyncSenderId: string;
  sasusyncSandbox: boolean;
}

function normalizeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' &&
      url.hostname !== 'localhost' &&
      url.hostname !== '127.0.0.1'
    ) {
      return null;
    }
    return url.origin + (url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, ''));
  } catch {
    return null;
  }
}

export function resolveAccountSmsDispatchConfig(dbCfg: CommerceConfig): SmsDispatchConfig | null {
  const apiKey = readEnv('SASUSYNC_API_KEY');
  if (!apiKey) return null;

  const rawBaseUrl =
    readEnv('SASUSYNC_API_URL') ?? readEnv('SASUSYNC_BASE_URL') ?? 'https://sms.sasusync.com';
  const baseUrl = normalizeHttpUrl(rawBaseUrl);
  if (!baseUrl) return null;

  const senderRaw = (readEnv('SASUSYNC_SENDER_ID') ?? 'SamTillPOS').trim();
  const senderId = senderRaw.slice(0, 11) || 'SamTillPOS';

  return {
    supabaseUrl: dbCfg.supabaseUrl,
    supabaseServiceRoleKey: dbCfg.supabaseServiceRoleKey,
    authJwtSecret: dbCfg.authJwtSecret,
    sasusyncApiKey: apiKey,
    sasusyncBaseUrl: baseUrl,
    sasusyncSenderId: senderId,
    sasusyncSandbox: readFlag('SASUSYNC_SANDBOX', false),
  };
}

export interface AuthAdminUserDetail {
  id: string;
  email?: string;
  createdAt?: string;
  emailConfirmedAt: string | null;
  fullName?: string;
  phone?: string;
  shopName?: string;
  shopAddress?: string;
}

const cleanOpt = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

export async function fetchAuthUserDetail(
  cfg: CommerceConfig,
  userId: string,
  fetchImpl: FetchLike = fetch,
): Promise<AuthAdminUserDetail | null> {
  if (!UUID_RE.test(userId)) return null;
  const url = `${cfg.supabaseUrl}/auth/v1/admin/users/${userId}`;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        apikey: cfg.supabaseServiceRoleKey,
        authorization: `Bearer ${cfg.supabaseServiceRoleKey}`,
      },
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;

  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!data || typeof data.id !== 'string') return null;

  const meta = (
    data.user_metadata && typeof data.user_metadata === 'object' ? data.user_metadata : {}
  ) as Record<string, unknown>;

  return {
    id: data.id,
    email: cleanOpt(data.email),
    createdAt: cleanOpt(data.created_at),
    emailConfirmedAt: cleanOpt(data.email_confirmed_at) ?? null,
    fullName: cleanOpt(meta.full_name) ?? cleanOpt(meta.name),
    phone: cleanOpt(meta.phone),
    shopName: cleanOpt(meta.shop_name),
    shopAddress: cleanOpt(meta.shop_address),
  };
}

export async function verifyIsSuperAdmin(cfg: CommerceConfig, userId: string): Promise<boolean> {
  if (!UUID_RE.test(userId)) return false;

  try {
    const adminRows = await selectRows<{user_id?: string}>(
      cfg,
      'admin_users',
      `select=user_id&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
    );
    if (adminRows.length > 0) return true;
  } catch (err) {
    // Commerce/POS project may not have `admin_users` or may rely on `profiles.role`.
    if (!(err instanceof BackendError && (err.status === 404 || err.status === 400))) {
      throw err;
    }
  }

  try {
    const profileRows = await selectRows<{id?: string; role?: string}>(
      cfg,
      'profiles',
      `select=id,role&id=eq.${encodeURIComponent(userId)}&limit=1`,
    );
    if (profileRows[0]?.role === 'super_admin') return true;
  } catch (err) {
    if (!(err instanceof BackendError && (err.status === 404 || err.status === 400))) {
      throw err;
    }
  }

  return false;
}

export interface ResolvedPhone {
  e164: string;
  sasusync: string;
}

export async function resolveSuperAdminPhones(
  cfg: CommerceConfig,
  fetchImpl: FetchLike = fetch,
): Promise<ResolvedPhone[]> {
  const seen = new Map<string, ResolvedPhone>();

  const addRaw = (raw: string | undefined | null) => {
    if (!raw) return;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const check = normalizeGhanaPhone(trimmed);
      if (check.ok && !seen.has(check.e164)) {
        seen.set(check.e164, {e164: check.e164, sasusync: check.sasusync});
      }
    }
  };

  addRaw(readEnv('SUPER_ADMIN_PHONE'));
  addRaw(readEnv('ADMIN_ALERT_PHONE'));

  const adminIds = new Set<string>();

  try {
    const adminRows = await selectRows<{user_id?: string}>(
      cfg,
      'admin_users',
      'select=user_id&limit=10',
    );
    for (const row of adminRows) {
      if (typeof row.user_id === 'string' && UUID_RE.test(row.user_id)) {
        adminIds.add(row.user_id);
      }
    }
  } catch {
    // Optional table depending on schema.
  }

  try {
    const superProfiles = await selectRows<{id?: string; phone?: string}>(
      cfg,
      'profiles',
      'select=id,phone&role=eq.super_admin&limit=10',
    );
    for (const row of superProfiles) {
      addRaw(row.phone);
      if (typeof row.id === 'string' && UUID_RE.test(row.id)) {
        adminIds.add(row.id);
      }
    }
  } catch {
    // `role` column may not exist on standalone commerce profiles.
  }

  for (const adminId of adminIds) {
    try {
      const prof = await selectRows<{phone?: string}>(
        cfg,
        'profiles',
        `select=phone&id=eq.${encodeURIComponent(adminId)}&limit=1`,
      );
      addRaw(prof[0]?.phone);
    } catch {
      // Ignore profile lookup errors.
    }

    const authUser = await fetchAuthUserDetail(cfg, adminId, fetchImpl);
    addRaw(authUser?.phone);
  }

  return Array.from(seen.values());
}

export function formatSuperAdminRegistrationSms(params: {
  appBaseUrl: string;
  fullName: string;
  email: string;
  phone: string;
  shopName: string;
  shopAddress?: string;
}): string {
  const base = params.appBaseUrl.replace(/\/+$/, '');
  const loginUrl = `${base}/#/login?next=admin`;
  const shopLine = params.shopAddress
    ? `${params.shopName} (${params.shopAddress})`
    : params.shopName;
  const ownerContact = params.phone || params.email;

  return [
    'SamTill POS: New shop registration awaiting approval.',
    `Shop: ${shopLine}`,
    `Owner: ${params.fullName} (${ownerContact})`,
    `Review & approve: ${loginUrl}`,
  ].join('\n');
}

export function formatOwnerApprovedSms(params: {
  appBaseUrl: string;
  fullName?: string;
  shopName?: string;
}): string {
  const base = params.appBaseUrl.replace(/\/+$/, '');
  const accountLoginUrl = `${base}/#/login?next=account`;
  const who = params.fullName ? `Hi ${params.fullName}, your ` : 'Your ';
  const shop = params.shopName ? `${params.shopName} ` : '';

  return [
    `SamTill POS: ${who}${shop}account is APPROVED!`,
    'Sign in to My Account to download SamTill-POS-Setup.exe (on your owner or cashier computer), open Owner Dashboard, or install the app:',
    accountLoginUrl,
  ].join('\n');
}

export async function dispatchSuperAdminRegistrationAlert(params: {
  cfg: CommerceConfig;
  userId?: string;
  email: string;
  fullName: string;
  phone: string;
  shopName: string;
  shopAddress?: string;
  fetchImpl?: FetchLike;
}): Promise<{smsSent: boolean; recipients: number; reason?: string; error?: string}> {
  const dispatchCfg = resolveAccountSmsDispatchConfig(params.cfg);
  if (!dispatchCfg) {
    return {smsSent: false, recipients: 0, reason: 'sms_not_configured'};
  }

  const adminPhones = await resolveSuperAdminPhones(params.cfg, params.fetchImpl);
  if (adminPhones.length === 0) {
    return {smsSent: false, recipients: 0, reason: 'super_admin_phone_missing'};
  }

  const normalizedOwnerPhone = params.phone ? normalizeGhanaPhone(params.phone) : null;
  const displayPhone = normalizedOwnerPhone?.ok ? normalizedOwnerPhone.e164 : params.phone;

  const message = formatSuperAdminRegistrationSms({
    appBaseUrl: params.cfg.appBaseUrl,
    fullName: params.fullName,
    email: params.email,
    phone: displayPhone,
    shopName: params.shopName,
    shopAddress: params.shopAddress,
  });

  const subjectKey = (params.userId || params.email).toLowerCase().replace(/[^a-z0-9_-]/g, '');
  let sentCount = 0;
  let lastError: string | undefined;

  for (const adminPhone of adminPhones) {
    const res = await sendSasuSyncReportSms({
      config: dispatchCfg,
      recipient: adminPhone.sasusync,
      message,
      baseIdempotencyKey: `acct-reg-admin-${subjectKey}-${adminPhone.sasusync}`.slice(0, 220),
      metadata: {
        event: 'registration_admin_alert',
        user_id: params.userId ?? null,
        shop_name: params.shopName,
      },
      fetchImpl: params.fetchImpl,
    });
    if (res.ok) {
      sentCount += 1;
    } else if (res.error) {
      lastError = res.error;
    }
  }

  if (sentCount === 0) {
    return {
      smsSent: false,
      recipients: adminPhones.length,
      reason: 'sms_delivery_failed',
      error: lastError,
    };
  }

  return {smsSent: true, recipients: sentCount};
}

export async function dispatchOwnerApprovalAlert(params: {
  cfg: CommerceConfig;
  ownerPhoneRaw: string;
  userId: string;
  fullName?: string;
  shopName?: string;
  fetchImpl?: FetchLike;
}): Promise<{smsSent: boolean; recipientPhone?: string; reason?: string; error?: string}> {
  const dispatchCfg = resolveAccountSmsDispatchConfig(params.cfg);
  if (!dispatchCfg) {
    return {smsSent: false, reason: 'sms_not_configured'};
  }

  const phoneCheck = normalizeGhanaPhone(params.ownerPhoneRaw);
  if (!phoneCheck.ok) {
    return {smsSent: false, reason: 'owner_phone_missing_or_invalid'};
  }

  const message = formatOwnerApprovedSms({
    appBaseUrl: params.cfg.appBaseUrl,
    fullName: params.fullName,
    shopName: params.shopName,
  });

  const res = await sendSasuSyncReportSms({
    config: dispatchCfg,
    recipient: phoneCheck.sasusync,
    message,
    baseIdempotencyKey: `acct-approved-owner-${params.userId}-${phoneCheck.sasusync}`.slice(0, 220),
    metadata: {
      event: 'account_approved_owner_sms',
      user_id: params.userId,
      shop_name: params.shopName ?? null,
    },
    fetchImpl: params.fetchImpl,
  });

  if (!res.ok) {
    return {
      smsSent: false,
      recipientPhone: phoneCheck.e164,
      reason: 'sms_delivery_failed',
      error: res.error,
    };
  }

  return {smsSent: true, recipientPhone: phoneCheck.e164};
}
