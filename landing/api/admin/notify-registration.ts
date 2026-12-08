/**
 * POST /api/admin/notify-registration — alerts the Super-Admin via SMS when a new
 * shop owner completes registration, including the admin approval login link.
 *
 * Security:
 *  - Never sends SMS to any client-supplied destination number; strictly resolves
 *    Super-Admin phone numbers on the server (`SUPER_ADMIN_PHONE` or DB admins).
 *  - IP rate-limited and deduplicated via deterministic Idempotency-Key.
 *  - Degrades cleanly (`smsSent: false`) if SMS credentials aren't configured so
 *    sign-up never blocks.
 */

import {
  dispatchSuperAdminRegistrationAlert,
  fetchAuthUserDetail,
} from '../_lib/account-sms.ts';
import {getDatabaseConfig} from '../_lib/env.ts';
import {
  clientIp,
  json,
  methodGuard,
  notConfigured,
  rateLimited,
  readJsonBody,
} from '../_lib/http.ts';
import {checkRateLimit, sharedBuckets} from '../_lib/rate-limit.ts';

const REGISTRATION_ALERT_RATE_RULE = {
  limit: 15,
  windowMs: 10 * 60 * 1000,
} as const;

const clean = (value: unknown, max = 140): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

export async function POST(request: Request): Promise<Response> {
  const wrongMethod = methodGuard(request, 'POST');
  if (wrongMethod) return wrongMethod;

  const cfgRes = getDatabaseConfig(request);
  if (!cfgRes.ok) return notConfigured(cfgRes.missing, cfgRes.invalid);
  const cfg = cfgRes.config;

  const ip = clientIp(request) || 'unknown';
  const rate = checkRateLimit(
    sharedBuckets,
    `notify-reg:${ip}`,
    REGISTRATION_ALERT_RATE_RULE,
    Date.now(),
  );
  if (!rate.allowed) {
    return rateLimited(rate.retryAfterSeconds);
  }

  const parsed = await readJsonBody<Record<string, unknown>>(request, 16 * 1024);
  if (!parsed.ok) return parsed.response;

  const body = parsed.value;
  const userId = clean(body.userId, 64) || undefined;

  // Authoritatively enrich from Supabase Auth Admin when userId is provided.
  const authRecord = userId ? await fetchAuthUserDetail(cfg, userId) : null;

  const email = authRecord?.email || clean(body.email, 254);
  const fullName = authRecord?.fullName || clean(body.fullName, 120) || 'Shop Owner';
  const phone = authRecord?.phone || clean(body.phone, 32);
  const shopName = authRecord?.shopName || clean(body.shopName, 120) || 'New SamTill Shop';
  const shopAddress = authRecord?.shopAddress || clean(body.shopAddress, 200) || undefined;

  if (!email && !userId) {
    return json({ok: true, smsSent: false, reason: 'missing_registration_identity'});
  }

  try {
    const result = await dispatchSuperAdminRegistrationAlert({
      cfg,
      userId: authRecord?.id ?? userId,
      email,
      fullName,
      phone,
      shopName,
      shopAddress,
    });
    return json({ok: true, ...result});
  } catch (err) {
    console.error('account-sms: registration admin alert failed:', err);
    return json({ok: true, smsSent: false, reason: 'unexpected_error'});
  }
}
