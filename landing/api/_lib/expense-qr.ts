/**
 * Signed token and realtime broadcast helpers for Cashier Mobile Expense QR.
 *
 * Security:
 *  - Tokens use HMAC-SHA256 with a server-only secret (`SUPABASE_AUTH_JWT_SECRET`
 *    or `SUPABASE_SERVICE_ROLE_KEY`).
 *  - Tokens are short-lived (2 hours) and bound to a single tenant, cashier user,
 *    and active shift so a phone can capture & submit an expense photo without
 *    entering passwords or PINs on a shared device.
 */

import {bytesToHex, constantTimeEquals, utf8ToBytes} from './codec.ts';
import type {CommerceConfig} from './env.ts';
import {isUuid} from './sms-auth.ts';
import type {SmsBaseConfig} from './sms-env.ts';

const EXPENSE_TOKEN_PREFIX = 'stexp.';
export const EXPENSE_QR_TTL_SECONDS = 2 * 60 * 60; // 2 hours

let ephemeralSecret: string | null = null;

function getExpenseSigningSecret(cfg: SmsBaseConfig): string {
  if (cfg.authJwtSecret) return `expense-qr:${cfg.authJwtSecret}`;
  if (cfg.supabaseServiceRoleKey) return `expense-qr:${cfg.supabaseServiceRoleKey}`;
  if (!ephemeralSecret) {
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    ephemeralSecret = bytesToHex(buf);
  }
  return ephemeralSecret;
}

export function asPosDbCfg(cfg: SmsBaseConfig): CommerceConfig {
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
    const padded =
      encoded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (encoded.length % 4)) % 4);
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

export interface ExpenseQrClaims {
  kind: 'mobile_expense';
  tenant_id: string;
  user_id: string;
  cashier_name: string;
  shop_name: string;
  shift_id: string | null;
  iat: number;
  exp: number;
}

export async function signExpenseQrToken(
  cfg: SmsBaseConfig,
  input: {
    tenantId: string;
    userId: string;
    cashierName: string;
    shopName: string;
    shiftId?: string | null;
  },
): Promise<{token: string; expiresAt: string}> {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + EXPENSE_QR_TTL_SECONDS;
  const claims: ExpenseQrClaims = {
    kind: 'mobile_expense',
    tenant_id: input.tenantId,
    user_id: input.userId,
    cashier_name: input.cashierName.slice(0, 80),
    shop_name: input.shopName.slice(0, 120),
    shift_id: input.shiftId && isUuid(input.shiftId) ? input.shiftId : null,
    iat: now,
    exp,
  };
  const body = toBase64Url(JSON.stringify(claims));
  const sig = await hmacSign(body, getExpenseSigningSecret(cfg));
  return {
    token: `${EXPENSE_TOKEN_PREFIX}${body}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export async function verifyExpenseQrToken(
  cfg: SmsBaseConfig,
  token: string,
): Promise<ExpenseQrClaims | null> {
  if (!token.startsWith(EXPENSE_TOKEN_PREFIX)) return null;
  const rest = token.slice(EXPENSE_TOKEN_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0) return null;
  const body = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  if (!body || !sig) return null;

  const expectedSig = await hmacSign(body, getExpenseSigningSecret(cfg));
  if (!constantTimeEquals(expectedSig, sig)) return null;

  const decoded = fromBase64Url(body);
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(decoded)) as Partial<ExpenseQrClaims>;
    if (
      parsed.kind !== 'mobile_expense' ||
      typeof parsed.tenant_id !== 'string' ||
      !isUuid(parsed.tenant_id) ||
      typeof parsed.user_id !== 'string' ||
      typeof parsed.cashier_name !== 'string' ||
      typeof parsed.shop_name !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    const now = Math.floor(Date.now() / 1000);
    if (parsed.exp <= now) return null;
    return {
      kind: 'mobile_expense',
      tenant_id: parsed.tenant_id,
      user_id: parsed.user_id,
      cashier_name: parsed.cashier_name,
      shop_name: parsed.shop_name,
      shift_id: typeof parsed.shift_id === 'string' && isUuid(parsed.shift_id) ? parsed.shift_id : null,
      iat: typeof parsed.iat === 'number' ? parsed.iat : now,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

/**
 * Push the newly submitted expense directly to subscribed Owner Dashboards over
 * Supabase Realtime Broadcast so updates land instantly even if `public.expenses`
 * is not yet added to the `supabase_realtime` publication.
 */
export async function broadcastExpenseSubmitted(
  cfg: SmsBaseConfig,
  tenantId: string,
  expense: Record<string, unknown>,
): Promise<void> {
  try {
    await fetch(`${cfg.supabaseUrl}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        apikey: cfg.supabaseServiceRoleKey,
        authorization: `Bearer ${cfg.supabaseServiceRoleKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          {
            topic: `samtill-expenses-${tenantId}`,
            event: 'expense_submitted',
            payload: {expense},
          },
        ],
      }),
    });
  } catch {
    // Non-fatal: DB row is already saved and postgres_changes + sync polling recover it.
  }
}
