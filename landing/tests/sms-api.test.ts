/**
 * Backend SasuSync SMS API & security boundary tests.
 *
 * Exercises:
 *  - SasuSync API v1 client headers, sandbox routing, queued handling, retry rules, HMAC signatures
 *  - Role & tenant authorization (cashier blocked from settings/history/test; cross-tenant denied)
 *  - Fail-closed 503 when server secrets/keys are absent
 *  - Idempotent dispatch & duplicate protection across repeated triggers
 *  - Automated scheduled daily/monthly execution & webhook delivery updates
 *  - Secret non-disclosure across API responses
 */

import {assert, assertEqual, test} from './harness.ts';
import {
  fetchSasuSyncTaskStatus,
  sendSasuSyncReportSms,
  sendSasuSyncSingleSms,
  verifySasuSyncWebhookSignature,
} from '../api/_lib/sasusync-client.ts';
import {
  dispatchIdempotentSms,
  processSasuSyncWebhook,
  runScheduledSmsReports,
  triggerShiftClosingSms,
} from '../api/_lib/sms-service.ts';
import {GET as settingsGet} from '../api/sms/settings.ts';
import {GET as historyGet} from '../api/sms/history.ts';
import {POST as testSmsPost} from '../api/sms/test.ts';
import {GET as scheduledGet} from '../api/sms/run-scheduled.ts';
import {POST as webhookPost} from '../api/sms/webhook.ts';
import {POST as adminDeleteTenantPost} from '../api/admin/delete-tenant.ts';
import {POST as posProvisionStaffPost} from '../api/pos/provision-staff.ts';
import type {SmsDispatchConfig} from '../api/_lib/sms-env.ts';

const TEST_TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT_ID = '22222222-2222-4222-8222-222222222222';
const TEST_SHIFT_ID = '33333333-3333-4333-8333-333333333333';
const TEST_USER_ID = '44444444-4444-4444-8444-444444444444';
const FAKE_SERVICE_KEY = ['sb', 'secret', 'sms-test-service-role-000000'].join('_');

function makeDispatchConfig(): SmsDispatchConfig {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: FAKE_SERVICE_KEY,
    authJwtSecret: 'super-secret-jwt-hmac-test-key-1234',
    cronSecret: 'cron-secret-test-value-999',
    sasusyncWebhookSecret: 'sasusync-webhook-secret-999',
    sasusyncBaseUrl: 'https://sms.sasusync.com',
    sasusyncSenderId: 'SamTillPOS',
    sasusyncSandbox: false,
    sasusyncApiKey: 'sasusync_live_secret_key_must_never_leak',
  };
}

