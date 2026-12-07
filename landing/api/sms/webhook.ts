import {apiError, json, methodGuard, notConfigured} from '../_lib/http.ts';
import {getSmsBaseConfig} from '../_lib/sms-env.ts';
import {processSasuSyncWebhook} from '../_lib/sms-service.ts';
import {BackendError} from '../_lib/supabase.ts';

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getSmsBaseConfig();
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);

  let rawBody: Uint8Array;
  try {
    rawBody = new Uint8Array(await request.arrayBuffer());
  } catch {
    return apiError(400, 'invalid_body', 'Could not read webhook body.');
  }

  if (rawBody.length === 0) {
    return apiError(400, 'empty_body', 'Webhook body is empty.');
  }

  const signatureHeader =
    request.headers.get('x-webhook-signature') ??
    request.headers.get('x-sasusync-signature');

  try {
    const result = await processSasuSyncWebhook({
      cfg: cfgRes.config,
      rawBody,
      signatureHeader,
    });
    return json(result.body, result.status);
  } catch (err) {
    if (err instanceof BackendError) {
      return apiError(err.status, 'sms_webhook_error', err.message);
    }
    return apiError(500, 'sms_webhook_error', 'Failed to process SasuSync delivery webhook.');
  }
}
