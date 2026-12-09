/**
 * Cashier Mobile Expense QR token, submission, realtime broadcast, fallback
 * audit_logs receipt storage, and owner list merge unit tests.
 * Uses stubbed `fetch` (no live Supabase calls).
 */

import {signExpenseQrToken, verifyExpenseQrToken} from '../api/_lib/expense-qr.ts';
import {buildTillCookieHeader, signTillSessionToken} from '../api/_lib/pos-momo-auth.ts';
import type {SmsBaseConfig} from '../api/_lib/sms-env.ts';
import {GET as listExpensesGet} from '../api/pos/expenses/list.ts';
import {POST as qrTokenPost} from '../api/pos/expenses/qr-token.ts';
import {GET as submitExpenseGet, POST as submitExpensePost} from '../api/pos/expenses/submit.ts';
import {assert, assertEqual, test} from './harness.ts';

const SUPABASE_URL = 'https://example-expense.supabase.co';
const SERVICE_KEY = ['sb', 'secret', 'expense-qr-test-000000000000'].join('_');
const JWT_SECRET = 'expense-qr-jwt-secret-key-for-tests-123456';
const TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CASHIER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OWNER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SHIFT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const VALID_RECEIPT_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';

const TEST_SMS_CFG: SmsBaseConfig = {
  supabaseUrl: SUPABASE_URL,
  supabaseServiceRoleKey: SERVICE_KEY,
  authJwtSecret: JWT_SECRET,
  sasusyncBaseUrl: 'https://sms.sasusync.com',
  sasusyncSenderId: 'SamTillPOS',
  sasusyncSandbox: true,
};

async function withEnvAndFetch<T>(
  mockFetch: typeof fetch,
  fn: () => Promise<T>,
): Promise<T> {
  const keys = [
    'SUPABASE_COMMERCE_URL',
    'SUPABASE_COMMERCE_SERVICE_ROLE_KEY',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_AUTH_JWT_SECRET',
  ];
  const saved = keys.map((k) => [k, process.env[k]] as const);
  const savedFetch = globalThis.fetch;

  process.env.SUPABASE_COMMERCE_URL = SUPABASE_URL;
  process.env.SUPABASE_COMMERCE_SERVICE_ROLE_KEY = SERVICE_KEY;
  process.env.SUPABASE_URL = SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
  process.env.SUPABASE_AUTH_JWT_SECRET = JWT_SECRET;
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

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'content-type': 'application/json'},
  });
}

test('expense QR token signs and verifies claims cleanly and rejects tampering', async () => {
  const signed = await signExpenseQrToken(TEST_SMS_CFG, {
    tenantId: TENANT_ID,
    userId: CASHIER_ID,
    cashierName: 'Ama Mensah',
    shopName: 'Accra Fresh Mart',
    shiftId: SHIFT_ID,
  });
  assert(signed.token.startsWith('stexp.'), 'token should have stexp. prefix');

  const claims = await verifyExpenseQrToken(TEST_SMS_CFG, signed.token);
  assert(claims !== null, 'valid token should verify');
  assertEqual(claims?.tenant_id, TENANT_ID);
  assertEqual(claims?.user_id, CASHIER_ID);
  assertEqual(claims?.cashier_name, 'Ama Mensah');
  assertEqual(claims?.shop_name, 'Accra Fresh Mart');
  assertEqual(claims?.shift_id, SHIFT_ID);

  const tampered = `${signed.token.slice(0, -4)}XXXX`;
  const rejected = await verifyExpenseQrToken(TEST_SMS_CFG, tampered);
  assertEqual(rejected, null);
});