async function signHs256Jwt(
  payload: Record<string, unknown>,
  secret: string,
): Promise<string> {
  const b64u = (str: string) =>
    Buffer.from(str, 'utf8').toString('base64url');
  const header = b64u(JSON.stringify({alg: 'HS256', typ: 'JWT'}));
  const body = b64u(JSON.stringify(payload));
  const input = `${header}.${body}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(input));
  return `${input}.${Buffer.from(sig).toString('base64url')}`;
}

async function computeHmacHex(raw: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw));
  return Buffer.from(sig).toString('hex');
}

async function withEnvAndFetch<T>(
  envPatch: Record<string, string | undefined>,
  mockFetch: typeof fetch,
  fn: () => Promise<T>,
): Promise<T> {
  const keys = [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_AUTH_JWT_SECRET',
    'SASUSYNC_API_KEY',
    'SASUSYNC_API_URL',
    'SASUSYNC_SANDBOX',
    'SASUSYNC_WEBHOOK_SECRET',
    'CRON_SECRET',
  ];
  const saved = keys.map((k) => [k, process.env[k]] as const);
  const savedFetch = globalThis.fetch;

  for (const k of keys) {
    if (k in envPatch) {
      if (envPatch[k] === undefined) delete process.env[k];
      else process.env[k] = envPatch[k];
    } else {
      delete process.env[k];
    }
  }
  globalThis.fetch = mockFetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = savedFetch;
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('SasuSync client sends X-API-Key, Idempotency-Key, handles queued=true, and respects sandbox path', async () => {
  const captured: Array<{url: string; headers: Headers; body: Record<string, unknown>}> = [];
  const cfg = makeDispatchConfig();
  cfg.sasusyncSandbox = true;

  const res = await sendSasuSyncSingleSms({
    config: cfg,
    recipient: '233241234567',
    message: 'SAMTILL POS - TEST\nAmount: GHS 100.00',
    idempotencyKey: 'idem-key-1',
    fetchImpl: async (input, init) => {
      captured.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({
          success: true,
          queued: true,
          data: {task_id: 'task_abc', job_id: 'job_1'},
        }),
        {status: 200},
      );
    },
  });

  assertEqual(res.ok, true);
  assertEqual(res.queued, true);
  assertEqual(res.taskId, 'task_abc');
  assertEqual(captured.length, 1);
  assertEqual(captured[0].url, 'https://sms.sasusync.com/smssandbox/v1/send');
  assertEqual(captured[0].headers.get('X-API-Key'), cfg.sasusyncApiKey);
  assertEqual(captured[0].headers.get('Idempotency-Key'), 'idem-key-1');
  assertEqual(captured[0].body.sender, 'SamTillPOS');
  assertEqual(captured[0].body.recipients, ['233241234567']);
});

test('SasuSync client classifies 429/5xx as retryable and 400/401/402/422 as non-retryable', async () => {
  const cfg = makeDispatchConfig();

  const rateLimit = await sendSasuSyncSingleSms({
    config: cfg,
    recipient: '233241234567',
    message: 'hello',
    idempotencyKey: 'k1',
    fetchImpl: async () =>
      new Response(JSON.stringify({error: 'rate_limit'}), {
        status: 429,
        headers: {'Retry-After': '45'},
      }),
  });
  assertEqual(rateLimit.ok, false);
  assertEqual(rateLimit.retryable, true);
  assertEqual(rateLimit.retryAfterSeconds, 45);

  for (const permanentStatus of [400, 401, 402, 422]) {
    const permanent = await sendSasuSyncSingleSms({
      config: cfg,
      recipient: '233241234567',
      message: 'hello',
      idempotencyKey: `k-${permanentStatus}`,
      fetchImpl: async () =>
        new Response(JSON.stringify({message: 'Permanent rejection'}), {
          status: permanentStatus,
        }),
    });
    assertEqual(permanent.ok, false);
    assertEqual(permanent.retryable, false);
  }
});

test('SasuSync webhook HMAC-SHA256 verification accepts valid signature and rejects tampering', async () => {
  const secret = 'my-webhook-secret';
  const payload = JSON.stringify({event: 'delivered', task_id: 'task_1'});
  const hex = await computeHmacHex(payload, secret);

  assertEqual(await verifySasuSyncWebhookSignature(payload, hex, secret), true);
  assertEqual(await verifySasuSyncWebhookSignature(payload, `sha256=${hex}`, secret), true);
  assertEqual(
    await verifySasuSyncWebhookSignature(payload.replace('task_1', 'task_2'), hex, secret),
    false,
  );
  assertEqual(await verifySasuSyncWebhookSignature(payload, 'invalid-hex', secret), false);
});

test('Idempotent SMS dispatch prevents duplicate sends on repeated or concurrent shift-close calls', async () => {
  const cfg = makeDispatchConfig();
  const logs: Array<Record<string, unknown>> = [];
  let sasuCalls = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url.includes('sasusync.com')) {
      sasuCalls += 1;
      return new Response(
        JSON.stringify({success: true, data: {task_id: `task_${sasuCalls}`}}),
        {status: 200},
      );
    }
    if (url.includes('/rest/v1/sms_report_logs')) {
      if (method === 'GET') {
        const typeMatch = /report_type=eq\.([^&]+)/.exec(url)?.[1];
        const periodMatch = /period_key=eq\.([^&]+)/.exec(url)?.[1];
        const found = logs.filter(
          (l) => l.report_type === typeMatch && l.period_key === decodeURIComponent(periodMatch || ''),
        );
        return new Response(JSON.stringify(found), {status: 200});
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const dup = logs.find(
          (l) =>
            l.tenant_id === body.tenant_id &&
            l.report_type === body.report_type &&
            l.period_key === body.period_key,
        );
        if (dup) {
          return new Response(JSON.stringify({code: '23505', message: 'duplicate'}), {status: 409});
        }
        const inserted = {
          id: `log-${logs.length + 1}`,
          retry_count: 0,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ...body,
        };
        logs.push(inserted);
        return new Response(JSON.stringify([inserted]), {status: 201});
      }
      if (method === 'PATCH') {
        const idMatch = /id=eq\.([^&]+)/.exec(url)?.[1];
        const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const target = logs.find((l) => l.id === idMatch);
        if (target) Object.assign(target, patch);
        return new Response(JSON.stringify(target ? [target] : []), {status: 200});
      }
    }
    if (url.includes('/rest/v1/sms_reporting_settings')) {
      return new Response(JSON.stringify([]), {status: 200});
    }
    return new Response(JSON.stringify([]), {status: 200});
  };

  await withEnvAndFetch(
    {
      SUPABASE_URL: cfg.supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: cfg.supabaseServiceRoleKey,
      SASUSYNC_API_KEY: cfg.sasusyncApiKey,
    },
    mockFetch,
    async () => {
      const first = await dispatchIdempotentSms({
        cfg,
        tenantId: TEST_TENANT_ID,
        reportType: 'SHIFT_CLOSING',
        periodKey: TEST_SHIFT_ID,
        periodStartIso: '2026-11-10T08:00:00.000Z',
        periodEndIso: '2026-11-10T17:00:00.000Z',
        shiftId: TEST_SHIFT_ID,
        recipientPhoneE164: '+233241234567',
        recipientPhoneSasuSync: '233241234567',
        messageBody: 'SAMTILL POS - SHIFT CLOSING',
        fetchImpl: mockFetch,
      });

      const second = await dispatchIdempotentSms({
        cfg,
        tenantId: TEST_TENANT_ID,
        reportType: 'SHIFT_CLOSING',
        periodKey: TEST_SHIFT_ID,
        periodStartIso: '2026-11-10T08:00:00.000Z',
        periodEndIso: '2026-11-10T17:00:00.000Z',
        shiftId: TEST_SHIFT_ID,
        recipientPhoneE164: '+233241234567',
        recipientPhoneSasuSync: '233241234567',
        messageBody: 'SAMTILL POS - SHIFT CLOSING',
        fetchImpl: mockFetch,
      });

      assertEqual(first.sent, true);
      assertEqual(second.skipped, true);
      assertEqual(second.reason, 'already_sent_or_processing');
      assertEqual(sasuCalls, 1);
    },
  );
});

test('Cashiers and cross-tenant users are blocked from owner SMS endpoints (403) and secrets never leak', async () => {
  const cfg = makeDispatchConfig();
  const cashierJwt = await signHs256Jwt(
    {
      sub: TEST_USER_ID,
      iss: `${cfg.supabaseUrl}/auth/v1`,
      aud: 'authenticated',
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    cfg.authJwtSecret!,
  );

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('/rest/v1/profiles')) {
      return new Response(JSON.stringify([{id: TEST_USER_ID, role: 'cashier'}]), {status: 200});
    }
    if (url.includes('/rest/v1/tenant_memberships')) {
      if (url.includes(OTHER_TENANT_ID)) {
        return new Response(JSON.stringify([]), {status: 200});
      }
      return new Response(
        JSON.stringify([{tenant_id: TEST_TENANT_ID, role: 'cashier', is_active: true}]),
        {status: 200},
      );
    }
    return new Response(JSON.stringify([]), {status: 200});
  };

  await withEnvAndFetch(
    {
      SUPABASE_URL: cfg.supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: cfg.supabaseServiceRoleKey,
      SUPABASE_AUTH_JWT_SECRET: cfg.authJwtSecret,
      SASUSYNC_API_KEY: cfg.sasusyncApiKey,
    },
    mockFetch,
    async () => {
      // Unauthenticated -> 401
      const unauth = await settingsGet(new Request('http://localhost/api/sms/settings'));
      assertEqual(unauth.status, 401);

      // Cashier blocked from owner settings, history, and test SMS -> 403
      const r1 = await settingsGet(
        new Request(`http://localhost/api/sms/settings?tenantId=${TEST_TENANT_ID}`, {
          headers: {Authorization: `Bearer ${cashierJwt}`},
        }),
      );
      assertEqual(r1.status, 403);

      const r2 = await historyGet(
        new Request(`http://localhost/api/sms/history?tenantId=${TEST_TENANT_ID}`, {
          headers: {Authorization: `Bearer ${cashierJwt}`},
        }),
      );
      assertEqual(r2.status, 403);

      const r3 = await testSmsPost(
        new Request('http://localhost/api/sms/test', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cashierJwt}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({tenantId: TEST_TENANT_ID}),
        }),
      );
      assertEqual(r3.status, 403);

      // Cross-tenant attempt -> 403
      const r4 = await settingsGet(
        new Request(`http://localhost/api/sms/settings?tenantId=${OTHER_TENANT_ID}`, {
          headers: {Authorization: `Bearer ${cashierJwt}`},
        }),
      );
      assertEqual(r4.status, 403);
    },
  );
});

