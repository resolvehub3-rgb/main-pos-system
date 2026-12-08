/**
 * Cashier & Owner Authorization for POS Mobile Money Endpoints.
 *
 * Supports two verified authentication paths:
 *  1. Standard Supabase Auth Bearer JWT (`requireSession` + `tenant_memberships`).
 *  2. Server-signed Till Session token (`Authorization: Bearer` in JS memory or
 *     `HttpOnly; Secure; SameSite=None; Partitioned` cookie with CSRF header)
 *     minted when a cashier unlocks the till with their 5-digit PIN.
 */

import {bytesToHex, constantTimeEquals, utf8ToBytes} from './codec.ts';
import type {CommerceConfig} from './env.ts';
import {apiError, bearerToken} from './http.ts';
import {authorizeTenantAccess, isUuid, type AuthorizedTenantContext} from './sms-auth.ts';
import {selectRows} from './supabase.ts';

const TILL_COOKIE_NAME = 'samtill_till_session';
const TILL_TOKEN_PREFIX = 'sttill.';
const TILL_TTL_SECONDS = 12 * 60 * 60; // 12-hour shift lifetime

let ephemeralSigningSecret: string | null = null;

function getTillSigningSecret(cfg: CommerceConfig): string {
  if (cfg.authJwtSecret) return `till:${cfg.authJwtSecret}`;
  if (cfg.supabaseServiceRoleKey) return `till:${cfg.supabaseServiceRoleKey}`;
  if (!ephemeralSigningSecret) {
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    ephemeralSigningSecret = bytesToHex(buf);
  }
  return ephemeralSigningSecret;
}

