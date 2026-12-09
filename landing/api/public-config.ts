/**
 * GET /api/public-config — returns ONLY browser-safe public Supabase project
 * configuration (URL + publishable/anon key) when configured in the runtime
 * environment.
 *
 * Security rules:
 *  - NEVER reads SUPABASE_SERVICE_ROLE_KEY or SUPABASE_COMMERCE_SERVICE_ROLE_KEY.
 *  - Explicitly rejects any `sb_secret_*` key or JWT whose payload `role` is
 *    `service_role` / `supabase_admin` so a misconfigured secret can never be
 *    served to browsers.
 *  - Only returns `https://` URLs (or localhost / 127.0.0.1 for local dev).
 */

import {readEnv} from './_lib/env.ts';
import {json, methodGuard} from './_lib/http.ts';

function cleanPlaceholder(value: string | undefined, token: string): string {
  if (!value) return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes(token)) return '';
  return trimmed;
}

function validatePublicUrl(raw: string): string {
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol !== 'https:' &&
      parsed.hostname !== 'localhost' &&
      parsed.hostname !== '127.0.0.1'
    ) {
      return '';
    }
    return parsed.origin + (parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, ''));
  } catch {
    return '';
  }
}

function decodeJwtRole(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '=');
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded) as {role?: unknown};
    return typeof parsed.role === 'string' ? parsed.role : null;
  } catch {
    return null;
  }
}

function validatePublicAnonKey(raw: string): string {
  if (!raw) return '';
  if (raw.startsWith('sb_secret_')) return '';
  const jwtRole = decodeJwtRole(raw);
  if (jwtRole === 'service_role' || jwtRole === 'supabase_admin') {
    return '';
  }
  return raw;
}

export function resolvePublicSupabaseConfig(): {
  configured: boolean;
  supabaseUrl: string;
  supabaseAnonKey: string;
  posConfigured: boolean;
  posSupabaseUrl: string;
  posSupabaseAnonKey: string;
} {
  const rawPosUrl =
    cleanPlaceholder(readEnv('VITE_SUPABASE_URL'), 'your-project.supabase.co') ||
    cleanPlaceholder(readEnv('SUPABASE_URL'), 'your-project.supabase.co');

  const rawPosKey =
    cleanPlaceholder(readEnv('VITE_SUPABASE_ANON_KEY'), 'your-anon-key') ||
    cleanPlaceholder(readEnv('SUPABASE_ANON_KEY'), 'your-anon-key');

  const posSupabaseUrl = validatePublicUrl(rawPosUrl);
  const posSupabaseAnonKey = validatePublicAnonKey(rawPosKey);
  const posConfigured = Boolean(posSupabaseUrl && posSupabaseAnonKey);

  const rawUrl =
    cleanPlaceholder(readEnv('VITE_COMMERCE_SUPABASE_URL'), 'your-project.supabase.co') ||
    cleanPlaceholder(readEnv('SUPABASE_COMMERCE_URL'), 'your-project.supabase.co') ||
    rawPosUrl;

  const rawKey =
    cleanPlaceholder(readEnv('VITE_COMMERCE_SUPABASE_ANON_KEY'), 'your-anon-key') ||
    cleanPlaceholder(readEnv('SUPABASE_COMMERCE_ANON_KEY'), 'your-anon-key') ||
    rawPosKey;

  const supabaseUrl = validatePublicUrl(rawUrl);
  const supabaseAnonKey = validatePublicAnonKey(rawKey);
  const configured = Boolean(supabaseUrl && supabaseAnonKey);

  return {
    configured,
    supabaseUrl: configured ? supabaseUrl : '',
    supabaseAnonKey: configured ? supabaseAnonKey : '',
    posConfigured,
    posSupabaseUrl: posConfigured ? posSupabaseUrl : '',
    posSupabaseAnonKey: posConfigured ? posSupabaseAnonKey : '',
  };
}

export function GET(request: Request): Response {
  const guard = methodGuard(request, 'GET');
  if (guard) return guard;

  const payload = resolvePublicSupabaseConfig();
  return json(payload, 200, {'cache-control': 'no-store'});
}