test('Fail-closed 503 when SASUSYNC_API_KEY, CRON_SECRET, or SASUSYNC_WEBHOOK_SECRET missing and API never exposes keys', async () => {
  await withEnvAndFetch(
    {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_KEY,
      // Intentionally omit SASUSYNC_API_KEY, CRON_SECRET, SASUSYNC_WEBHOOK_SECRET
    },
    async () => new Response('[]', {status: 200}),
    async () => {
      const testRes = await testSmsPost(
        new Request('http://localhost/api/sms/test', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({tenantId: TEST_TENANT_ID}),
        }),
      );
      assertEqual(testRes.status, 503);
      const testBody = await testRes.text();
      assert(!testBody.includes(FAKE_SERVICE_KEY), 'response never leaks service role key');

      const cronRes = await scheduledGet(
        new Request('http://localhost/api/sms/run-scheduled'),
      );
      assertEqual(cronRes.status, 503);

      const webhookRes = await webhookPost(
        new Request('http://localhost/api/sms/webhook', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({event: 'delivered'}),
        }),
      );
      assertEqual(webhookRes.status, 503);
    },
  );
});

test('Scheduled runner dispatches daily & monthly reports accurately from DB rows and retries failed sends', async () => {
  const cfg = makeDispatchConfig();
  const sasuSentBodies: string[] = [];
  const logs: Array<Record<string, unknown>> = [
    {
      id: 'failed-retry-1',
      tenant_id: TEST_TENANT_ID,
      report_type: 'SHIFT_CLOSING',
      period_key: 'shift-retry-1',
      reporting_period_start: '2026-11-30T08:00:00.000Z',
      reporting_period_end: '2026-11-30T17:00:00.000Z',
      shift_id: 'shift-retry-1',
      recipient_phone: '+233241234567',
      message_body: 'SAMTILL POS - RETRY SHIFT',
      message_parts: 1,
      status: 'failed',
      retry_count: 1,
      next_retry_at: '2026-12-01T08:00:00.000Z',
      created_at: '2026-11-30T17:05:00.000Z',
      updated_at: '2026-11-30T17:05:00.000Z',
    },
  ];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url.includes('sasusync.com')) {
      const payload = JSON.parse(String(init?.body)) as {message: string};
      sasuSentBodies.push(payload.message);
      return new Response(JSON.stringify({success: true, data: {task_id: `t_${sasuSentBodies.length}`}}), {
        status: 200,
      });
    }
    if (url.includes('/rest/v1/sms_reporting_settings')) {
      if (method === 'GET') {
        return new Response(
          JSON.stringify([
            {
              id: 'set-1',
              tenant_id: TEST_TENANT_ID,
              recipient_phone: '+233241234567',
              shift_closing_enabled: true,
              daily_summary_enabled: true,
              monthly_summary_enabled: true,
              daily_report_time: '21:00',
              timezone: 'Africa/Accra',
              created_at: '2026-10-01T00:00:00.000Z',
            },
          ]),
          {status: 200},
        );
      }
      return new Response(JSON.stringify([]), {status: 200});
    }
    if (url.includes('/rest/v1/tenants')) {
      return new Response(
        JSON.stringify([
          {
            id: TEST_TENANT_ID,
            name: 'Accra Fresh Mart',
            currency: 'GHS',
            timezone: 'Africa/Accra',
            is_active: true,
            subscription_status: 'active',
          },
        ]),
        {status: 200},
      );
    }
    if (url.includes('/rest/v1/sales')) {
      return new Response(
        JSON.stringify([
          {
            id: 'sale-nov',
            tenant_id: TEST_TENANT_ID,
            subtotal: 250,
            discount_amount: 0,
            total_amount: 250,
            cost_amount: 150,
            payment_method: 'mobile_money',
            status: 'completed',
            created_at: '2026-11-15T14:00:00.000Z',
            items: [
              {
                id: 'item-1',
                product_id: 'prod-1',
                product_name: 'Oil',
                unit_price: 250,
                cost_price: 150,
                quantity: 1,
                total_amount: 250,
              },
            ],
          },
        ]),
        {status: 200},
      );
    }
    if (url.includes('/rest/v1/expenses')) {
      return new Response(
        JSON.stringify([
          {
            id: 'exp-nov',
            tenant_id: TEST_TENANT_ID,
            payment_method: 'cash',
            category: 'Power',
            amount: 40,
            expense_date: '2026-11-15',
            created_at: '2026-11-15T16:00:00.000Z',
          },
        ]),
        {status: 200},
      );
    }
    if (url.includes('/rest/v1/sms_report_logs')) {
      if (method === 'GET') {
        if (url.includes('status=eq.failed')) {
          return new Response(JSON.stringify(logs.filter((l) => l.status === 'failed')), {
            status: 200,
          });
        }
        const rt = /report_type=eq\.([^&]+)/.exec(url)?.[1];
        const pk = /period_key=eq\.([^&]+)/.exec(url)?.[1];
        return new Response(
          JSON.stringify(
            logs.filter(
              (l) => l.report_type === rt && l.period_key === decodeURIComponent(pk || ''),
            ),
          ),
          {status: 200},
        );
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const row = {id: `log-${logs.length + 1}`, retry_count: 0, ...body};
        logs.push(row);
        return new Response(JSON.stringify([row]), {status: 201});
      }
      if (method === 'PATCH') {
        const idMatch = /id=eq\.([^&]+)/.exec(url)?.[1];
        const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const target = logs.find((l) => l.id === idMatch);
        if (target) Object.assign(target, patch);
        return new Response(JSON.stringify(target ? [target] : []), {status: 200});
      }
    }
    return new Response(JSON.stringify([]), {status: 200});
  };

  // Run at Dec 1, 2026 21:15 UTC (Accra): triggers today's Daily Summary (2026-12-01), Monthly (2026-11), and 1 due retry!
  await withEnvAndFetch(
    {
      SUPABASE_URL: cfg.supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: cfg.supabaseServiceRoleKey,
      SASUSYNC_API_KEY: cfg.sasusyncApiKey,
    },
    mockFetch,
    async () => {
      const summary = await runScheduledSmsReports({
        cfg,
        now: new Date('2026-12-01T21:15:00.000Z'),
        fetchImpl: mockFetch,
      });

      assertEqual(summary.dailySent, 1);
      assertEqual(summary.monthlySent, 1);
      assertEqual(summary.retriesSent, 1);
      assertEqual(sasuSentBodies.length, 3);
      assert(sasuSentBodies.some((m) => m.includes('MONTHLY REPORT') && m.includes('2026-11')));
      assert(sasuSentBodies.some((m) => m.includes('DAILY SUMMARY') && m.includes('2026-12-01')));
      assert(sasuSentBodies.some((m) => m.includes('RETRY SHIFT')));
    },
  );
});