function toBase64Url(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? utf8ToBytes(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(encoded: string): Uint8Array | null {
  try {
    const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (encoded.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function hmacSign(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    utf8ToBytes(secret),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, utf8ToBytes(payload));
  return toBase64Url(new Uint8Array(sig));
}

export interface TillClaims {
  sub: string;
  tenant_id: string;
  role: 'cashier';
  iat: number;
  exp: number;
}

export async function signTillSessionToken(
  cfg: CommerceConfig,
  input: {userId: string; tenantId: string},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims: TillClaims = {
    sub: input.userId,
    tenant_id: input.tenantId,
    role: 'cashier',
    iat: now,
    exp: now + TILL_TTL_SECONDS,
  };
  const body = toBase64Url(JSON.stringify(claims));
  const sig = await hmacSign(body, getTillSigningSecret(cfg));
  return `${TILL_TOKEN_PREFIX}${body}.${sig}`;
}

export async function verifyTillSessionToken(
  cfg: CommerceConfig,
  token: string,
): Promise<TillClaims | null> {
  if (!token.startsWith(TILL_TOKEN_PREFIX)) return null;
  const rest = token.slice(TILL_TOKEN_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0) return null;
  const body = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  if (!body || !sig) return null;

  const expectedSig = await hmacSign(body, getTillSigningSecret(cfg));
  if (!constantTimeEquals(expectedSig, sig)) return null;

  const decoded = fromBase64Url(body);
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(decoded)) as Partial<TillClaims>;
    if (
      typeof parsed.sub !== 'string' ||
      typeof parsed.tenant_id !== 'string' ||
      parsed.role !== 'cashier' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) return null;
    if (!isUuid(parsed.tenant_id)) return null;
    return parsed as TillClaims;
  } catch {
    return null;
  }
}

export function buildTillCookieHeader(token: string, isHttps: boolean): string {
  const parts = [
    `${TILL_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/api/pos/momo',
    `Max-Age=${TILL_TTL_SECONDS}`,
    'HttpOnly',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isHttps) {
    parts.push('Secure', 'Partitioned');
  }
  return parts.join('; ');
}

export function buildClearTillCookieHeader(isHttps: boolean): string {
  const parts = [
    `${TILL_COOKIE_NAME}=`,
    'Path=/api/pos/momo',
    'Max-Age=0',
    'HttpOnly',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isHttps) {
    parts.push('Secure', 'Partitioned');
  }
  return parts.join('; ');
}

function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get('cookie');
  if (!raw) return null;
  const segments = raw.split(';');
  for (const segment of segments) {
    const eqIdx = segment.indexOf('=');
    if (eqIdx <= 0) continue;
    const k = segment.slice(0, eqIdx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(segment.slice(eqIdx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function verifyCookieOriginOrHeader(request: Request): boolean {
  if (request.headers.get('x-requested-with') === 'SamTill-POS') return true;
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (origin && host) {
    try {
      return new URL(origin).host === host.split(',')[0].trim();
    } catch {
      return false;
    }
  }
  return false;
}

export type PosAuthResult =
  | {ok: true; context: AuthorizedTenantContext}
  | {ok: false; response: Response};

export async function authorizePosMomoAccess(
  request: Request,
  cfg: CommerceConfig,
  options: {
    requestedTenantId?: string | null;
    allowedRoles: Array<'super_admin' | 'shop_owner' | 'cashier'>;
  },
): Promise<PosAuthResult> {
  const bearer = bearerToken(request);
  if (bearer && bearer.startsWith(TILL_TOKEN_PREFIX)) {
    return verifyTillContext(cfg, bearer, options);
  }

  if (bearer) {
    return authorizeTenantAccess(
      request,
      {
        supabaseUrl: cfg.supabaseUrl,
        supabaseServiceRoleKey: cfg.supabaseServiceRoleKey,
        authJwtSecret: cfg.authJwtSecret,
        sasusyncBaseUrl: 'https://sms.sasusync.com',
        sasusyncSenderId: 'SamTillPOS',
        sasusyncSandbox: false,
      },
      options,
    );
  }

  // Fallback to HttpOnly till cookie (when cashier reloaded page after PIN unlock)
  const cookieToken = readCookie(request, TILL_COOKIE_NAME);
  if (cookieToken && verifyCookieOriginOrHeader(request)) {
    return verifyTillContext(cfg, cookieToken, options);
  }

  return {
    ok: false,
    response: apiError(401, 'authentication_required', 'Sign in with your SamTill account or cashier PIN first.'),
  };
}

async function verifyTillContext(
  cfg: CommerceConfig,
  token: string,
  options: {
    requestedTenantId?: string | null;
    allowedRoles: Array<'super_admin' | 'shop_owner' | 'cashier'>;
  },
): Promise<PosAuthResult> {
  if (!options.allowedRoles.includes('cashier')) {
    return {
      ok: false,
      response: apiError(403, 'forbidden', 'Only the shop owner can perform this action.'),
    };
  }

  const claims = await verifyTillSessionToken(cfg, token);
  if (!claims) {
    return {
      ok: false,
      response: apiError(401, 'invalid_session', 'Cashier till session expired. Enter your 5-digit PIN again.'),
    };
  }

  const requested = options.requestedTenantId?.trim() || null;
  if (requested && requested !== claims.tenant_id) {
    return {
      ok: false,
      response: apiError(403, 'forbidden_tenant', 'You do not have access to this shop workspace.'),
    };
  }

  // Confirm cashier is still active in Supabase users table
  const dbCfg: CommerceConfig = {...cfg, tablePrefix: ''};
  const users = await selectRows<{id: string; is_active: boolean; role: string}>(
    dbCfg,
    'users',
    `select=id,is_active,role&id=eq.${encodeURIComponent(claims.sub)}&tenant_id=eq.${encodeURIComponent(claims.tenant_id)}&limit=1`,
  );
  const row = users[0];
  if (!row || !row.is_active || row.role !== 'cashier') {
    return {
      ok: false,
      response: apiError(403, 'inactive_cashier', 'This cashier account is inactive.'),
    };
  }

  return {
    ok: true,
    context: {
      user: {userId: claims.sub},
      tenantId: claims.tenant_id,
      role: 'cashier',
    },
  };
}
