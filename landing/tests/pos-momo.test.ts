/**
 * Server-side POS Mobile Money STK Push, Till Session, and Webhook unit tests.
 * Uses stubbed `fetch` (no live Supabase or Moolre network calls).
 */

import {assert, assertEqual, test} from './harness.ts';
import type {CommerceConfig} from '../api/_lib/env.ts';
import {initiateMomoPayment} from '../api/_lib/moolre-client.ts';
import {computeMoolreSignature} from '../api/_lib/moolre-signature.ts';
import {
  authorizePosMomoAccess,
  signTillSessionToken,
  verifyTillSessionToken,
} from '../api/_lib/pos-momo-auth.ts';
import {
  getPosMomoSettingsSafe,
  tryHandlePosMomoWebhook,
} from '../api/_lib/pos-momo-service.ts';

const TEST_CFG: CommerceConfig = {
  supabaseUrl: 'https://supabase.example.co',
  supabaseServiceRoleKey: 'service-role-secret-key-for-tests-only',
  authJwtSecret: 'jwt-secret-key-for-tests-only-1234567890',
  tablePrefix: '',
  moolreApiUser: 'plat-user',
  moolreApiKey: 'plat-secret-api-key',
  moolreAccountNumber: '1002003004',
  moolreWebhookSecret: 'whsec_test_platform_secret',
  moolreApiUrl: 'https://sandbox.moolre.com',
  moolreMode: 'sandbox',
  appBaseUrl: 'https://samtill.example.com',
  installerBucket: 'installers',
  downloadLinkTtlSeconds: 300,
  checkoutEnabled: true,
  publishPrices: true,
  downloadAccessMode: 'entitlement',
};

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'content-type': 'application/json'},
  });
}

async function withStubbedFetch(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<void>,
): Promise<void> {
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    return handler(String(input), init);
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = prev;
  }
}

test('moolre initiateMomoPayment handles TR099 STK prompt dispatch', async () => {
  let capturedBody: Record<string, unknown> | null = null;
  let capturedHeaders: Record<string, string> | null = null;

  await withStubbedFetch(
    async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return jsonRes(200, {
        status: 1,
        code: 'TR099',
        message: 'Payment request sent to customer phone.',
        data: {reference: 'MLR-999', sessionid: 'sess-1'},
      });
    },
    async () => {
      const res = await initiateMomoPayment(
        {
          moolreApiUrl: TEST_CFG.moolreApiUrl,
          moolreApiUser: TEST_CFG.moolreApiUser,
          moolreApiKey: TEST_CFG.moolreApiKey,
          moolreAccountNumber: TEST_CFG.moolreAccountNumber,
        },
        {
          channel: 'MTN',
          payerLocal10: '0241234567',
          amountMinor: 12550,
          currency: 'GHS',
          externalref: 'SM-TEST-001',
          description: 'Accra Mart POS',
        },
      );
      assertEqual(res.outcome, 'prompt_sent');
      assertEqual(res.code, 'TR099');
      assertEqual(res.providerReference, 'MLR-999');
      assertEqual(capturedBody?.channel, 'MTN');
      assertEqual(capturedBody?.payer, '0241234567');
      assertEqual(capturedBody?.amount, '125.50');
      assertEqual(capturedBody?.externalref, 'SM-TEST-001');
      assertEqual(capturedHeaders?.['Idempotency-Key'], 'SM-TEST-001');
    },
  );
});

test('moolre initiateMomoPayment returns otp_required on TP14', async () => {
  await withStubbedFetch(
    async () =>
      jsonRes(200, {
        status: 1,
        code: 'TP14',
        message: 'Enter OTP sent to customer phone.',
        data: {sessionid: 'otp-sess-42'},
      }),
    async () => {
      const res = await initiateMomoPayment(
        {
          moolreApiUrl: TEST_CFG.moolreApiUrl,
          moolreApiUser: TEST_CFG.moolreApiUser,
          moolreApiKey: TEST_CFG.moolreApiKey,
          moolreAccountNumber: TEST_CFG.moolreAccountNumber,
        },
        {
          channel: 'TELECEL',
          payerLocal10: '0205551234',
          amountMinor: 5000,
          externalref: 'SM-TEST-002',
        },
      );
      assertEqual(res.outcome, 'otp_required');
      assertEqual(res.code, 'TP14');
      assertEqual(res.sessionId, 'otp-sess-42');
    },
  );
});

test('till session token signs, verifies, rejects tampering, and blocks owner-only routes', async () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const cashierId = '22222222-2222-4222-8222-222222222222';
  const token = await signTillSessionToken(TEST_CFG, {userId: cashierId, tenantId});

  const claims = await verifyTillSessionToken(TEST_CFG, token);
  assert(claims !== null, 'valid till token verifies');
  assertEqual(claims?.sub, cashierId);
  assertEqual(claims?.tenant_id, tenantId);
  assertEqual(claims?.role, 'cashier');

  const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
  assertEqual(await verifyTillSessionToken(TEST_CFG, tampered), null, 'tampered token rejected');

  // Cashiers cannot call owner-only endpoints with a till token
  const req = new Request('https://samtill.example.com/api/pos/momo/settings', {
    headers: {authorization: `Bearer ${token}`},
  });
  const ownerGuard = await authorizePosMomoAccess(req, TEST_CFG, {
    requestedTenantId: tenantId,
    allowedRoles: ['shop_owner', 'super_admin'],
  });
  assertEqual(ownerGuard.ok, false);
  if (!ownerGuard.ok) {
    assertEqual(ownerGuard.response.status, 403);
  }
});