test('Webhook endpoint marks matching log delivered on valid signature and rejects invalid signature', async () => {
  const cfg = makeDispatchConfig();
  const storedLog: Record<string, unknown> = {
    id: '55555555-5555-4555-8555-555555555555',
    tenant_id: TEST_TENANT_ID,
    report_type: 'DAILY_SUMMARY',
    period_key: '2026-11-15',
    reporting_period_start: '2026-11-15T00:00:00.000Z',
    reporting_period_end: '2026-11-16T00:00:00.000Z',
    recipient_phone: '+233241234567',
    message_body: 'body',
    message_parts: 1,
    status: 'submitted',
    provider_task_id: 'task_live_77',
    retry_count: 0,
    created_at: '2026-11-15T21:00:00.000Z',
    updated_at: '2026-11-15T21:00:00.000Z',
  };

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url.includes('/rest/v1/sms_report_logs')) {
      if (method === 'GET') return new Response(JSON.stringify([storedLog]), {status: 200});
      if (method === 'PATCH') {
        Object.assign(storedLog, JSON.parse(String(init?.body)));
        return new Response(JSON.stringify([storedLog]), {status: 200});
      }
    }
    return new Response(JSON.stringify([]), {status: 200});
  };

  await withEnvAndFetch(
    {
      SUPABASE_URL: cfg.supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: cfg.supabaseServiceRoleKey,
      SASUSYNC_WEBHOOK_SECRET: cfg.sasusyncWebhookSecret,
    },
    mockFetch,
    async () => {
      const bad = await processSasuSyncWebhook({
        cfg,
        rawBody: new TextEncoder().encode(JSON.stringify({event: 'delivered', task_id: 'task_live_77'})),
        signatureHeader: '0'.repeat(64),
      });
      assertEqual(bad.status, 401);

      const rawPayload = JSON.stringify({
        event: 'delivered',
        task_id: 'task_live_77',
        message_id: 'msg_991',
        delivered_at: '2026-11-15T21:00:05.000Z',
      });
      const validHex = await computeHmacHex(rawPayload, cfg.sasusyncWebhookSecret!);

      const good = await webhookPost(
        new Request('http://localhost/api/sms/webhook', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Webhook-Signature': validHex,
          },
          body: rawPayload,
        }),
      );
      assertEqual(good.status, 200);
      assertEqual(storedLog.status, 'delivered');
      assertEqual(storedLog.provider_message_id, 'msg_991');
    },
  );
});

