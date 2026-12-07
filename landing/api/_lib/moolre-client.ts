/**
 * Server-side Moolre API client (sandbox mode by default).
 *
 * MODE SAFETY: CommerceConfig defaults to `https://sandbox.moolre.com` unless
 * ALLOW_LIVE_PAYMENTS=true (which enables `https://api.moolre.com`).
 *
 * All calls are server-side only: API keys and wallet numbers stay on the server.
 * Reference: https://docs.moolre.com
 */

import type {CommerceConfig} from './env.ts';

const REQUEST_TIMEOUT_MS = 10_000;

export class MoolreError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'MoolreError';
    this.status = status;
  }
}

interface MoolreEnvelope<T> {
  status?: number | boolean;
  code?: string;
  message?: string;
  data?: T;
}

/**
 * Format minor integer units (pesewas) as a 2-decimal major-unit string for Moolre:
 * `50000` -> `"500.00"`.
 */
export function minorToMajorString(amountMinor: number): string {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    throw new MoolreError(`invalid minor amount: ${String(amountMinor)}`, 400);
  }
  return (amountMinor / 100).toFixed(2);
}

/**
 * Parse a Moolre major-unit amount (`"500.00"`, `"500"`, `500`, `499.5`)
 * into integer minor units (pesewas) without floating-point drift.
 */
export function majorToMinor(value: unknown): number | null {
  let raw: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    raw = value.toFixed(2);
  } else if (typeof value === 'string') {
    raw = value.trim();
  } else {
    return null;
  }

  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) return null;

  const whole = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(whole)) return null;

  const fracRaw = match[2] ?? '';
  if (fracRaw.length > 2) {
    // Reject sub-pesewa fractions unless trailing zeros.
    if (!/^0+$/.test(fracRaw.slice(2))) return null;
  }
  const fracTwo = fracRaw.slice(0, 2).padEnd(2, '0');
  const minor = whole * 100 + Number.parseInt(fracTwo, 10);
  return Number.isSafeInteger(minor) ? minor : null;
}

function normalizeTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isoCandidate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const parsed = Date.parse(isoCandidate);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

async function moolreFetch<T>(
  config: CommerceConfig,
  path: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<MoolreEnvelope<T>> {
  const baseUrl = config.moolreApiUrl.replace(/\/+$/, '');
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'X-API-USER': config.moolreApiUser,
        'X-API-PUBKEY': config.moolreApiKey,
        ...extraHeaders,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    throw new MoolreError(`moolre unreachable: ${String(cause)}`, 503);
  }

  const text = await response.text();
  let envelope: MoolreEnvelope<T> | null = null;
  try {
    envelope = JSON.parse(text) as MoolreEnvelope<T>;
  } catch {
    envelope = null;
  }

  if (!response.ok || envelope === null) {
    const detail = (envelope?.message ?? 'unexpected response').slice(0, 200);
    throw new MoolreError(
      `moolre POST ${path} failed (${response.status}): ${detail}`,
      response.status >= 400 && response.status < 600 ? response.status : 502,
    );
  }

  return envelope;
}

// ---------------------------------------------------------------------------
// Hosted Web POS payment link initialization (POST /embed/link)
// ---------------------------------------------------------------------------

export interface InitializeInput {
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  callbackUrl: string;
  redirectUrl: string;
  metadata?: Record<string, unknown>;
}

export interface InitializeResult {
  authorizationUrl: string;
  providerReference: string;
  reference: string;
}

/**
 * Start a hosted Moolre Web POS checkout (`POST /embed/link`).
 * The price comes exclusively from our database (`amountMinor`).
 */