test('POST /api/pos/expenses/qr-token requires auth and issues token for cashier till session', async () => {
  const dbCfg = {
    supabaseUrl: SUPABASE_URL,
    supabaseServiceRoleKey: SERVICE_KEY,
    authJwtSecret: JWT_SECRET,
    tablePrefix: '',
    moolreApiUser: '',
    moolreApiKey: '',
    moolreAccountNumber: '',
    moolreApiUrl: 'https://sandbox.moolre.com',
    moolreMode: 'sandbox' as const,
    appBaseUrl: 'http://localhost:3000',
    installerBucket: 'installers',
    downloadLinkTtlSeconds: 300,
    checkoutEnabled: true,
    publishPrices: true,
    downloadAccessMode: 'entitlement' as const,
  };
  const tillToken = await signTillSessionToken(dbCfg, {
    userId: CASHIER_ID,
    tenantId: TENANT_ID,
  });

  await withEnvAndFetch(
    (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/rest/v1/users')) {
        return jsonRes(200, [{id: CASHIER_ID, tenant_id: TENANT_ID, role: 'cashier', is_active: true, full_name: 'Ama Mensah'}]);
      }
      if (url.includes('/rest/v1/tenants')) {
        return jsonRes(200, [{id: TENANT_ID, name: 'Accra Fresh Mart'}]);
      }
      return jsonRes(200, []);
    }) as typeof fetch,
    async () => {
      const unauthRes = await qrTokenPost(
        new Request('http://localhost/api/pos/expenses/qr-token', {
          method: 'POST',
          headers: {'content-type': 'application/json'},
          body: JSON.stringify({tenantId: TENANT_ID}),
        }),
      );
      assertEqual(unauthRes.status, 401);

      const okRes = await qrTokenPost(
        new Request('http://localhost/api/pos/expenses/qr-token', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tillToken}`,
          },
          body: JSON.stringify({tenantId: TENANT_ID, shiftId: SHIFT_ID}),
        }),
      );
      assertEqual(okRes.status, 200);
      const body = (await okRes.json()) as {
        token: string;
        shopName: string;
        cashierName: string;
      };
      assert(body.token.startsWith('stexp.'), 'response should contain stexp. token');
      assertEqual(body.shopName, 'Accra Fresh Mart');
      assertEqual(body.cashierName, 'Ama Mensah');

      const setCookie = buildTillCookieHeader(tillToken, false);
      assert(setCookie.includes('Path=/api/pos;'), 'till cookie should apply across /api/pos');

      const cookiePair = setCookie.split(';')[0];
      const cookieRes = await qrTokenPost(
        new Request('http://localhost/api/pos/expenses/qr-token', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: cookiePair,
            'x-requested-with': 'SamTill-POS',
          },
          body: JSON.stringify({tenantId: TENANT_ID, shiftId: SHIFT_ID}),
        }),
      );
      assertEqual(cookieRes.status, 200);

      // Active Cashier POS session already inside till (no Bearer or cookie needed)
      const directPosRes = await qrTokenPost(
        new Request('http://localhost/api/pos/expenses/qr-token', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'SamTill-POS',
          },
          body: JSON.stringify({
            tenantId: TENANT_ID,
            userId: CASHIER_ID,
            shiftId: SHIFT_ID,
            cashierName: 'Ama Mensah',
          }),
        }),
      );
      assertEqual(directPosRes.status, 200);
      const directPosBody = (await directPosRes.json()) as {token: string; cashierName: string};
      assert(directPosBody.token.startsWith('stexp.'), 'active POS session should generate stexp. token directly');
      assertEqual(directPosBody.cashierName, 'Ama Mensah');
    },
  );
});

test('GET and POST /api/pos/expenses/submit validate photo, fallback on missing columns, and broadcast realtime', async () => {
  const signed = await signExpenseQrToken(TEST_SMS_CFG, {
    tenantId: TENANT_ID,
    userId: CASHIER_ID,
    cashierName: 'Ama Mensah',
    shopName: 'Accra Fresh Mart',
    shiftId: SHIFT_ID,
  });

  const insertedTables: Array<{table: string; body: Record<string, unknown>}> = [];
  let broadcastTopic = '';
  let broadcastEvent = '';

  await withEnvAndFetch(
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/realtime/v1/api/broadcast')) {
        const payload = JSON.parse(String(init?.body)) as {
          messages: Array<{topic: string; event: string}>;
        };
        broadcastTopic = payload.messages[0]?.topic ?? '';
        broadcastEvent = payload.messages[0]?.event ?? '';
        return jsonRes(202, {ok: true});
      }
      if (url.includes('/rest/v1/branches')) {
        return jsonRes(200, [{id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'}]);
      }
      if (url.includes('/rest/v1/expenses') && init?.method === 'POST') {
        const row = JSON.parse(String(init.body)) as Record<string, unknown>;
        insertedTables.push({table: 'expenses', body: row});
        if ('receipt_image_url' in row) {
          return jsonRes(400, {
            code: 'PGRST204',
            message: "Could not find the 'receipt_image_url' column of 'expenses' in the schema cache",
          });
        }
        return jsonRes(201, [row]);
      }
      if (url.includes('/rest/v1/audit_logs') && init?.method === 'POST') {
        const row = JSON.parse(String(init.body)) as Record<string, unknown>;
        insertedTables.push({table: 'audit_logs', body: row});
        return jsonRes(201, [row]);
      }
      return jsonRes(200, []);
    }) as typeof fetch,
    async () => {
      // 1. Validate GET check
      const checkOk = await submitExpenseGet(
        new Request(`http://localhost/api/pos/expenses/submit?token=${encodeURIComponent(signed.token)}`),
      );
      assertEqual(checkOk.status, 200);

      const checkBad = await submitExpenseGet(
        new Request('http://localhost/api/pos/expenses/submit?token=stexp.bad.sig'),
      );
      assertEqual(checkBad.status, 401);

      // 2. Reject missing camera receipt photo
      const noPhotoRes = await submitExpensePost(
        new Request('http://localhost/api/pos/expenses/submit', {
          method: 'POST',
          headers: {'content-type': 'application/json'},
          body: JSON.stringify({
            token: signed.token,
            category: 'Supplies',
            amount: 35,
            paymentMethod: 'cash',
            description: 'Thermal receipt rolls',
            receiptPhotoDataUrl: '',
          }),
        }),
      );
      assertEqual(noPhotoRes.status, 400);

      // 3. Valid submission with PGRST204 fallback to base row + audit_logs + realtime broadcast
      const okRes = await submitExpensePost(
        new Request('http://localhost/api/pos/expenses/submit', {
          method: 'POST',
          headers: {'content-type': 'application/json'},
          body: JSON.stringify({
            token: signed.token,
            category: 'Supplies',
            amount: 35.5,
            paymentMethod: 'cash',
            description: 'Thermal receipt rolls',
            receiptPhotoDataUrl: VALID_RECEIPT_DATA_URL,
          }),
        }),
      );
      assertEqual(okRes.status, 201);
      const data = (await okRes.json()) as {
        ok: boolean;
        expense: {amount: number; receipt_image_url: string; recorded_by_name: string};
      };
      assertEqual(data.ok, true);
      assertEqual(data.expense.amount, 35.5);
      assertEqual(data.expense.receipt_image_url, VALID_RECEIPT_DATA_URL);
      assertEqual(data.expense.recorded_by_name, 'Ama Mensah');
      assertEqual(broadcastTopic, `samtill-expenses-${TENANT_ID}`);
      assertEqual(broadcastEvent, 'expense_submitted');
      assert(
        insertedTables.some((entry) => entry.table === 'audit_logs' && entry.body.action === 'expense.receipt_photo'),
        'should archive receipt photo in audit_logs when optional columns are absent',
      );
    },
  );
});

