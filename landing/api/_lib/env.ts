/**
 * Server-side configuration for the SamTill commerce API.
 *
 * SAFETY RULES ENFORCED HERE
 * 1. Secret values are read from server process environment ONLY. Secrets
 *    never use the `VITE_` prefix and are never returned to browsers.
 * 2. Moolre defaults to SANDBOX mode (`https://sandbox.moolre.com`) unless
 *    the operator explicitly sets ALLOW_LIVE_PAYMENTS=true.
 * 3. Missing or invalid configuration makes endpoints fail closed with HTTP 503.
 * 4. Supports both a unified Supabase project (`SUPABASE_URL` / `VITE_SUPABASE_URL`
 *    + `SUPABASE_SERVICE_ROLE_KEY` using `commerce_*` tables) and a separate
 *    commerce Supabase project (`SUPABASE_COMMERCE_URL` +
 *    `SUPABASE_COMMERCE_SERVICE_ROLE_KEY`).
 */

export type EnvBag = Record<string, string | undefined>;

function runtimeEnv(): EnvBag {
  const scope = globalThis as {process?: {env?: EnvBag}};
  return scope.process?.env ?? {};
}

export function readEnv(name: string): string | undefined {
  const raw = runtimeEnv()[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function readFlag(name: string, defaultValue = false): boolean {
  const raw = readEnv(name);
  if (raw === undefined) return defaultValue;
  return raw.toLowerCase() === 'true';
}

export type DownloadAccessMode = 'entitlement' | 'verified_account';

export const MOOLRE_SANDBOX_URL = 'https://sandbox.moolre.com';
export const MOOLRE_LIVE_URL = 'https://api.moolre.com';

export interface CommerceConfig {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  /** Optional HS256 secret; when omitted or asymmetric, /auth/v1/user is used. */
  authJwtSecret?: string;
  /** Table prefix: `'commerce_'` on unified POS DB, `''` on standalone commerce DB. */
  tablePrefix: string;
  moolreApiUser: string;
  moolreApiKey: string;
  moolreAccountNumber: string;
  moolreWebhookSecret?: string;
  moolreApiUrl: string;
  moolreMode: 'sandbox' | 'live';
  appBaseUrl: string;
  installerBucket: string;
  installerObjectPath?: string;
  installerDownloadUrl?: string;
  installerVersion?: string;
  downloadLinkTtlSeconds: number;
  checkoutEnabled: boolean;
  publishPrices: boolean;
  downloadAccessMode: DownloadAccessMode;
  auditHashSalt?: string;
}

export type ConfigResult =
  | {ok: true; config: CommerceConfig}
  | {ok: false; missing: string[]; invalid: string[]};

const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const ACCOUNT_NUMBER_RE = /^[A-Za-z0-9_-]{3,40}$/;
const DEFAULT_DOWNLOAD_TTL = 300;

function normalizeBaseUrl(value: string): string | null {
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

function resolveSupabaseBase(): {
  missing: string[];
  invalid: string[];
  supabaseUrl?: string;
  serviceRoleKey?: string;
  authJwtSecret?: string;
  tablePrefix: string;
} {
  const missing: string[] = [];
  const invalid: string[] = [];

  const explicitCommerceUrl = readEnv('SUPABASE_COMMERCE_URL');
  const posUrl = readEnv('SUPABASE_URL') ?? readEnv('VITE_SUPABASE_URL');
  const supabaseUrlRaw = explicitCommerceUrl ?? posUrl;
  if (!supabaseUrlRaw) {
    missing.push('SUPABASE_URL');
  }

  const serviceRoleKey =
    readEnv('SUPABASE_COMMERCE_SERVICE_ROLE_KEY') ?? readEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!serviceRoleKey) {
    missing.push('SUPABASE_SERVICE_ROLE_KEY');
  }

  const authJwtSecret = readEnv('SUPABASE_AUTH_JWT_SECRET');
  if (authJwtSecret !== undefined && authJwtSecret.length < 16) {
    invalid.push('SUPABASE_AUTH_JWT_SECRET');
  }

  let supabaseUrl: string | undefined;
  if (supabaseUrlRaw !== undefined) {
    const normalized = normalizeBaseUrl(supabaseUrlRaw);
    if (normalized === null) invalid.push('SUPABASE_URL');
    else supabaseUrl = normalized;
  }

  if (serviceRoleKey !== undefined) {
    if (serviceRoleKey.startsWith('sb_publishable_')) {
      invalid.push('SUPABASE_SERVICE_ROLE_KEY(wrong_key_class)');
    } else if (!serviceRoleKey.startsWith('sb_secret_') && !serviceRoleKey.startsWith('ey')) {
      invalid.push('SUPABASE_SERVICE_ROLE_KEY');
    }
  }

  const normalizedPosUrl = posUrl ? normalizeBaseUrl(posUrl) : null;
  const unifiedProject =
    !explicitCommerceUrl || (normalizedPosUrl !== null && supabaseUrl === normalizedPosUrl);
  const explicitPrefix = readEnv('COMMERCE_TABLE_PREFIX');
  const tablePrefix = explicitPrefix ?? (unifiedProject ? 'commerce_' : '');

  return {missing, invalid, supabaseUrl, serviceRoleKey, authJwtSecret, tablePrefix};
}

function resolveDownloadSettings(): {
  invalid: string[];
  installerBucket: string;
  installerObjectPath: string;
  installerDownloadUrl?: string;
  installerVersion: string;
  downloadLinkTtlSeconds: number;
  downloadAccessMode: DownloadAccessMode;
} {
  const invalid: string[] = [];

  const installerBucket = readEnv('INSTALLER_BUCKET') ?? 'installers';
  if (!BUCKET_RE.test(installerBucket)) {
    invalid.push('INSTALLER_BUCKET');
  }

  const installerObjectPath = readEnv('INSTALLER_OBJECT_PATH') ?? 'windows/SamTill-POS-Setup.exe';
  if (installerObjectPath.startsWith('/') || installerObjectPath.includes('..') || installerObjectPath.trim() === '') {
    invalid.push('INSTALLER_OBJECT_PATH');
  }

  const rawDownloadUrl = readEnv('INSTALLER_DOWNLOAD_URL');
  let installerDownloadUrl: string | undefined;
  if (rawDownloadUrl !== undefined) {
    const normalized = normalizeBaseUrl(rawDownloadUrl);
    if (normalized === null) {
      invalid.push('INSTALLER_DOWNLOAD_URL');
    } else {
      installerDownloadUrl = normalized;
    }
  }

  const installerVersion = readEnv('INSTALLER_VERSION') ?? '1.0.0';

  let downloadAccessMode: DownloadAccessMode = 'verified_account';
  const downloadModeRaw = readEnv('DOWNLOAD_ACCESS_MODE');
  if (downloadModeRaw !== undefined) {
    const normalized = downloadModeRaw.toLowerCase();
    if (normalized === 'entitlement' || normalized === 'verified_account') {
      downloadAccessMode = normalized;
    } else {
      invalid.push('DOWNLOAD_ACCESS_MODE');
    }
  }

  let downloadLinkTtlSeconds = DEFAULT_DOWNLOAD_TTL;
  const ttlRaw = readEnv('DOWNLOAD_LINK_TTL_SECONDS');
  if (ttlRaw !== undefined) {
    const parsed = Number.parseInt(ttlRaw, 10);
    if (!Number.isInteger(parsed) || parsed < 60 || parsed > 3600) {
      invalid.push('DOWNLOAD_LINK_TTL_SECONDS');
    } else {
      downloadLinkTtlSeconds = parsed;
    }
  }

  return {
    invalid,
    installerBucket,
    installerObjectPath,
    installerDownloadUrl,
    installerVersion,
    downloadLinkTtlSeconds,
    downloadAccessMode,
  };
}

/**
 * Configuration loader for endpoints that only need Supabase (`/api/plans`,
 * `/api/subscription`, `/api/download`, `/api/contact`) and do not initiate Moolre charges.
 */
export function getDatabaseConfig(request?: Request): ConfigResult {
  const base = resolveSupabaseBase();
  const download = resolveDownloadSettings();
  const appBaseUrlRaw = readEnv('APP_BASE_URL') ?? (request ? new URL(request.url).origin : undefined);
  let appBaseUrl = 'http://localhost:3000';
  if (appBaseUrlRaw) {
    const normalized = normalizeBaseUrl(appBaseUrlRaw);
    if (normalized) appBaseUrl = normalized;
  }

  const allInvalid = [...base.invalid, ...download.invalid];
  if (base.missing.length > 0 || allInvalid.length > 0) {
    return {ok: false, missing: base.missing, invalid: allInvalid};
  }

  const allowLive = readFlag('ALLOW_LIVE_PAYMENTS', false);

  return {
    ok: true,
    config: {
      supabaseUrl: base.supabaseUrl as string,
      supabaseServiceRoleKey: base.serviceRoleKey as string,
      authJwtSecret: base.authJwtSecret,
      tablePrefix: base.tablePrefix,
      moolreApiUser: readEnv('MOOLRE_API_USER') ?? '',
      moolreApiKey:
        readEnv('MOOLRE_API_KEY') ?? readEnv('MOOLRE_API_PUBKEY') ?? readEnv('MOOLRE_PUBLIC_KEY') ?? '',
      moolreAccountNumber: readEnv('MOOLRE_ACCOUNT_NUMBER') ?? '',
      moolreWebhookSecret: readEnv('MOOLRE_WEBHOOK_SECRET'),
      moolreApiUrl: readEnv('MOOLRE_API_URL') ?? (allowLive ? MOOLRE_LIVE_URL : MOOLRE_SANDBOX_URL),
      moolreMode: allowLive ? 'live' : 'sandbox',
      appBaseUrl,
      installerBucket: download.installerBucket,
      installerObjectPath: download.installerObjectPath,
      installerDownloadUrl: download.installerDownloadUrl,
      installerVersion: download.installerVersion,
      downloadLinkTtlSeconds: download.downloadLinkTtlSeconds,
      checkoutEnabled: readFlag('CHECKOUT_ENABLED', true),
      publishPrices: readFlag('PUBLISH_PRICES', true),
      downloadAccessMode: download.downloadAccessMode,
      auditHashSalt: readEnv('AUDIT_HASH_SALT'),
    },
  };
}

/**
 * Full configuration loader for Moolre payment & verification endpoints.
 */
export function getCommerceConfig(request?: Request): ConfigResult {
  const base = resolveSupabaseBase();
  const missing = [...base.missing];
  const invalid = [...base.invalid];

  const moolreApiUser = readEnv('MOOLRE_API_USER');
  if (!moolreApiUser) missing.push('MOOLRE_API_USER');

  const moolreApiKey =
    readEnv('MOOLRE_API_KEY') ?? readEnv('MOOLRE_API_PUBKEY') ?? readEnv('MOOLRE_PUBLIC_KEY');
  if (!moolreApiKey) missing.push('MOOLRE_API_KEY');

  const moolreAccountNumber = readEnv('MOOLRE_ACCOUNT_NUMBER');
  if (!moolreAccountNumber) {
    missing.push('MOOLRE_ACCOUNT_NUMBER');
  } else if (!ACCOUNT_NUMBER_RE.test(moolreAccountNumber)) {
    invalid.push('MOOLRE_ACCOUNT_NUMBER');
  }

  const allowLive = readFlag('ALLOW_LIVE_PAYMENTS', false);
  const moolreMode: 'sandbox' | 'live' = allowLive ? 'live' : 'sandbox';
  const moolreApiUrlRaw =
    readEnv('MOOLRE_API_URL') ?? (allowLive ? MOOLRE_LIVE_URL : MOOLRE_SANDBOX_URL);
  const moolreApiUrl = normalizeBaseUrl(moolreApiUrlRaw);
  if (moolreApiUrl === null) {
    invalid.push('MOOLRE_API_URL');
  } else if (!allowLive) {
    try {
      const host = new URL(moolreApiUrl).hostname.toLowerCase();
      if (host === 'api.moolre.com') {
        invalid.push('MOOLRE_API_URL(not_sandbox_mode)');
      }
    } catch {
      invalid.push('MOOLRE_API_URL');
    }
  }

  const appBaseUrlRaw =
    readEnv('APP_BASE_URL') ?? (request ? new URL(request.url).origin : undefined);
  if (!appBaseUrlRaw) missing.push('APP_BASE_URL');

  let appBaseUrl: string | null = null;
  if (appBaseUrlRaw !== undefined) {
    appBaseUrl = normalizeBaseUrl(appBaseUrlRaw);
    if (appBaseUrl === null) invalid.push('APP_BASE_URL');
  }

  const download = resolveDownloadSettings();
  invalid.push(...download.invalid);

  if (missing.length > 0 || invalid.length > 0) {
    return {ok: false, missing, invalid};
  }

  return {
    ok: true,
    config: {
      supabaseUrl: base.supabaseUrl as string,
      supabaseServiceRoleKey: base.serviceRoleKey as string,
      authJwtSecret: base.authJwtSecret,
      tablePrefix: base.tablePrefix,
      moolreApiUser: moolreApiUser as string,
      moolreApiKey: moolreApiKey as string,
      moolreAccountNumber: moolreAccountNumber as string,
      moolreWebhookSecret: readEnv('MOOLRE_WEBHOOK_SECRET'),
      moolreApiUrl: moolreApiUrl as string,
      moolreMode,
      appBaseUrl: appBaseUrl as string,
      installerBucket: download.installerBucket,
      installerObjectPath: download.installerObjectPath,
      installerDownloadUrl: download.installerDownloadUrl,
      installerVersion: download.installerVersion,
      downloadLinkTtlSeconds: download.downloadLinkTtlSeconds,
      checkoutEnabled: readFlag('CHECKOUT_ENABLED', true),
      publishPrices: readFlag('PUBLISH_PRICES', true),
      downloadAccessMode: download.downloadAccessMode,
      auditHashSalt: readEnv('AUDIT_HASH_SALT'),
    },
  };
}