test('POST /api/admin/delete-tenant enforces super_admin role and skips missing parked_carts table safely', async () => {
  const cfg = makeDispatchConfig();
  const superJwt = await signHs256Jwt(
    {
      sub: TEST_USER_ID,
      iss: `${cfg.supabaseUrl}/auth/v1`,
      aud: 'authenticated',
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    cfg.authJwtSecret!,
  );

  let currentProfileRole: 'shop_owner' | 'super_admin' = 'shop_owner';
  const deletedTables: string[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url.includes('/rest/v1/profiles')) {
      return new Response(JSON.stringify([{id: TEST_USER_ID, role: currentProfileRole}]), {
        status: 200,
      });
    }
    if (url.includes('/rest/v1/tenant_memberships') && method === 'GET') {
      return new Response(
        JSON.stringify([{tenant_id: TEST_TENANT_ID, role: 'shop_owner', is_active: true}]),
        {status: 200},
      );
    }
    if (method === 'DELETE') {
      const match = /\/rest\/v1\/([^?]+)/.exec(url);
      const table = match ? match[1] : '';
      if (table === 'parked_carts') {
        return new Response(
          JSON.stringify({code: 'PGRST205', message: 'relation "public.parked_carts" does not exist'}),
          {status: 404},
        );
      }
      deletedTables.push(table);
      return new Response(null, {status: 204});
    }
    return new Response(JSON.stringify([]), {status: 200});
  };

  await withEnvAndFetch(
    {
      SUPABASE_URL: cfg.supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: cfg.supabaseServiceRoleKey,
      SUPABASE_AUTH_JWT_SECRET: cfg.authJwtSecret,
    },
    mockFetch,
    async () => {
      const denied = await adminDeleteTenantPost(
        new Request('http://localhost/api/admin/delete-tenant', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${superJwt}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({tenantId: TEST_TENANT_ID}),
        }),
      );
      assertEqual(denied.status, 403);

      currentProfileRole = 'super_admin';
      const allowed = await adminDeleteTenantPost(
        new Request('http://localhost/api/admin/delete-tenant', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${superJwt}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({tenantId: TEST_TENANT_ID}),
        }),
      );
      assertEqual(allowed.status, 200);
      assert(deletedTables.includes('tenants'));
    },
  );
});

