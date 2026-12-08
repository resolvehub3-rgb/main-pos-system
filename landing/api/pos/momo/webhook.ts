import type {Bytes} from '../../_lib/codec.ts';
import {getDatabaseConfig} from '../../_lib/env.ts';
import {apiError, json, methodGuard, notConfigured} from '../../_lib/http.ts';
import {tryHandlePosMomoWebhook} from '../../_lib/pos-momo-service.ts';

const MAX_WEBHOOK_BYTES = 1024 * 1024;

export async function POST(request: Request): Promise<Response> {
  const guard = methodGuard(request, 'POST');
  if (guard) return guard;

  const cfgRes = getDatabaseConfig(request);
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  const declaredLength = Number.parseInt(request.headers.get('content-length') ?? '0', 10);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_WEBHOOK_BYTES) {
    return apiError(413, 'payload_too_large', 'Payload too large.');
  }

  let raw: Bytes;
  try {
    raw = new Uint8Array(await request.arrayBuffer());
  } catch {
    return apiError(400, 'invalid_body', 'Could not read request body.');
  }
  if (raw.length === 0) {
    return apiError(400, 'invalid_body', 'Request body is empty.');
  }
  if (raw.length > MAX_WEBHOOK_BYTES) {
    return apiError(413, 'payload_too_large', 'Payload too large.');
  }

  let parsed: {status?: unknown; event?: unknown; data?: unknown};
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw)) as {
      status?: unknown;
      event?: unknown;
      data?: unknown;
    };
  } catch {
    return apiError(400, 'invalid_json', 'Payload is not valid JSON.');
  }

  if (typeof parsed.data !== 'object' || parsed.data === null || Array.isArray(parsed.data)) {
    return apiError(400, 'invalid_payload', 'Payload is missing a data object.');
  }

  const outcome = await tryHandlePosMomoWebhook(cfgRes.config, {
    rawBytes: raw,
    signatureHeader: request.headers.get('x-moolre-signature'),
    parsed: {
      status: parsed.status,
      event: parsed.event,
      data: parsed.data as Record<string, unknown>,
    },
    requirePosMatch: true,
  });

  return json(outcome.body, outcome.status);
}