test('getPosMomoSettingsSafe masks account number and never leaks raw secrets', async () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  await withStubbedFetch(
    async () =>
      jsonRes(200, [
        {
          id: 'row-1',
          tenant_id: tenantId,
          enabled: true,
          use_platform_fallback: true,
          moolre_api_user: 'shop_user',
          moolre_api_key: 'super_secret_key_should_not_leak',
          moolre_account_number: '10987654321',
          moolre_webhook_secret: 'whsec_shop_secret_should_not_leak',
        },
      ]),
    async () => {
      const safe = await getPosMomoSettingsSafe(TEST_CFG, tenantId);
      assertEqual(safe.hasCustomCredentials, true);
      assertEqual(safe.hasApiKey, true);
      assertEqual(safe.hasWebhookSecret, true);
      assertEqual(safe.moolreAccountNumberMasked, '*******4321');
      const serialized = JSON.stringify(safe);
      assert(!serialized.includes('super_secret_key_should_not_leak'), 'API key never serialized');
      assert(!serialized.includes('whsec_shop_secret_should_not_leak'), 'webhook secret never serialized');
    },
  );
});

test('tryHandlePosMomoWebhook rejects bad signatures, flags amount mismatch, and settles paid tx', async () => {
  const txRow = {
    id: 'tx-1',
    tenant_id: '11111111-1111-4111-8111-111111111111',
    cashier_id: '22222222-2222-4222-8222-222222222222',
    shift_id: null,
    reference: 'SM-TEST-WH1',
    amount_minor: 5000,
    currency: 'GHS',
    customer_phone: '0241234567',
    network_channel: 'MTN',
    network_label: 'MTN Mobile Money',
    status: 'pending',
    provider: 'moolre',
    provider_transaction_id: null,
    provider_code: 'TR099',
    provider_message: null,
    paid_at: null,
    created_at: '2026-12-08T00:00:00.000Z',
    updated_at: '2026-12-08T00:00:00.000Z',
  };

  // 1. Invalid signature -> 401
  await withStubbedFetch(
    async (url) => {
      if (url.includes('/pos_momo_transactions')) return jsonRes(200, [txRow]);
      if (url.includes('/pos_momo_settings')) return jsonRes(200, []);
      return jsonRes(200, []);
    },
    async () => {
      const rawStr = JSON.stringify({
        event: 'payment.succeeded',
        data: {externalref: 'SM-TEST-WH1', txstatus: 1, amount: '50.00', currency: 'GHS'},
      });
      const res = await tryHandlePosMomoWebhook(TEST_CFG, {
        rawBytes: new TextEncoder().encode(rawStr),
        signatureHeader: 't=1700000000,v1=0000000000000000000000000000000000000000000000000000000000000000',
        parsed: JSON.parse(rawStr),
      });
      assertEqual(res.matchedPosTx, true);
      assertEqual(res.status, 401);
    },
  );

  // 2. Underpaid amount -> needs_attention (marks failed)
  let updatedPatch: Record<string, unknown> | null = null;
  await withStubbedFetch(
    async (url, init) => {
      if (url.includes('/pos_momo_transactions') && init?.method === 'PATCH') {
        updatedPatch = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonRes(200, [{...txRow, ...updatedPatch}]);
      }
      if (url.includes('/pos_momo_transactions')) return jsonRes(200, [txRow]);
      if (url.includes('/pos_momo_settings')) return jsonRes(200, []);
      return jsonRes(200, []);
    },
    async () => {
      const parsed = {
        event: 'payment.succeeded',
        data: {externalref: 'SM-TEST-WH1', txstatus: 1, amount: '20.00', currency: 'GHS'},
      };
      const rawBytes = new TextEncoder().encode(JSON.stringify(parsed));
      const ts = Math.floor(Date.now() / 1000);
      const sig = await computeMoolreSignature(rawBytes, ts, TEST_CFG.moolreWebhookSecret!);
      const res = await tryHandlePosMomoWebhook(TEST_CFG, {
        rawBytes,
        signatureHeader: `t=${ts},v1=${sig}`,
        parsed,
      });
      assertEqual(res.matchedPosTx, true);
      assertEqual(res.status, 200);
      assertEqual(res.body.outcome, 'needs_attention');
      assertEqual(updatedPatch?.status, 'failed');
    },
  );

  // 3. Valid paid webhook -> applied + saves provider_transaction_id
  let paidPatch: Record<string, unknown> | null = null;
  await withStubbedFetch(
    async (url, init) => {
      if (url.includes('/pos_momo_transactions') && init?.method === 'PATCH') {
        paidPatch = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonRes(200, [{...txRow, ...paidPatch}]);
      }
      if (url.includes('/pos_momo_transactions')) return jsonRes(200, [txRow]);
      if (url.includes('/pos_momo_settings')) return jsonRes(200, []);
      return jsonRes(200, []);
    },
    async () => {
      const parsed = {
        event: 'payment.succeeded',
        data: {
          externalref: 'SM-TEST-WH1',
          txstatus: 1,
          amount: '50.00',
          currency: 'GHS',
          transactionid: 'MTN-987654321',
        },
      };
      const rawBytes = new TextEncoder().encode(JSON.stringify(parsed));
      const ts = Math.floor(Date.now() / 1000);
      const sig = await computeMoolreSignature(rawBytes, ts, TEST_CFG.moolreWebhookSecret!);
      const res = await tryHandlePosMomoWebhook(TEST_CFG, {
        rawBytes,
        signatureHeader: `t=${ts},v1=${sig}`,
        parsed,
      });
      assertEqual(res.matchedPosTx, true);
      assertEqual(res.status, 200);
      assertEqual(res.body.outcome, 'applied');
      assertEqual(paidPatch?.status, 'paid');
      assertEqual(paidPatch?.provider_transaction_id, 'MTN-987654321');
    },
  );
});
