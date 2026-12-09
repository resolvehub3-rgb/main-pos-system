import test from 'node:test';
import assert from 'node:assert';
import { db } from './supabaseClient.ts';

test('register creates new shop owner and dedicated supermarket tenant in database', () => {
  const email = `testowner_${Date.now()}@mart.com`;
  const result = db.register({
    full_name: 'Kojo Antwi',
    email,
    phone: '+233 24 999 1111',
    password: 'securepassword456',
    role: 'shop_owner',
    shop_name: 'Antwi Supermarket Osu',
    shop_address: 'Oxford Street, Osu',
  });

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.user?.role, 'shop_owner');
  assert.strictEqual(result.user?.shop_name, 'Antwi Supermarket Osu');
  assert.ok(result.user?.tenant_id);

  // Check tenant was actually added to tenant database
  const tenants = db.getTenants();
  const createdTenant = tenants.find((t) => t.id === result.user?.tenant_id);
  assert.ok(createdTenant);
  assert.strictEqual(createdTenant?.name, 'Antwi Supermarket Osu');
});

test('login verifies valid registered user credentials and sets current user', async () => {
  const email = `login_test_${Date.now()}@mart.com`;
  db.register({
    full_name: 'Ama Serwaa',
    email,
    phone: '+233 24 333 4444',
    password: 'password789',
    role: 'shop_owner',
    shop_name: 'Ama Mart Spintex',
  });

  const result = await db.login(email, 'password789');
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.user?.email, email);
  assert.strictEqual(db.getCurrentUser()?.email, email);
});

test('login rejects unknown emails', async () => {
  const result = await db.login('nonexistent@user.com', 'password123');
  assert.strictEqual(result.success, false);
  assert.ok(result.message);
});

test('logout clears the active user session', () => {
  const email = `logout_test_${Date.now()}@mart.com`;
  db.register({
    full_name: 'Test Logout User',
    email,
    phone: '+233 20 111 2222',
    password: 'password123',
    role: 'shop_owner',
    shop_name: 'Logout Test Shop',
  });

  assert.ok(db.getCurrentUser());
  db.logout();
  assert.strictEqual(db.getCurrentUser(), null);
});