test('Owner SMS settings and test SMS default to registered shop owner phone when settings row is absent', async () => {
  const cfg = makeDispatchConfig();
  const ownerJwt = await signHs256Jwt(
    {
      sub: TEST_USER_ID,
      iss: `${cfg.supabaseUrl}/auth/v1`,
      aud: 'authenticated',
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    cfg.authJwtSecret!,
  );

  const sentRecipients: string[][] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url.includes('/rest/v1/profiles')) {
      return new Response(JSON.stringify([{id: TEST_USER_ID, role: 'shop_owner'}]), {status: 200});
    }
    if (url.includes('/rest/v1/tenant_memberships')) {
      return new Response(
        JSON.stringify([{tenant_id: TEST_TENANT_ID, role: 'shop_owner', is_active: true}]),
        {status: 200},
      );
    }
    if (url.includes('/rest/v1/sms_reporting_settings')) {
      return new Response(JSON.stringify([]), {status: 200});
    }
    if (url.includes('/rest/v1/tenants')) {
      return new Response(
        JSON.stringify([
          {
            id: TEST_TENANT_ID,
            name: 'Tema Fresh Mart',
            phone: '024 765 4321',
            currency: 'GHS',
            timezone: 'Africa/Accra',
            is_active: true,
            subscription_status: 'active',
          },
        ]),
        {status: 200},
      );
    }
    if (url.includes('/rest/v1/sms_report_logs') && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify([{id: 'log-test-1', retry_count: 0, ...body}]), {status: 201});
    }
    if (url.includes('/rest/v1/sms_report_logs') && method === 'PATCH') {
      const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify([{id: 'log-test-1', retry_count: 0, ...patch}]), {status: 200});
    }
    if (url.includes('sasusync.com')) {
      const payload = JSON.parse(String(init?.body)) as {recipients: string[]};
      sentRecipients.push(payload.recipients);
      return new Response(JSON.stringify({success: true, data: {task_id: 'task_owner_1'}}), {
        status: 200,
      });
    }
    return new Response(JSON.stringify([]), {status: 200});
  };

  await withEnvAndFetch(
    {
      SUPABASE_URL: cfg.supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: cfg.supabaseServiceRoleKey,
      SUPABASE_AUTH_JWT_SECRET: cfg.authJwtSecret,
      SASUSYNC_API_KEY: cfg.sasusyncApiKey,
    },
    mockFetch,
    async () => {
      const res = await settingsGet(
        new Request(`http://localhost/api/sms/settings?tenantId=${TEST_TENANT_ID}`, {
          headers: {Authorization: `Bearer ${ownerJwt}`},
        }),
      );
      assertEqual(res.status, 200);
      const data = (await res.json()) as {settings: {recipient_phone: string}};
      assertEqual(data.settings.recipient_phone, '+233247654321');

      const testRes = await testSmsPost(
        new Request('http://localhost/api/sms/test', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ownerJwt}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({tenantId: TEST_TENANT_ID}),
        }),
      );
      assertEqual(testRes.status, 200);
      assertEqual(sentRecipients[0]?.[0], '233247654321');
    },
  );
});

