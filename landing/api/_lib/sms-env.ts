/**
 * Server-side configuration for SasuSync automated SMS reporting.
 *
 * All secrets are read exclusively from server `process.env` and never exposed
 * to browsers or logs. Missing configuration fails closed with HTTP 503.
 */

import {readEnv, readFlag} from './env.ts';

export interface SmsBaseConfig {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  authJwtSecret?: string;
  cronSecret?: string;
  sasusyncWebhookSecret?: string;
  sasusyncBaseUrl: string;
  sasusyncSenderId: string;
  sasusyncSandbox: boolean;
  sasusyncApiKey?: string;
}

export interface SmsDispatchConfig extends SmsBaseConfig {
  sasusyncApiKey: string;
}

export type SmsConfigResult<T> =
  | {ok: true; config: T}
  | {ok: false; missing: string[]; invalid: string[]};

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

export function getSmsBaseConfig(): SmsConfigResult<SmsBaseConfig> {
  const missing: string[] = [];
  const invalid: string[] = [];

  const supabaseUrlRaw = readEnv('SUPABASE_URL') ?? readEnv('VITE_SUPABASE_URL');
  if (!supabaseUrlRaw) missing.push('SUPABASE_URL');

  const supabaseServiceRoleKey = readEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseServiceRoleKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');

  let supabaseUrl = '';
  if (supabaseUrlRaw) {
    const normalized = normalizeHttpUrl(supabaseUrlRaw);
    if (!normalized) invalid.push('SUPABASE_URL');
    else supabaseUrl = normalized;
  }

  if (supabaseServiceRoleKey) {
    if (supabaseServiceRoleKey.startsWith('sb_publishable_')) {
      invalid.push('SUPABASE_SERVICE_ROLE_KEY(wrong_key_class)');
    } else if (
      !supabaseServiceRoleKey.startsWith('sb_secret_') &&
      !supabaseServiceRoleKey.startsWith('ey')
    ) {
      invalid.push('SUPABASE_SERVICE_ROLE_KEY');
    }
  }

  const authJwtSecret = readEnv('SUPABASE_AUTH_JWT_SECRET');
  if (authJwtSecret !== undefined && authJwtSecret.length < 16) {
    invalid.push('SUPABASE_AUTH_JWT_SECRET');
  }

  const rawBaseUrl =
    readEnv('SASUSYNC_API_URL') ?? readEnv('SASUSYNC_BASE_URL') ?? 'https://sms.sasusync.com';
  const sasusyncBaseUrl = normalizeHttpUrl(rawBaseUrl);
  if (!sasusyncBaseUrl) {
    invalid.push('SASUSYNC_API_URL');
  }

  const senderRaw = (readEnv('SASUSYNC_SENDER_ID') ?? 'SamTillPOS').trim();
  const sasusyncSenderId = senderRaw.slice(0, 11) || 'SamTillPOS';

  if (missing.length > 0 || invalid.length > 0) {
    return {ok: false, missing, invalid};
  }

  return {
    ok: true,
    config: {
      supabaseUrl,
      supabaseServiceRoleKey: supabaseServiceRoleKey as string,
      authJwtSecret,
      cronSecret: readEnv('CRON_SECRET'),
      sasusyncWebhookSecret: readEnv('SASUSYNC_WEBHOOK_SECRET'),
      sasusyncBaseUrl: sasusyncBaseUrl as string,
      sasusyncSenderId,
      sasusyncSandbox: readFlag('SASUSYNC_SANDBOX', false),
      sasusyncApiKey: readEnv('SASUSYNC_API_KEY'),
    },
  };
}

export function getSmsDispatchConfig(): SmsConfigResult<SmsDispatchConfig> {
  const base = getSmsBaseConfig();
  if (!base.ok) return base;

  if (!base.config.sasusyncApiKey) {
    return {ok: false, missing: ['SASUSYNC_API_KEY'], invalid: []};
  }

  return {
    ok: true,
    config: {
      ...base.config,
      sasusyncApiKey: base.config.sasusyncApiKey,
    },
  };
}