test('login hydrates runtime Supabase config from /api/public-config and signs in super_admin', async () => {
  const g = globalThis as unknown as {
    window?: unknown;
    fetch?: typeof fetch;
    localStorage?: Storage;
  };
  const prevWindow = g.window;
  const prevFetch = g.fetch;
  const prevStorage = g.localStorage;
  const storageMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, String(v));
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
    clear: () => storageMap.clear(),
    key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
    get length() {
      return storageMap.size;
    },
  } as Storage;

  const calls: string[] = [];
  g.localStorage = mockStorage;
  g.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    localStorage: mockStorage,
  };
  g.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    if (url.endsWith('/api/public-config')) {
      return new Response(
        JSON.stringify({
          configured: true,
          supabaseUrl: 'https://commerce-only.supabase.co',
          supabaseAnonKey: 'sb_publishable_commerce_test_key',
          posConfigured: true,
          posSupabaseUrl: 'https://pos-runtime.supabase.co',
          posSupabaseAnonKey: 'sb_publishable_pos_test_key',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('/auth/v1/token')) {
      return new Response(
        JSON.stringify({
          access_token: 'mock.access.token',
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'mock-refresh-token',
          user: {
            id: '00000000-0000-4000-8000-000000000099',
            email: 'admin-runtime-test@example.com',
            aud: 'authenticated',
            role: 'authenticated',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('/rest/v1/profiles')) {
      return new Response(
        JSON.stringify([
          {
            id: '00000000-0000-4000-8000-000000000099',
            role: 'super_admin',
            full_name: 'SamTill Super Admin',
            email: 'admin-runtime-test@example.com',
            phone: '+233200000000',
            created_at: '2026-01-01T00:00:00.000Z',
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    await db.updateSupabaseConfig('', '');
    const result = await db.login('admin-runtime-test@example.com', 'test-password-123');
    assert.strictEqual(result.success, true, result.message);
    assert.strictEqual(result.user?.role, 'super_admin');
    assert.strictEqual(result.user?.email, 'admin-runtime-test@example.com');
    assert.strictEqual(db.getConfig().url, 'https://pos-runtime.supabase.co');
    assert.ok(calls.some((u) => u.endsWith('/api/public-config')));
  } finally {
    db.setCurrentUser(null);
    await db.updateSupabaseConfig('', '');
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevFetch === undefined) delete g.fetch;
    else g.fetch = prevFetch;
    if (prevStorage === undefined) delete g.localStorage;
    else g.localStorage = prevStorage;
  }
});

test('login retries runtime Supabase config after transient 503 and surfaces connection error in browser when unreachable', async () => {
  const g = globalThis as unknown as {
    window?: unknown;
    document?: unknown;
    fetch?: typeof fetch;
    localStorage?: Storage;
  };
  const prevWindow = g.window;
  const prevDocument = g.document;
  const prevFetch = g.fetch;
  const prevStorage = g.localStorage;
  const storageMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => storageMap.set(k, String(v)),
    removeItem: (k: string) => storageMap.delete(k),
    clear: () => storageMap.clear(),
    key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
    get length() {
      return storageMap.size;
    },
  } as Storage;

  let configAttempts = 0;
  g.localStorage = mockStorage;
  g.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    localStorage: mockStorage,
    location: { origin: 'https://pos.example.com', protocol: 'https:' },
  };
  g.document = {};
  g.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/api/public-config')) {
      configAttempts += 1;
      return new Response(JSON.stringify({ error: 'temporary' }), { status: 503 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch;

  try {
    await db.updateSupabaseConfig('', '');
    const firstTry = await db.ensureRuntimeConfig(2000, false);
    assert.strictEqual(firstTry, false);
    assert.strictEqual(configAttempts, 1);

    const loginFail = await db.login('samtillpos@gmail.com', 'GoodGod1$');
    assert.strictEqual(loginFail.success, false);
    assert.strictEqual(configAttempts, 2);
    assert.ok(
      loginFail.message?.includes('Could not reach the online authentication service'),
      `Unexpected message: ${loginFail.message}`
    );
  } finally {
    db.setCurrentUser(null);
    await db.updateSupabaseConfig('', '');
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevDocument === undefined) delete g.document;
    else g.document = prevDocument;
    if (prevFetch === undefined) delete g.fetch;
    else g.fetch = prevFetch;
    if (prevStorage === undefined) delete g.localStorage;
    else g.localStorage = prevStorage;
  }
});

test('login self-heals stale Supabase URL via /api/public-config on network failure and reports host if still unreachable', async () => {
  const g = globalThis as unknown as {
    window?: unknown;
    document?: unknown;
    fetch?: typeof fetch;
    localStorage?: Storage;
  };
  const prevWindow = g.window;
  const prevDocument = g.document;
  const prevFetch = g.fetch;
  const prevStorage = g.localStorage;
  const storageMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => storageMap.set(k, String(v)),
    removeItem: (k: string) => storageMap.delete(k),
    clear: () => storageMap.clear(),
    key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
    get length() {
      return storageMap.size;
    },
  } as Storage;

  let runtimeUrl = 'https://recovered-pos.supabase.co';
  g.localStorage = mockStorage;
  g.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    localStorage: mockStorage,
    location: { origin: 'http://localhost:3000', protocol: 'http:' },
  };
  g.document = {};
  g.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/api/public-config')) {
      return new Response(
        JSON.stringify({
          configured: true,
          supabaseUrl: runtimeUrl,
          supabaseAnonKey: 'sb_publishable_recovered_key',
          posConfigured: true,
          posSupabaseUrl: runtimeUrl,
          posSupabaseAnonKey: 'sb_publishable_recovered_key',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('stale-dead-project.supabase.co')) {
      throw new TypeError('Failed to fetch');
    }
    if (url.includes('unreachable-always.supabase.co')) {
      throw new TypeError('Failed to fetch');
    }
    if (url.includes('recovered-pos.supabase.co/auth/v1/token')) {
      return new Response(
        JSON.stringify({
          access_token: 'mock.access.token',
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'mock-refresh-token',
          user: {
            id: '00000000-0000-4000-8000-000000000101',
            email: 'admin-recovered@example.com',
            aud: 'authenticated',
            role: 'authenticated',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('recovered-pos.supabase.co/rest/v1/profiles')) {
      return new Response(
        JSON.stringify([
          {
            id: '00000000-0000-4000-8000-000000000101',
            role: 'super_admin',
            full_name: 'SamTill Super Admin',
            email: 'admin-recovered@example.com',
            phone: '+233200000000',
            created_at: '2026-01-01T00:00:00.000Z',
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    // 1. Stale config points to dead project -> recovers to /api/public-config URL and succeeds
    await db.updateSupabaseConfig('https://stale-dead-project.supabase.co', 'sb_publishable_stale_key');
    const recovered = await db.login('admin-recovered@example.com', 'GoodGod1$');
    assert.strictEqual(recovered.success, true, recovered.message);
    assert.strictEqual(db.getConfig().url, 'https://recovered-pos.supabase.co');

    // 2. When the server's Supabase host itself is unreachable -> surfaces hostname hint
    db.setCurrentUser(null);
    runtimeUrl = 'https://unreachable-always.supabase.co';
    await db.updateSupabaseConfig('https://unreachable-always.supabase.co', 'sb_publishable_unreachable_key');
    const unreachable = await db.login('admin-recovered@example.com', 'GoodGod1$');
    assert.strictEqual(unreachable.success, false);
    assert.ok(
      unreachable.message?.includes('unreachable-always.supabase.co'),
      `Expected unreachable host in message, got: ${unreachable.message}`
    );
  } finally {
    db.setCurrentUser(null);
    await db.updateSupabaseConfig('', '');
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevDocument === undefined) delete g.document;
    else g.document = prevDocument;
    if (prevFetch === undefined) delete g.fetch;
    else g.fetch = prevFetch;
    if (prevStorage === undefined) delete g.localStorage;
    else g.localStorage = prevStorage;
  }
});


