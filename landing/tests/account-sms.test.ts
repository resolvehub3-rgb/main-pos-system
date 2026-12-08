/**
 * Account lifecycle SMS endpoint & formatting tests:
 *  - Super-Admin alert SMS on new shop registration (includes #/login?next=admin)
 *  - Approved Shop Owner SMS to registered phone (includes #/login?next=account)
 *  - Authorization, validation, and graceful degradation checks
 */

import {POST as notifyApprovalPost} from '../api/admin/notify-approval.ts';
import {POST as notifyRegistrationPost} from '../api/admin/notify-registration.ts';
import {
  formatOwnerApprovedSms,
  formatSuperAdminRegistrationSms,
} from '../api/_lib/account-sms.ts';
import {assert, assertEqual, test} from './harness.ts';

const SUPABASE_URL = 'https://example-commerce.supabase.co';
const FAKE_SERVICE_ROLE_KEY = ['sb', 'secret', 'account-sms-test-000000000000'].join('_');
const JWT_SECRET = 'super-secret-jwt-test-hmac-key-987654321';
const ADMIN_UID = '11111111-1111-4111-8111-111111111111';
const OWNER_UID = '22222222-2222-4222-8222-222222222222';

async function signTestJwt(sub: string): Promise<string> {
  const b64u = (v: string) => Buffer.from(v, 'utf8').toString('base64url');
  const nowSec = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({alg: 'HS256', typ: 'JWT'}));
  const payload = b64u(
    JSON.stringify({
      sub,
      iss: `${SUPABASE_URL}/auth/v1`,
      aud: 'authenticated',
      role: 'authenticated',
      exp: nowSec + 3600,
    }),
  );
  const data = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(JWT_SECRET),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return `${data}.${Buffer.from(sig).toString('base64url')}`;
}

