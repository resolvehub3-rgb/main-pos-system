/**
 * Moolre webhook signature verification tests.
 *
 * Tests `X-Moolre-Signature: t=<unix_seconds>,v1=<64-char-hex>` computed via
 * HMAC-SHA256 over `<t>.<rawBody>`, plus RFC 4231 §4.3 HMAC-SHA-256 vector
 * verification, timestamp replay window enforcement, and malformed headers.
 */

import {
  computeMoolreSignature,
  parseMoolreSignatureHeader,
  verifyMoolreSignature,
} from '../api/_lib/moolre-signature.ts';
import {bytesToHex, utf8ToBytes} from '../api/_lib/codec.ts';
import {assert, assertEqual, test} from './harness.ts';

const RFC4231_TC2_KEY = 'Jefe';
const RFC4231_TC2_DATA = 'what do ya want for nothing?';
const RFC4231_TC2_HMAC_SHA256 =
  '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843';

const TEST_SECRET = 'moolre_wallet_secret_local_test_000000';
const NOW_SEC = 1_760_000_000;
const NOW_MS = NOW_SEC * 1000;
const BODY = JSON.stringify({
  status: 1,
  code: 'P01',
  event_id: 'evt_0123456789abcdef',
  event: 'payment.succeeded',
  data: {
    txstatus: 1,
    transactionid: '10000001',
    externalref: 'st_abc123def456',
    amount: '500.00',
    currency: 'GHS',
  },
});

async function rawHmacSha256(data: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    utf8ToBytes(secret),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  );
  const digest = await crypto.subtle.sign('HMAC', key, utf8ToBytes(data));
  return bytesToHex(new Uint8Array(digest));
}

function makeHeader(timestamp: number, v1: string): string {
  return `t=${timestamp},v1=${v1}`;
}

test('HMAC-SHA-256 matches the RFC 4231 §4.3 test vector', async () => {
  const digest = await rawHmacSha256(RFC4231_TC2_DATA, RFC4231_TC2_KEY);
  assertEqual(digest, RFC4231_TC2_HMAC_SHA256, 'RFC 4231 §4.3 SHA-256 vector mismatch');
});

test('computeMoolreSignature matches HMAC-SHA-256 over "<t>.<rawBody>"', async () => {
  const v1 = await computeMoolreSignature(utf8ToBytes(BODY), NOW_SEC, TEST_SECRET);
  const direct = await rawHmacSha256(`${NOW_SEC}.${BODY}`, TEST_SECRET);
  assertEqual(v1.length, 64, 'SHA-256 hex length');
  assert(/^[0-9a-f]{64}$/.test(v1), 'digest must be lowercase hex');
  assertEqual(v1, direct);
});

test('valid X-Moolre-Signature verifies within replay window', async () => {
  const v1 = await computeMoolreSignature(utf8ToBytes(BODY), NOW_SEC, TEST_SECRET);
  const header = makeHeader(NOW_SEC, v1);
  const valid = await verifyMoolreSignature(utf8ToBytes(BODY), header, TEST_SECRET, {nowMs: NOW_MS});
  assertEqual(valid, true);
});

test('tampered body is rejected', async () => {
  const v1 = await computeMoolreSignature(utf8ToBytes(BODY), NOW_SEC, TEST_SECRET);
  const tampered = utf8ToBytes(BODY.replace('"amount":"500.00"', '"amount":"1.00"'));
  const valid = await verifyMoolreSignature(tampered, makeHeader(NOW_SEC, v1), TEST_SECRET, {
    nowMs: NOW_MS,
  });
  assertEqual(valid, false);
});

test('wrong secret is rejected', async () => {
  const v1 = await computeMoolreSignature(utf8ToBytes(BODY), NOW_SEC, TEST_SECRET);
  const valid = await verifyMoolreSignature(
    utf8ToBytes(BODY),
    makeHeader(NOW_SEC, v1),
    'wrong_wallet_secret',
    {nowMs: NOW_MS},
  );
  assertEqual(valid, false);
});

test('expired or future-skewed timestamps outside ±300s are rejected', async () => {
  const staleTs = NOW_SEC - 301;
  const staleSig = await computeMoolreSignature(utf8ToBytes(BODY), staleTs, TEST_SECRET);
  assertEqual(
    await verifyMoolreSignature(utf8ToBytes(BODY), makeHeader(staleTs, staleSig), TEST_SECRET, {
      nowMs: NOW_MS,
    }),
    false,
  );

  const futureTs = NOW_SEC + 301;
  const futureSig = await computeMoolreSignature(utf8ToBytes(BODY), futureTs, TEST_SECRET);
  assertEqual(
    await verifyMoolreSignature(utf8ToBytes(BODY), makeHeader(futureTs, futureSig), TEST_SECRET, {
      nowMs: NOW_MS,
    }),
    false,
  );
});

test('missing or malformed X-Moolre-Signature headers are rejected without throwing', async () => {
  assertEqual(await verifyMoolreSignature(utf8ToBytes(BODY), null, TEST_SECRET, {nowMs: NOW_MS}), false);
  const cases = [
    '',
    'deadbeef',
    `t=${NOW_SEC}`,
    `v1=${'a'.repeat(64)}`,
    `t=abc,v1=${'a'.repeat(64)}`,
    `t=${NOW_SEC},v1=${'g'.repeat(64)}`,
    `t=${NOW_SEC},v1=${'0'.repeat(63)}`,
    `t=${NOW_SEC},v1=${'0'.repeat(65)}`,
  ];
  for (const header of cases) {
    assertEqual(parseMoolreSignatureHeader(header), null, `invalid header "${header.slice(0, 20)}"`);
    const valid = await verifyMoolreSignature(utf8ToBytes(BODY), header, TEST_SECRET, {nowMs: NOW_MS});
    assertEqual(valid, false);
  }
});

test('uppercase hex and extra spaces in X-Moolre-Signature are tolerated', async () => {
  const v1 = await computeMoolreSignature(utf8ToBytes(BODY), NOW_SEC, TEST_SECRET);
  const valid = await verifyMoolreSignature(
    utf8ToBytes(BODY),
    `  t=${NOW_SEC}, v1=${v1.toUpperCase()}  `,
    TEST_SECRET,
    {nowMs: NOW_MS},
  );
  assertEqual(valid, true);
});

test('raw byte differences (even identical JSON) fail verification', async () => {
  const canonical = JSON.stringify({a: 1, b: 2});
  const spaced = '{ "a": 1, "b": 2 }';
  const v1 = await computeMoolreSignature(utf8ToBytes(canonical), NOW_SEC, TEST_SECRET);
  const valid = await verifyMoolreSignature(utf8ToBytes(spaced), makeHeader(NOW_SEC, v1), TEST_SECRET, {
    nowMs: NOW_MS,
  });
  assertEqual(valid, false);
});