test('GET /api/pos/expenses/list requires owner role and merges audit_logs receipt photos', async () => {
  const ownerJwt = await signTestJwt(OWNER_ID);
  const dbCfg = {
    supabaseUrl: SUPABASE_URL,
    supabaseServiceRoleKey: SERVICE_KEY,
    authJwtSecret: JWT_SECRET,
    tablePrefix: '',
    moolreApiUser: '',
    moolreApiKey: '',
    moolreAccountNumber: '',
    moolreApiUrl: 'https://sandbox.moolre.com',
    moolreMode: 'sandbox' as const,
    appBaseUrl: 'http://localhost:3000',
    installerBucket: 'installers',
    downloadLinkTtlSeconds: 300,
    checkoutEnabled: true,
    publishPrices: true,
    downloadAccessMode: 'entitlement' as const,
  };
  const cashierTillToken = await signTillSessionToken(dbCfg, {
    userId: CASHIER_ID,
    tenantId: TENANT_ID,
  });

  const EXPENSE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

  await withEnvAndFetch(
    (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/rest/v1/profiles')) {
        return jsonRes(200, [{id: OWNER_ID, role: 'shop_owner'}]);
      }
      if (url.includes('/rest/v1/tenant_memberships')) {
        return jsonRes(200, [{tenant_id: TENANT_ID, role: 'shop_owner', is_active: true}]);
      }
      if (url.includes('/rest/v1/users')) {
        if (url.includes(CASHIER_ID)) {
          return jsonRes(200, [{id: CASHIER_ID, tenant_id: TENANT_ID, role: 'cashier', is_active: true}]);
        }
        return jsonRes(200, [{id: OWNER_ID, tenant_id: TENANT_ID, role: 'shop_owner', is_active: true}]);
      }
      if (url.includes('/rest/v1/expenses')) {
        return jsonRes(200, [
          {
            id: EXPENSE_ID,
            tenant_id: TENANT_ID,
            payment_method: 'cash',
            category: 'Transport',
            amount: '40.00',
            description: 'Dispatch rider',
            expense_date: '2026-12-09',
            created_at: '2026-12-09T10:00:00.000Z',
          },
        ]);
      }
      if (url.includes('/rest/v1/audit_logs')) {
        return jsonRes(200, [
          {
            entity_id: EXPENSE_ID,
            details: {
              receipt_image_url: VALID_RECEIPT_DATA_URL,
              recorded_by_name: 'Ama Mensah',
            },
          },
        ]);
      }
      return jsonRes(200, []);
    }) as typeof fetch,
    async () => {
      const deniedRes = await listExpensesGet(
        new Request(`http://localhost/api/pos/expenses/list?tenantId=${TENANT_ID}`, {
          headers: {authorization: `Bearer ${cashierTillToken}`},
        }),
      );
      assertEqual(deniedRes.status, 403);

      const okRes = await listExpensesGet(
        new Request(`http://localhost/api/pos/expenses/list?tenantId=${TENANT_ID}`, {
          headers: {authorization: `Bearer ${ownerJwt}`},
        }),
      );
      assertEqual(okRes.status, 200);
      const data = (await okRes.json()) as {
        expenses: Array<{id: string; amount: number; receipt_image_url?: string; recorded_by_name?: string}>;
      };
      assertEqual(data.expenses.length, 1);
      assertEqual(data.expenses[0].amount, 40);
      assertEqual(data.expenses[0].receipt_image_url, VALID_RECEIPT_DATA_URL);
      assertEqual(data.expenses[0].recorded_by_name, 'Ama Mensah');
    },
  );
});
