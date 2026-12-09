/**
 * GET /api/status tests — checks unified & standalone env config, default
 * enabled flags for checkout/pricing, and explicit disable flags.
 */

import {assert, assertEqual, test} from './harness.ts';
import {GET as statusGet} from '../api/status.ts';
import {GET as publicConfigGet} from '../api/public-config.ts';

const SUPABASE_URL = 'http://127.0.0.1:1';
const HTTPS_SUPABASE_URL = 'https://example-project.supabase.co';
const FAKE_SERVICE_ROLE_KEY = ['sb', 'secret', 'local-test-key-0000000000000000'].join('_');
const FAKE_ANON_KEY = ['sb', 'publishable', 'local-test-key-00000000'].join('_');

function makeUnsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({alg: 'HS256', typ: 'JWT'})).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

async function withCustomEnv<T>(envPatch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const keys = Array.from(
    new Set([
      ...Object.keys(envPatch),
      'SUPABASE_COMMERCE_URL',
      'SUPABASE_COMMERCE_ANON_KEY',
      'SUPABASE_COMMERCE_SERVICE_ROLE_KEY',
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'VITE_SUPABASE_URL',
      'VITE_SUPABASE_ANON_KEY',
      'VITE_COMMERCE_SUPABASE_URL',
      'VITE_COMMERCE_SUPABASE_ANON_KEY',
      'MOOLRE_API_USER',
      'MOOLRE_API_KEY',
      'MOOLRE_API_PUBKEY',
      'MOOLRE_PUBLIC_KEY',
      'MOOLRE_ACCOUNT_NUMBER',
      'MOOLRE_WEBHOOK_SECRET',
      'MOOLRE_API_URL',
      'APP_BASE_URL',
      'CHECKOUT_ENABLED',
      'PUBLISH_PRICES',
      'ALLOW_LIVE_PAYMENTS',
    ]),
  );
  const saved = keys.map((name) => [name, process.env[name]] as const);
  for (const key of keys) {
    if (key in envPatch) {
      const value = envPatch[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    } else {
      delete process.env[key];
    }
  }
  try {
    return await fn();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('status: unified Supabase env + Moolre config configures backend with active defaults', async () => {
  await withCustomEnv(
    {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_ROLE_KEY,
      MOOLRE_API_USER: 'samtill_merchant',
      MOOLRE_API_KEY: 'moolre_pubkey_local_test',
      MOOLRE_ACCOUNT_NUMBER: '1000000000001',
    },
    async () => {
      const response = statusGet(new Request('http://localhost:3000/api/status', {method: 'GET'}));
      assertEqual(response.status, 200);
      const body = (await response.json()) as {
        flags: {checkoutEnabled: boolean; publishPrices: boolean; allowLivePayments: boolean};
        backendConfigured: boolean;
        databaseConfigured: boolean;
        endpoints: Array<{method: string; path: string}>;
      };
      assertEqual(body.flags.checkoutEnabled, true, 'CHECKOUT_ENABLED defaults true');
      assertEqual(body.flags.publishPrices, true, 'PUBLISH_PRICES defaults true');
      assertEqual(body.flags.allowLivePayments, false, 'ALLOW_LIVE_PAYMENTS defaults false');
      assertEqual(body.backendConfigured, true);
      assertEqual(body.databaseConfigured, true);
      assert(body.endpoints.some((endpoint) => endpoint.path === '/api/webhooks/moolre'), 'Moolre webhook advertised');
      assert(body.endpoints.some((endpoint) => endpoint.path === '/api/contact'), 'contact endpoint advertised');
    },
  );
});

test('status: database can be configured without Moolre credentials and refuses live URL in sandbox mode', async () => {
  await withCustomEnv(
    {
      SUPABASE_COMMERCE_URL: SUPABASE_URL,
      SUPABASE_COMMERCE_SERVICE_ROLE_KEY: FAKE_SERVICE_ROLE_KEY,
      CHECKOUT_ENABLED: 'false',
      PUBLISH_PRICES: 'false',
    },
    async () => {
      const response = statusGet(new Request('http://localhost:3000/api/status', {method: 'GET'}));
      const body = (await response.json()) as {
        flags: {checkoutEnabled: boolean; publishPrices: boolean};
        backendConfigured: boolean;
        databaseConfigured: boolean;
        missing: string[];
      };
      assertEqual(body.databaseConfigured, true);
      assertEqual(body.backendConfigured, false);
      assert(body.missing.includes('MOOLRE_API_USER'), 'missing MOOLRE_API_USER reported');
      assert(body.missing.includes('MOOLRE_API_KEY'), 'missing MOOLRE_API_KEY reported');
      assert(body.missing.includes('MOOLRE_ACCOUNT_NUMBER'), 'missing MOOLRE_ACCOUNT_NUMBER reported');
      assertEqual(body.flags.checkoutEnabled, false);
      assertEqual(body.flags.publishPrices, false);
      assert(!('downloadAccessMode' in body), 'downloadAccessMode field removed');
    },
  );

  await withCustomEnv(
    {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_ROLE_KEY,
      MOOLRE_API_USER: 'samtill_merchant',
      MOOLRE_API_KEY: 'moolre_pubkey_local_test',
      MOOLRE_ACCOUNT_NUMBER: '1000000000001',
      MOOLRE_API_URL: 'https://api.moolre.com',
    },
    async () => {
      const response = statusGet(new Request('http://localhost:3000/api/status', {method: 'GET'}));
      const body = (await response.json()) as {backendConfigured: boolean; invalid: string[]};
      assertEqual(body.backendConfigured, false);
      assert(body.invalid.includes('MOOLRE_API_URL(not_sandbox_mode)'), 'live URL blocked without ALLOW_LIVE_PAYMENTS');
    },
  );
});

test('public-config: resolves runtime Supabase URL and anon key when VITE_ or non-VITE_ env vars are set', async () => {
  await withCustomEnv(
    {
      SUPABASE_URL: HTTPS_SUPABASE_URL,
      SUPABASE_ANON_KEY: FAKE_ANON_KEY,
    },
    async () => {
      const response = publicConfigGet(
        new Request('http://localhost:3000/api/public-config', {method: 'GET'}),
      );
      assertEqual(response.status, 200);
      const body = (await response.json()) as {
        configured: boolean;
        supabaseUrl: string;
        supabaseAnonKey: string;
        posConfigured: boolean;
        posSupabaseUrl: string;
        posSupabaseAnonKey: string;
      };
      assertEqual(body.configured, true);
      assertEqual(body.supabaseUrl, HTTPS_SUPABASE_URL);
      assertEqual(body.supabaseAnonKey, FAKE_ANON_KEY);
      assertEqual(body.posConfigured, true);
      assertEqual(body.posSupabaseUrl, HTTPS_SUPABASE_URL);
      assertEqual(body.posSupabaseAnonKey, FAKE_ANON_KEY);
    },
  );
});

test('public-config: separates split commerce and POS Supabase configs cleanly', async () => {
  const commerceUrl = 'https://commerce-project.supabase.co';
  const commerceKey = ['sb', 'publishable', 'commerce-key-00000000'].join('_');
  await withCustomEnv(
    {
      SUPABASE_COMMERCE_URL: commerceUrl,
      SUPABASE_COMMERCE_ANON_KEY: commerceKey,
      SUPABASE_URL: HTTPS_SUPABASE_URL,
      SUPABASE_ANON_KEY: FAKE_ANON_KEY,
    },
    async () => {
      const response = publicConfigGet(
        new Request('http://localhost:3000/api/public-config', {method: 'GET'}),
      );
      assertEqual(response.status, 200);
      const body = (await response.json()) as {
        configured: boolean;
        supabaseUrl: string;
        supabaseAnonKey: string;
        posConfigured: boolean;
        posSupabaseUrl: string;
        posSupabaseAnonKey: string;
      };
      assertEqual(body.configured, true);
      assertEqual(body.supabaseUrl, commerceUrl);
      assertEqual(body.supabaseAnonKey, commerceKey);
      assertEqual(body.posConfigured, true);
      assertEqual(body.posSupabaseUrl, HTTPS_SUPABASE_URL);
      assertEqual(body.posSupabaseAnonKey, FAKE_ANON_KEY);
    },
  );
});

test('public-config: refuses sb_secret_ keys, service_role JWTs, and placeholder URLs', async () => {
  const serviceJwt = makeUnsignedJwt({role: 'service_role', iss: 'supabase'});
  await withCustomEnv(
    {
      SUPABASE_URL: HTTPS_SUPABASE_URL,
      SUPABASE_ANON_KEY: serviceJwt,
    },
    async () => {
      const response = publicConfigGet(
        new Request('http://localhost:3000/api/public-config', {method: 'GET'}),
      );
      const body = (await response.json()) as {
        configured: boolean;
        supabaseUrl: string;
        supabaseAnonKey: string;
        posConfigured: boolean;
        posSupabaseAnonKey: string;
      };
      assertEqual(body.configured, false);
      assertEqual(body.supabaseAnonKey, '');
      assertEqual(body.posConfigured, false);
      assertEqual(body.posSupabaseAnonKey, '');
    },
  );

  await withCustomEnv(
    {
      VITE_SUPABASE_URL: 'https://your-project.supabase.co',
      VITE_SUPABASE_ANON_KEY: FAKE_SERVICE_ROLE_KEY,
    },
    async () => {
      const response = publicConfigGet(
        new Request('http://localhost:3000/api/public-config', {method: 'GET'}),
      );
      const body = (await response.json()) as {
        configured: boolean;
        supabaseUrl: string;
        supabaseAnonKey: string;
        posConfigured: boolean;
      };
      assertEqual(body.configured, false);
      assertEqual(body.supabaseUrl, '');
      assertEqual(body.supabaseAnonKey, '');
      assertEqual(body.posConfigured, false);
    },
  );
});