async function withEnvAndFetch<T>(
  patch: Record<string, string | undefined>,
  mockFetch: typeof fetch,
  fn: () => Promise<T>,
): Promise<T> {
  const keys = [
    'SUPABASE_COMMERCE_URL',
    'SUPABASE_COMMERCE_SERVICE_ROLE_KEY',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_AUTH_JWT_SECRET',
    'APP_BASE_URL',
    'SUPER_ADMIN_PHONE',
    'ADMIN_ALERT_PHONE',
    'SASUSYNC_API_KEY',
    'SASUSYNC_API_URL',
    'SASUSYNC_SANDBOX',
    'SASUSYNC_SENDER_ID',
  ];
  const saved = keys.map((k) => [k, process.env[k]] as const);
  const savedFetch = globalThis.fetch;

  for (const k of keys) {
    if (k in patch) {
      const val = patch[k];
      if (val === undefined) delete process.env[k];
      else process.env[k] = val;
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

test('account SMS formatting includes admin login URL and owner My Account login URL', () => {
  const adminMsg = formatSuperAdminRegistrationSms({
    appBaseUrl: 'https://samtill.app/',
    fullName: 'Yaw Boateng',
    email: 'owner@accracity.com',
    phone: '+233241234567',
    shopName: 'Accra City Supermarket',
    shopAddress: 'Accra, Ghana',
  });
  assert(adminMsg.includes('Accra City Supermarket (Accra, Ghana)'), 'contains shop & location');
  assert(adminMsg.includes('Yaw Boateng (+233241234567)'), 'contains owner name & phone');
  assert(adminMsg.includes('https://samtill.app/#/login?next=admin'), 'contains admin approval login link');

  const ownerMsg = formatOwnerApprovedSms({
    appBaseUrl: 'https://samtill.app/',
    fullName: 'Yaw Boateng',
    shopName: 'Accra City Supermarket',
  });
  assert(ownerMsg.includes('Accra City Supermarket'), 'contains shop name');
  assert(ownerMsg.includes('APPROVED'), 'mentions approval');
  assert(ownerMsg.includes('SamTill-POS-Setup.exe'), 'mentions .exe installer download');
  assert(ownerMsg.includes('https://samtill.app/#/login?next=account'), 'contains My Account login link');
});

test('POST /api/admin/notify-registration sends SMS to server SUPER_ADMIN_PHONE with admin approval URL', async () => {
  const sasuRequests: Array<{url: string; body: Record<string, unknown>}> = [];

  await withEnvAndFetch(
    {
      SUPABASE_COMMERCE_URL: SUPABASE_URL,
      SUPABASE_COMMERCE_SERVICE_ROLE_KEY: FAKE_SERVICE_ROLE_KEY,
      APP_BASE_URL: 'https://samtill.app',
      SUPER_ADMIN_PHONE: '0249998888',
      SASUSYNC_API_KEY: 'sasu_test_key',
      SASUSYNC_API_URL: 'https://sms.sasusync.com',
    },
    async (input, init) => {
      const url = String(input);
      if (url.startsWith(`${SUPABASE_URL}/auth/v1/admin/users/${OWNER_UID}`)) {
        return new Response(
          JSON.stringify({
            id: OWNER_UID,
            email: 'owner@accracity.com',
            user_metadata: {
              full_name: 'Yaw Boateng',
              phone: '+233241234567',
              shop_name: 'Accra City Supermarket',
              shop_address: 'Accra, Ghana',
            },
          }),
          {status: 200},
        );
      }
      if (url.includes('/api/v1/send')) {
        sasuRequests.push({
          url,
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        });
        return new Response(
          JSON.stringify({success: true, data: {task_id: 'task_admin_1'}}),
          {status: 200},
        );
      }
      return new Response('[]', {status: 200});
    },
    async () => {
      const res = await notifyRegistrationPost(
        new Request('https://samtill.app/api/admin/notify-registration', {
          method: 'POST',
          headers: {'content-type': 'application/json', 'x-forwarded-for': '198.51.100.10'},
          body: JSON.stringify({
            userId: OWNER_UID,
            email: 'owner@accracity.com',
            fullName: 'Yaw Boateng',
            phone: '0241234567',
            shopName: 'Accra City Supermarket',
            shopAddress: 'Accra, Ghana',
          }),
        }),
      );
      assertEqual(res.status, 200);
      const body = (await res.json()) as {ok: boolean; smsSent: boolean; recipients: number};
      assertEqual(body.ok, true);
      assertEqual(body.smsSent, true);
      assertEqual(body.recipients, 1);
      assertEqual(sasuRequests.length, 1);
      assertEqual(sasuRequests[0].body.recipients, ['233249998888'], 'sends only to server SUPER_ADMIN_PHONE');
      const msg = String(sasuRequests[0].body.message);
      assert(msg.includes('https://samtill.app/#/login?next=admin'), 'includes admin login URL');
      assert(msg.includes('Accra City Supermarket'), 'includes shop name');
    },
  );
});

test('POST /api/admin/notify-approval requires admin session and sends My Account link SMS to owner registered phone', async () => {
  const adminToken = await signTestJwt(ADMIN_UID);
  const nonAdminToken = await signTestJwt('33333333-3333-4333-8333-333333333333');
  const sasuRequests: Array<{body: Record<string, unknown>}> = [];

  await withEnvAndFetch(
    {
      SUPABASE_COMMERCE_URL: SUPABASE_URL,
      SUPABASE_COMMERCE_SERVICE_ROLE_KEY: FAKE_SERVICE_ROLE_KEY,
      SUPABASE_AUTH_JWT_SECRET: JWT_SECRET,
      APP_BASE_URL: 'https://samtill.app',
      SASUSYNC_API_KEY: 'sasu_test_key',
      SASUSYNC_API_URL: 'https://sms.sasusync.com',
    },
    async (input, init) => {
      const url = String(input);
      if (url.includes('/rest/v1/admin_users')) {
        return new Response(
          url.includes(ADMIN_UID) ? JSON.stringify([{user_id: ADMIN_UID}]) : '[]',
          {status: 200},
        );
      }
      if (url.includes(`/rest/v1/profiles?select=id,role&id=eq.`)) {
        return new Response('[]', {status: 200});
      }
      if (url.includes(`/rest/v1/profiles?select=id,email,full_name,phone,approval_status&id=eq.${OWNER_UID}`)) {
        return new Response(
          JSON.stringify([
            {
              id: OWNER_UID,
              email: 'owner@accracity.com',
              full_name: 'Yaw Boateng',
              phone: '+233241234567',
              approval_status: 'approved',
            },
          ]),
          {status: 200},
        );
      }
      if (url.startsWith(`${SUPABASE_URL}/auth/v1/admin/users/${OWNER_UID}`)) {
        return new Response(
          JSON.stringify({
            id: OWNER_UID,
            email: 'owner@accracity.com',
            user_metadata: {
              full_name: 'Yaw Boateng',
              phone: '+233241234567',
              shop_name: 'Accra City Supermarket',
              shop_address: 'Accra, Ghana',
            },
          }),
          {status: 200},
        );
      }
      if (url.includes('/rest/v1/audit_logs')) {
        return new Response('[]', {status: 201});
      }
      if (url.includes('/api/v1/send')) {
        sasuRequests.push({body: JSON.parse(String(init?.body)) as Record<string, unknown>});
        return new Response(
          JSON.stringify({success: true, data: {task_id: 'task_owner_1'}}),
          {status: 200},
        );
      }
      return new Response('[]', {status: 200});
    },
    async () => {
      // Unauthenticated request blocked
      const unauth = await notifyApprovalPost(
        new Request('https://samtill.app/api/admin/notify-approval', {
          method: 'POST',
          headers: {'content-type': 'application/json'},
          body: JSON.stringify({userId: OWNER_UID}),
        }),
      );
      assertEqual(unauth.status, 401);

      // Non-admin caller blocked
      const forbidden = await notifyApprovalPost(
        new Request('https://samtill.app/api/admin/notify-approval', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${nonAdminToken}`,
          },
          body: JSON.stringify({userId: OWNER_UID}),
        }),
      );
      assertEqual(forbidden.status, 403);

      // Valid super-admin sends SMS to owner's registered phone
      const ok = await notifyApprovalPost(
        new Request('https://samtill.app/api/admin/notify-approval', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({userId: OWNER_UID}),
        }),
      );
      assertEqual(ok.status, 200);
      const body = (await ok.json()) as {ok: boolean; smsSent: boolean; recipientPhone?: string};
      assertEqual(body.ok, true);
      assertEqual(body.smsSent, true);
      assertEqual(body.recipientPhone, '+233241234567');
      assertEqual(sasuRequests.length, 1);
      assertEqual(sasuRequests[0].body.recipients, ['233241234567']);
      const msg = String(sasuRequests[0].body.message);
      assert(msg.includes('https://samtill.app/#/login?next=account'), 'includes My Account login URL');
      assert(msg.includes('SamTill-POS-Setup.exe'), 'mentions .exe installer download');
      assert(msg.includes('Accra City Supermarket'), 'includes registered shop name');
    },
  );
});
