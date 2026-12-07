/**
 * SasuSync SMS API v1 gateway client (https://sms.sasusync.com/docs/api).
 *
 * Enforces:
 *  - `X-API-Key` header authentication (strictly server-side).
 *  - `Idempotency-Key` header on every send to prevent duplicate billing.
 *  - Sandbox endpoint support (`/smssandbox/v1/send` vs `/api/v1/send`).
 *  - Official retry policy: only 429, 5xx, and network errors are retryable.
 *  - Clean line-boundary splitting under SasuSync's 650-character message cap.
 *  - Constant-time HMAC-SHA256 verification for `X-Webhook-Signature`.
 */

import {constantTimeEquals, utf8ToBytes} from './codec.ts';
import type {SmsDispatchConfig} from './sms-env.ts';
import {splitSmsMessage} from '../../../src/lib/smsReporting.ts';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface SasuSyncSendResult {
  ok: boolean;
  retryable: boolean;
  httpStatus: number;
  taskId?: string;
  jobId?: string;
  queued?: boolean;
  idempotentReplay?: boolean;
  error?: string;
  retryAfterSeconds?: number;
  raw?: Record<string, unknown>;
}

export interface SasuSyncBatchSendResult {
  ok: boolean;
  retryable: boolean;
  partsSent: number;
  totalParts: number;
  taskIds: string[];
  firstTaskId?: string;
  error?: string;
  retryAfterSeconds?: number;
  responses: Record<string, unknown>[];
}

export interface SasuSyncStatusResult {
  ok: boolean;
  deliveryStatus?: 'delivered' | 'failed' | 'submitted';
  providerStatus?: string;
  firstMessageId?: string;
  deliveredAt?: string;
  raw?: Record<string, unknown>;
  error?: string;
}

const RETRYABLE_HTTP = new Set([408, 425, 429, 500, 502, 503, 504]);

