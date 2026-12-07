/**
 * Windows (.exe) installer download endpoint & client tests.
 */

import {POST as downloadPost, evaluateProfileApproval} from '../api/download.ts';
import {getDatabaseConfig} from '../api/_lib/env.ts';
import {classifyDownloadResponse, requestInstallerDownload} from '../src/lib/checkoutClient.ts';
import {assert, assertEqual, test} from './harness.ts';

const SUPABASE_URL = 'https://example-project.supabase.co';
const FAKE_SERVICE_ROLE_KEY = ['sb', 'secret', 'local-test-key-0000000000000000'].join('_');

async function withEnv(
  patch: Record<string, string | undefined>,
  fn: () => Promise<void> | void,
): Promise<void> {
  const keys = Array.from(
    new Set([
      ...Object.keys(patch),
      'SUPABASE_COMMERCE_URL',
      'SUPABASE_COMMERCE_SERVICE_ROLE_KEY',
      'SUPABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      'VITE_SUPABASE_URL',
      'INSTALLER_BUCKET',
      'INSTALLER_OBJECT_PATH',
      'INSTALLER_DOWNLOAD_URL',
      'DOWNLOAD_ACCESS_MODE',
    ]),
  );
  const saved = keys.map((k) => [k, process.env[k]] as const);
  for (const k of keys) {
    if (k in patch) {
      const val = patch[k];
      if (val === undefined) delete process.env[k];
      else process.env[k] = val;
    } else {
      delete process.env[k];
    }
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('download: POST /api/download rejects non-POST methods with 405', async () => {
  const res = await downloadPost(new Request('http://localhost:3000/api/download', {method: 'GET'}));
  assertEqual(res.status, 405);
  const body = (await res.json()) as {error: string};
  assertEqual(body.error, 'method_not_allowed');
});

test('download: POST /api/download fails closed with 503 when database config is missing', async () => {
  await withEnv({}, async () => {
    const res = await downloadPost(new Request('http://localhost:3000/api/download', {method: 'POST'}));
    assertEqual(res.status, 503);
    const body = (await res.json()) as {error: string};
    assertEqual(body.error, 'commerce_not_configured');
  });
});

test('download: POST /api/download requires Authorization Bearer token', async () => {
  await withEnv(
    {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_ROLE_KEY,
    },
    async () => {
      const res = await downloadPost(new Request('http://localhost:3000/api/download', {method: 'POST'}));
      assertEqual(res.status, 401);
      const body = (await res.json()) as {error: string};
      assertEqual(body.error, 'authentication_required');
    },
  );
});

test('download: env rejects unsafe INSTALLER_OBJECT_PATH traversal and non-HTTPS URLs', async () => {
  await withEnv(
    {
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SERVICE_ROLE_KEY,
      INSTALLER_OBJECT_PATH: '../secrets.txt',
      INSTALLER_DOWNLOAD_URL: 'http://downloads.example.com/SamTill.exe',
    },
    () => {
      const result = getDatabaseConfig();
      assertEqual(result.ok, false);
      if (!result.ok) {
        assert(result.invalid.includes('INSTALLER_OBJECT_PATH'), 'rejects path traversal');
        assert(result.invalid.includes('INSTALLER_DOWNLOAD_URL'), 'rejects plain http remote URL');
      }
    },
  );
});

test('download: evaluateProfileApproval strictly requires approved status', () => {
  assertEqual(evaluateProfileApproval('approved').allowed, true);
  assertEqual(evaluateProfileApproval('pending').allowed, false);
  assertEqual(evaluateProfileApproval('pending').code, 'account_pending_approval');
  assertEqual(evaluateProfileApproval('rejected').allowed, false);
  assertEqual(evaluateProfileApproval('rejected').code, 'account_rejected');
  assertEqual(evaluateProfileApproval(null).allowed, false);
  assertEqual(evaluateProfileApproval('APPROVED').allowed, false);
});

test('download client: classifyDownloadResponse maps 200, 401, 403, 429, 503 honestly', () => {
  const ok = classifyDownloadResponse(200, {
    ok: true,
    downloadUrl: 'https://example.supabase.co/storage/v1/object/sign/installers/windows/SamTill-POS-Setup.exe?token=abc',
    fileName: 'SamTill-POS-Setup.exe',
    version: '1.2.0',
    expiresInSeconds: 300,
    source: 'signed_storage',
  });
  assertEqual(ok.ok, true);
  if (ok.ok) {
    assertEqual(ok.fileName, 'SamTill-POS-Setup.exe');
    assertEqual(ok.version, '1.2.0');
    assertEqual(ok.expiresInSeconds, 300);
  }

  const missingUrl = classifyDownloadResponse(200, {ok: true, fileName: 'SamTill-POS-Setup.exe'});
  assertEqual(missingUrl.ok, false);
  if (!missingUrl.ok) assertEqual(missingUrl.kind, 'invalid_response');

  const unverified = classifyDownloadResponse(403, {error: 'email_unverified', message: 'Confirm email'});
  assertEqual(unverified.ok, false);
  if (!unverified.ok) assertEqual(unverified.kind, 'email_unverified');

  const pending = classifyDownloadResponse(403, {error: 'account_pending_approval'});
  assertEqual(pending.ok, false);
  if (!pending.ok) assertEqual(pending.kind, 'account_pending_approval');

  const notUploaded = classifyDownloadResponse(503, {error: 'installer_not_uploaded'});
  assertEqual(notUploaded.ok, false);
  if (!notUploaded.ok) assertEqual(notUploaded.kind, 'installer_not_uploaded');

  const limited = classifyDownloadResponse(429, {error: 'rate_limited'}, 45);
  assertEqual(limited.ok, false);
  if (!limited.ok) {
    assertEqual(limited.kind, 'rate_limited');
    assertEqual(limited.retryAfterSeconds, 45);
  }
});

test('download client: requestInstallerDownload handles network failures gracefully', async () => {
  const result = await requestInstallerDownload({
    apiBase: 'https://example.test',
    accessToken: 'tok_test',
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  assertEqual(result.ok, false);
  if (!result.ok) {
    assertEqual(result.kind, 'network');
    assertEqual(result.retryable, true);
  }
});
