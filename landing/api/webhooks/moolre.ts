/**
 * POST /api/webhooks/moolre — signed, idempotent Moolre payment event intake.
 *
 * SECURITY
 *   - HMAC-SHA256 over `<t>.<rawBody>` (`X-Moolre-Signature`), with ±5 minute
 *     replay window and constant-time compare — missing/invalid/expired => 401,
 *   - fails closed with HTTP 503 if Moolre config or MOOLRE_WEBHOOK_SECRET is unset,
 *   - payload size cap (1 MB),
 *   - dedupe_key UNIQUE (`event_id` preferred) => processed exactly once,
 *   - converts Moolre major-unit amounts into integer pesewas (`majorToMinor`)
 *     and passes into the shared claim/reduce/apply pipeline (same as /api/verify).
 *
 * Response policy:
 *   - bad/expired signature -> 401 (never processed),
 *   - unconfigured backend  -> 503 (Moolre retries later),
 *   - duplicate             -> 200,
 *   - applied / ignored     -> 200,
 *   - needs_attention       -> 200 (recorded as failed for manual review),
 *   - operational failure   -> 500 (event marked failed; Moolre retries).
 */

import {applyProviderEvent} from '../_lib/apply-reduction.ts';
import type {Bytes} from '../_lib/codec.ts';
import {loadReduceContext} from '../_lib/context.ts';
import {getCommerceConfig, getDatabaseConfig} from '../_lib/env.ts';
import {moolreDedupeKey, type ProviderEvent} from '../_lib/event-reducer.ts';
import {apiError, json, methodGuard, notConfigured, sha256Hex} from '../_lib/http.ts';
import {majorToMinor} from '../_lib/moolre-client.ts';
import {verifyMoolreSignature} from '../_lib/moolre-signature.ts';
import {tryHandlePosMomoWebhook} from '../_lib/pos-momo-service.ts';

const MAX_WEBHOOK_BYTES = 1024 * 1024;

interface MoolreWebhookPayload {
  status?: unknown;
  code?: unknown;
  event?: unknown;
  event_id?: unknown;
  created?: unknown;
  data?: unknown;
}

function normalizeWebhookTimestamp(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const trimmed = raw.trim();
    const candidate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
      ? `${trimmed.replace(' ', 'T')}Z`
      : trimmed;
    const ms = Date.parse(candidate);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  return new Date().toISOString();
}

function inferEventType(parsed: MoolreWebhookPayload, data: Record<string, unknown>): string | null {
  if (typeof parsed.event === 'string' && parsed.event.trim().length > 0) {
    return parsed.event.trim();
  }
  const txstatus = typeof data.txstatus === 'string' ? Number.parseInt(data.txstatus, 10) : data.txstatus;
  if (txstatus === 1 && parsed.status === 1) return 'payment.succeeded';
  if (txstatus === 2) return 'payment.failed';
  if (txstatus === 0) return 'payment.pending';
  return null;
}

export async function POST(request: Request): Promise<Response> {
  const guard = methodGuard(request, 'POST');
  if (guard) return guard;

  const declaredLength = Number.parseInt(request.headers.get('content-length') ?? '0', 10);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_WEBHOOK_BYTES) {
    return apiError(413, 'payload_too_large', 'Payload too large.');
  }

  // Exact bytes: the HMAC must cover precisely `<t>.<rawBody>` signed by Moolre.
  let raw: Bytes;
  try {
    raw = new Uint8Array(await request.arrayBuffer());
  } catch {
    return apiError(400, 'invalid_body', 'Could not read the request body.');
  }
  if (raw.length === 0) {
    return apiError(400, 'invalid_body', 'Request body is empty.');
  }
  if (raw.length > MAX_WEBHOOK_BYTES) {
    return apiError(413, 'payload_too_large', 'Payload too large.');
  }

  let parsed: MoolreWebhookPayload;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw)) as MoolreWebhookPayload;
  } catch {
    return apiError(400, 'invalid_json', 'Payload is not valid JSON.');
  }

  if (typeof parsed.data !== 'object' || parsed.data === null || Array.isArray(parsed.data)) {
    return apiError(400, 'invalid_payload', 'Payload is missing a data object.');
  }
  const data = parsed.data as Record<string, unknown>;
  const signature = request.headers.get('x-moolre-signature');

  // Check if this webhook belongs to a POS MoMo checkout (supports per-shop secrets)
  const dbCfgRes = getDatabaseConfig(request);
  if (dbCfgRes.ok) {
    const posOutcome = await tryHandlePosMomoWebhook(dbCfgRes.config, {
      rawBytes: raw,
      signatureHeader: signature,
      parsed: {status: parsed.status, event: parsed.event, data},
    });
    if (posOutcome.matchedPosTx) {
      return json(posOutcome.body, posOutcome.status);
    }
  }

  const configResult = getCommerceConfig(request);
  if (!configResult.ok) return notConfigured(configResult.missing, configResult.invalid);
  const config = configResult.config;

  if (!config.moolreWebhookSecret) {
    return notConfigured(['MOOLRE_WEBHOOK_SECRET'], []);
  }

  const signatureValid = await verifyMoolreSignature(raw, signature, config.moolreWebhookSecret);
  if (!signatureValid) {
    console.warn('commerce: moolre webhook rejected (invalid signature)');
    return apiError(401, 'invalid_signature', 'Signature verification failed.');
  }

  const eventType = inferEventType(parsed, data);
  if (!eventType) {
    return apiError(400, 'invalid_payload', 'Payload is missing event type or transaction status.');
  }

  // Confirm successful events actually carry txstatus === 1 (when present).
  const rawTxStatus =
    typeof data.txstatus === 'string' ? Number.parseInt(data.txstatus, 10) : data.txstatus;
  const effectiveType =
    eventType === 'payment.succeeded' && rawTxStatus !== undefined && rawTxStatus !== 1
      ? rawTxStatus === 2
        ? 'payment.failed'
        : 'payment.pending'
      : eventType;

  const amountMinor = majorToMinor(data.amount);
  const reference =
    typeof data.externalref === 'string' && data.externalref.trim().length > 0
      ? data.externalref.trim()
      : typeof data.reference === 'string' && data.reference.trim().length > 0
        ? data.reference.trim()
        : undefined;
  const currency =
    typeof data.currency === 'string' && data.currency.trim().length > 0
      ? data.currency.trim().toUpperCase()
      : 'GHS';

  const event: ProviderEvent = {
    type: effectiveType,
    eventId: typeof parsed.event_id === 'string' ? parsed.event_id : undefined,
    data: {
      ...data,
      id: data.transactionid ?? data.id,
      transactionid: data.transactionid ?? data.id,
      ...(reference ? {reference, externalref: reference} : {}),
      amount: amountMinor ?? data.amount,
      currency,
      paid_at: normalizeWebhookTimestamp(data.ts ?? parsed.created),
    },
  };

  const rawHash = await sha256Hex(raw);
  const dedupeKey = moolreDedupeKey(event, rawHash);

  try {
    const result = await applyProviderEvent(
      config,
      {dedupeKey, source: 'moolre_webhook', event, payload: parsed},
      (keys) => loadReduceContext(config, event, keys),
    );

    if (result.claim === 'duplicate') {
      return json({received: true, outcome: 'duplicate'});
    }
    return json({received: true, outcome: result.reduction?.outcome ?? 'unknown'});
  } catch (cause) {
    console.error(`commerce: moolre webhook processing failed: ${String(cause)}`);
    return apiError(500, 'processing_failed', 'Temporary processing failure; a retry is expected.');
  }
}