export async function sendSasuSyncSingleSms(params: {
  config: SmsDispatchConfig;
  recipient: string;
  message: string;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
  fetchImpl?: FetchLike;
}): Promise<SasuSyncSendResult> {
  const {config, recipient, message, idempotencyKey, metadata} = params;
  const doFetch = params.fetchImpl ?? fetch;
  const endpoint = `${config.sasusyncBaseUrl}${
    config.sasusyncSandbox ? '/smssandbox/v1/send' : '/api/v1/send'
  }`;

  let response: Response;
  try {
    response = await doFetch(endpoint, {
      method: 'POST',
      headers: {
        'X-API-Key': config.sasusyncApiKey,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey.slice(0, 255),
      },
      body: JSON.stringify({
        sender: config.sasusyncSenderId.slice(0, 11),
        recipients: [recipient],
        message,
        ...(metadata ? {metadata} : {}),
      }),
    });
  } catch (err) {
    return {
      ok: false,
      retryable: true,
      httpStatus: 0,
      error: `Network error calling SasuSync: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let body: Record<string, unknown> = {};
  try {
    const text = await response.text();
    if (text) body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = {};
  }

  if (response.ok && body.success === true) {
    const data = (body.data && typeof body.data === 'object' ? body.data : {}) as Record<
      string,
      unknown
    >;
    return {
      ok: true,
      retryable: false,
      httpStatus: response.status,
      taskId: typeof data.task_id === 'string' ? data.task_id : undefined,
      jobId: typeof data.job_id === 'string' ? data.job_id : undefined,
      queued: body.queued === true,
      idempotentReplay: body.idempotent_replay === true,
      raw: body,
    };
  }

  const retryAfterHeader = response.headers.get('retry-after');
  const retryAfterSeconds = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : undefined;
  const messageText =
    (typeof body.message === 'string' && body.message) ||
    (typeof body.error === 'string' && body.error) ||
    `SasuSync rejected request with HTTP ${response.status}`;

  return {
    ok: false,
    retryable: RETRYABLE_HTTP.has(response.status),
    httpStatus: response.status,
    error: messageText,
    retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : undefined,
    raw: body,
  };
}

export async function sendSasuSyncReportSms(params: {
  config: SmsDispatchConfig;
  recipient: string;
  message: string;
  baseIdempotencyKey: string;
  metadata?: Record<string, unknown>;
  fetchImpl?: FetchLike;
}): Promise<SasuSyncBatchSendResult> {
  const parts = splitSmsMessage(params.message);
  const taskIds: string[] = [];
  const responses: Record<string, unknown>[] = [];

  for (let i = 0; i < parts.length; i += 1) {
    const partKey =
      parts.length === 1
        ? params.baseIdempotencyKey
        : `${params.baseIdempotencyKey}:p${i + 1}`;

    const res = await sendSasuSyncSingleSms({
      config: params.config,
      recipient: params.recipient,
      message: parts[i],
      idempotencyKey: partKey,
      metadata: {
        ...params.metadata,
        part_index: i + 1,
        part_total: parts.length,
      },
      fetchImpl: params.fetchImpl,
    });

    if (res.raw) responses.push(res.raw);
    if (!res.ok) {
      return {
        ok: false,
        retryable: res.retryable,
        partsSent: i,
        totalParts: parts.length,
        taskIds,
        firstTaskId: taskIds[0],
        error: res.error,
        retryAfterSeconds: res.retryAfterSeconds,
        responses,
      };
    }

    if (res.taskId) taskIds.push(res.taskId);
  }

  return {
    ok: true,
    retryable: false,
    partsSent: parts.length,
    totalParts: parts.length,
    taskIds,
    firstTaskId: taskIds[0],
    responses,
  };
}

export async function fetchSasuSyncTaskStatus(params: {
  config: SmsDispatchConfig;
  taskId: string;
  fetchImpl?: FetchLike;
}): Promise<SasuSyncStatusResult> {
  const doFetch = params.fetchImpl ?? fetch;
  const endpoint = `${params.config.sasusyncBaseUrl}/api/v1/status/${encodeURIComponent(
    params.taskId,
  )}`;

  let response: Response;
  try {
    response = await doFetch(endpoint, {
      method: 'GET',
      headers: {
        'X-API-Key': params.config.sasusyncApiKey,
      },
    });
  } catch (err) {
    return {
      ok: false,
      error: `Network error checking SasuSync status: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }

  let body: Record<string, unknown> = {};
  try {
    const text = await response.text();
    if (text) body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = {};
  }

  if (!response.ok) {
    return {
      ok: false,
      error:
        (typeof body.message === 'string' && body.message) ||
        `SasuSync status check failed (${response.status})`,
      raw: body,
    };
  }

  const providerStatus = String(
    body.delivery_status ?? (body.data as Record<string, unknown> | undefined)?.status ?? 'unknown',
  ).toLowerCase();

  let deliveryStatus: 'delivered' | 'failed' | 'submitted' = 'submitted';
  if (providerStatus === 'delivered') deliveryStatus = 'delivered';
  else if (providerStatus === 'failed' || providerStatus === 'expired') deliveryStatus = 'failed';

  const messages = Array.isArray(body.messages)
    ? (body.messages as Array<Record<string, unknown>>)
    : [];
  const firstMsg = messages[0];

  return {
    ok: true,
    deliveryStatus,
    providerStatus,
    firstMessageId: typeof firstMsg?.message_id === 'string' ? firstMsg.message_id : undefined,
    deliveredAt: typeof firstMsg?.delivered_at === 'string' ? firstMsg.delivered_at : undefined,
    raw: body,
  };
}

export async function verifySasuSyncWebhookSignature(
  rawBody: Uint8Array | string,
  signatureHeader: string | null | undefined,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader || !secret) return false;
  const normalizedSig = signatureHeader.trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedSig)) return false;

  const keyBytes = utf8ToBytes(secret);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer as ArrayBuffer,
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  );

  const payloadBytes = typeof rawBody === 'string' ? utf8ToBytes(rawBody) : rawBody;
  const sigBuf = await crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    payloadBytes.buffer.slice(
      payloadBytes.byteOffset,
      payloadBytes.byteOffset + payloadBytes.byteLength,
    ) as ArrayBuffer,
  );

  let expectedHex = '';
  for (const byte of new Uint8Array(sigBuf)) {
    expectedHex += byte.toString(16).padStart(2, '0');
  }

  return constantTimeEquals(expectedHex, normalizedSig);
}