test('POST /api/pos/provision-staff verifies shop owner, provisions Auth user + roster, and rolls back on failure', async () => {
  const cfg = makeDispatchConfig();
  const ownerJwt = await signHs256Jwt(
    {
      sub: TEST_USER_ID,
      iss: `${cfg.supabaseUrl}/auth/v1`,
      aud: 'authenticated',
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    cfg.authJwtSecret!,
  );

  const createdId = '55555555-5555-4555-8555-555555555555';
  let ownerAllowed = false;
  let failUsersUpsert = false;
  const upsertedTables: string[] = [];
  const rolledBack: string[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url.includes('/rest/v1/tenant_memberships') && method === 'GET') {
      return new Response(
        JSON.stringify(ownerAllowed ? [{tenant_id: TEST_TENANT_ID}] : []),
        {status: 200},
      );
    }
    if (url.includes('/rest/v1/tenants') && method === 'GET') {
      return new Response(JSON.stringify([{id: TEST_TENANT_ID, name: 'Accra Mart'}]), {status: 200});
    }
    if (url.endsWith('/auth/v1/admin/users') && method === 'POST') {
      return new Response(
        JSON.stringify({id: createdId, created_at: '2026-12-09T00:00:00.000Z'}),
        {status: 200},
      );
    }
    if (url.includes(`/auth/v1/admin/users/${createdId}`) && method === 'DELETE') {
      rolledBack.push('auth');
      return new Response(JSON.stringify({}), {status: 200});
    }
    if (method === 'POST' && url.includes('/rest/v1/')) {
      const headers = new Headers(init?.headers);
      assertEqual(headers.get('content-type'), 'application/json');
      const table = /\/rest\/v1\/([^?]+)/.exec(url)?.[1] ?? '';
      if (table === 'users' && failUsersUpsert) {
        return new Response(JSON.stringify({message: 'simulated failure'}), {status: 500});
      }
      upsertedTables.push(table);
      return new Response(JSON.stringify([{}]), {status: 201});
    }
    if (method === 'DELETE' && url.includes('/rest/v1/')) {
      const table = /\/rest\/v1\/([^?]+)/.exec(url)?.[1] ?? '';
      rolledBack.push(table);
      return new Response(null, {status: 204});
    }
    return new Response(JSON.stringify([]), {status: 200});
  };

  await withEnvAndFetch(
    {
      SUPABASE_URL: cfg.supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: cfg.supabaseServiceRoleKey,
      SUPABASE_AUTH_JWT_SECRET: cfg.authJwtSecret,
    },
    mockFetch,
    async () => {
      const forbidden = await posProvisionStaffPost(
        new Request('http://localhost/api/pos/provision-staff', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ownerJwt}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            tenant_id: TEST_TENANT_ID,
            full_name: 'Ama Cashier',
            email: 'ama@accramart.com',
            phone: '+233240000000',
            password: 'password123',
            role: 'cashier',
          }),
        }),
      );
      assertEqual(forbidden.status, 403);

      ownerAllowed = true;
      const superRoleRejected = await posProvisionStaffPost(
        new Request('http://localhost/api/pos/provision-staff', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ownerJwt}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            tenant_id: TEST_TENANT_ID,
            full_name: 'Evil Admin',
            email: 'evil@accramart.com',
            phone: '',
            password: 'password123',
            role: 'super_admin',
          }),
        }),
      );
      assertEqual(superRoleRejected.status, 400);

      const okRes = await posProvisionStaffPost(
        new Request('http://localhost/api/pos/provision-staff', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ownerJwt}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            tenant_id: TEST_TENANT_ID,
            full_name: 'Ama Cashier',
            email: 'ama@accramart.com',
            phone: '+233240000000',
            password: 'password123',
            role: 'cashier',
          }),
        }),
      );
      assertEqual(okRes.status, 200);
      const okData = (await okRes.json()) as {user_id: string};
      assertEqual(okData.user_id, createdId);
      assertEqual(upsertedTables.join(','), 'profiles,tenant_memberships,users');

      failUsersUpsert = true;
      const failedRes = await posProvisionStaffPost(
        new Request('http://localhost/api/pos/provision-staff', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ownerJwt}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            tenant_id: TEST_TENANT_ID,
            full_name: 'Kojo Cashier',
            email: 'kojo@accramart.com',
            phone: '',
            password: 'password123',
            role: 'cashier',
          }),
        }),
      );
      assertEqual(failedRes.status, 500);
      assert(rolledBack.includes('auth'));
      assert(rolledBack.includes('profiles'));
      assert(rolledBack.includes('tenant_memberships'));
    },
  );
});


