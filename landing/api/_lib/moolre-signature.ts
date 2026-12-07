/**
 * Moolre webhook signature verification.
 *
 * Moolre signs every webhook with HMAC-SHA256 over `<t>.<rawBody>` using your
 * Moolre wallet secret, delivered in the `X-Moolre-Signature` header:
 *
 *   X-Moolre-Signature: t=<unix_seconds>,v1=<64-char-hex>
 *
 * Verification rules:
 *  - parse `t` (Unix seconds) and `v1` (hex HMAC-SHA256) from the header,
 *  - reject timestamps outside the replay tolerance window (default ±5 min),
 *  - compute HMAC-SHA256 over the exact `<t>.` prefix + raw request bytes
 *    (never over a re-serialised JSON object),
 *  - compare signatures in constant time.
 *
 * Reference: https://docs.moolre.com
 */

import {bytesToHex, constantTimeEquals, utf8ToBytes, type Bytes} from './codec.ts';

const SHA256_HEX_LENGTH = 64;
const DEFAULT_TOLERANCE_SECONDS = 300;

export interface ParsedMoolreSignature {
  timestamp: number;
  signature: string;
}

export interface VerifyMoolreSignatureOptions {
  /** Current clock in ms (injectable for tests; defaults to Date.now()). */
  nowMs?: number;
  /** Maximum allowed clock skew / replay window in seconds (default 300). */
  toleranceSeconds?: number;
}

function concatBytes(prefix: Bytes, body: Bytes): Bytes {
  const combined = new Uint8Array(prefix.length + body.length);
  combined.set(prefix, 0);
  combined.set(body, prefix.length);
  return combined;
}

/** Parse `t=<unix_seconds>,v1=<hex>` from an `X-Moolre-Signature` header. */
export function parseMoolreSignatureHeader(header: string | null): ParsedMoolreSignature | null {
  if (!header) return null;
  const parts = header
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

  let timestampRaw: string | null = null;
  let signatureRaw: string | null = null;

  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim().toLowerCase();
    const value = part.slice(eqIndex + 1).trim();
    if (key === 't') timestampRaw = value;
    else if (key === 'v1') signatureRaw = value;
  }

  if (!timestampRaw || !signatureRaw) return null;
  if (!/^\d+$/.test(timestampRaw)) return null;

  const timestamp = Number.parseInt(timestampRaw, 10);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return null;

  const signature = signatureRaw.toLowerCase();
  if (signature.length !== SHA256_HEX_LENGTH || !/^[0-9a-f]+$/.test(signature)) {
    return null;
  }

  return {timestamp, signature};
}

/**
 * Compute the expected Moolre HMAC-SHA256 `v1` signature over `<t>.<rawBody>`.
 */
export async function computeMoolreSignature(
  rawBody: Bytes | string,
  timestampSeconds: number | string,
  secret: string,
): Promise<string> {
  const bodyBytes = typeof rawBody === 'string' ? utf8ToBytes(rawBody) : rawBody;
  const prefixBytes = utf8ToBytes(`${String(timestampSeconds)}.`);
  const signedPayload = concatBytes(prefixBytes, bodyBytes);

  const key = await crypto.subtle.importKey(
    'raw',
    utf8ToBytes(secret),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  );
  const digest = await crypto.subtle.sign('HMAC', key, signedPayload);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Verify a Moolre `X-Moolre-Signature` header against the raw request bytes.
 * Returns false (never throws) for missing, expired, malformed, or mismatched
 * headers so callers can answer 401 uniformly.
 */
export async function verifyMoolreSignature(
  rawBody: Bytes,
  signatureHeader: string | null,
  secret: string,
  options: VerifyMoolreSignatureOptions = {},
): Promise<boolean> {
  if (!secret) return false;
  const parsed = parseMoolreSignatureHeader(signatureHeader);
  if (!parsed) return false;

  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const toleranceSeconds = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) {
    return false;
  }

  const expected = await computeMoolreSignature(rawBody, parsed.timestamp, secret);
  return constantTimeEquals(expected, parsed.signature);
}