export async function initializeTransaction(
  config: CommerceConfig,
  input: InitializeInput,
): Promise<InitializeResult> {
  const envelope = await moolreFetch<{
    authorization_url?: string;
    reference?: string;
  }>(
    config,
    '/embed/link',
    {
      type: 1,
      amount: minorToMajorString(input.amountMinor),
      currency: input.currency.toUpperCase(),
      email: input.email,
      externalref: input.reference,
      accountnumber: config.moolreAccountNumber,
      reusable: '0',
      callback: input.callbackUrl,
      redirect: input.redirectUrl,
    },
    {'Idempotency-Key': input.reference},
  );

  const ok = envelope.status === 1 || envelope.status === true;
  const data = envelope.data;
  if (!ok || !data) {
    const detail = (envelope.message ?? 'payment link rejected').slice(0, 200);
    throw new MoolreError(`moolre /embed/link error (${envelope.code ?? 'unknown'}): ${detail}`, 502);
  }

  if (typeof data.authorization_url !== 'string') {
    throw new MoolreError('moolre returned no authorization url', 502);
  }

  let parsed: URL;
  try {
    parsed = new URL(data.authorization_url);
  } catch {
    throw new MoolreError('moolre returned an invalid authorization url', 502);
  }
  if (parsed.protocol !== 'https:') {
    throw new MoolreError('moolre authorization url must be https', 502);
  }

  return {
    authorizationUrl: data.authorization_url,
    providerReference: typeof data.reference === 'string' ? data.reference : '',
    reference: input.reference,
  };
}

// ---------------------------------------------------------------------------
// Transaction status lookup (POST /open/transact/status)
// ---------------------------------------------------------------------------

export interface VerifiedTransaction {
  id: string;
  status: 'success' | 'pending' | 'failed' | 'not_found';
  amount: number;
  currency: string;
  paidAt: string | null;
  reference: string;
  metadata: Record<string, unknown>;
}

function mapMoolreTxStatus(txstatus: unknown): VerifiedTransaction['status'] {
  const numeric = typeof txstatus === 'string' ? Number.parseInt(txstatus, 10) : txstatus;
  switch (numeric) {
    case 1:
      return 'success';
    case 0:
      return 'pending';
    case 2:
      return 'failed';
    case 3:
      return 'not_found';
    default:
      return 'pending';
  }
}

/** Server-side lookup of Moolre's transaction state by our `externalref`. */
export async function verifyTransaction(
  config: CommerceConfig,
  reference: string,
): Promise<VerifiedTransaction> {
  const envelope = await moolreFetch<{
    txstatus?: number | string;
    amount?: number | string;
    currency?: string;
    transactionid?: string | number;
    externalref?: string;
    ts?: string;
    metadata?: Record<string, unknown>;
  }>(config, '/open/transact/status', {
    type: 1,
    idtype: 1,
    id: reference,
    accountnumber: config.moolreAccountNumber,
  });

  const data = envelope.data;
  if (!data || typeof data !== 'object') {
    // Some Moolre gateways return status=0 / code when transaction is not yet settled or unknown.
    if (envelope.status === 0) {
      return {
        id: '',
        status: 'not_found',
        amount: 0,
        currency: 'GHS',
        paidAt: null,
        reference,
        metadata: {},
      };
    }
    throw new MoolreError('moolre status check returned no transaction data', 502);
  }

  const status = mapMoolreTxStatus(data.txstatus);
  const parsedAmount = majorToMinor(data.amount);
  if (status === 'success' && parsedAmount === null) {
    throw new MoolreError('moolre status check returned an invalid amount', 502);
  }

  const metadata =
    typeof data.metadata === 'object' && data.metadata !== null ? data.metadata : {};

  return {
    id:
      data.transactionid !== undefined && data.transactionid !== null
        ? String(data.transactionid)
        : '',
    status,
    amount: parsedAmount ?? 0,
    currency:
      typeof data.currency === 'string' && data.currency.trim().length > 0
        ? data.currency.trim().toUpperCase()
        : 'GHS',
    paidAt: normalizeTimestamp(data.ts),
    reference:
      typeof data.externalref === 'string' && data.externalref.trim().length > 0
        ? data.externalref.trim()
        : reference,
    metadata,
  };
}
