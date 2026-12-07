/**
 * Verification harness for the local print bridge.
 *
 * Exercises the three things that actually matter and that no in-app unit test
 * can cover: the origin gate, the shared-token gate, and that an accepted job
 * really lands as ESC/POS bytes on the other side.
 *
 * Start the bridge in `file` transport mode first:
 *
 *   PRINT_TRANSPORT=file PRINT_BRIDGE_TOKEN=testtoken123 npm run print-bridge
 *
 * Then run:
 *
 *   PRINT_BRIDGE_TOKEN=testtoken123 npx tsx print-bridge/verify.ts
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const PORT = Number(process.env.PRINT_BRIDGE_PORT ?? 9210);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = process.env.PRINT_BRIDGE_TOKEN ?? 'testtoken123';
const SPOOL = process.env.PRINT_SPOOL_DIR ?? join(process.cwd(), 'print-spool');
const APP_ORIGIN = 'http://localhost:3000';

let pass = 0;
let fail = 0;

function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function req(
  path: string,
  opts: { method?: string; origin?: string; token?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.origin) headers.Origin = opts.origin;
  if (opts.token) headers['X-Bridge-Token'] = opts.token;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, headers: res.headers, json, text };
}

/* -------------------------------------------------------------------------- */
/* Origin gate                                                                 */
/* -------------------------------------------------------------------------- */

console.log('\nOrigin gate');

const allowed = await req('/bridge/info', { origin: APP_ORIGIN });
check(
  'allow-listed origin is accepted',
  allowed.status === 200 && allowed.json?.ok === true,
  `status ${allowed.status}`,
);
check(
  'CORS header echoes the allow-listed origin',
  allowed.headers.get('access-control-allow-origin') === APP_ORIGIN,
  String(allowed.headers.get('access-control-allow-origin')),
);

const evil = await req('/bridge/info', { origin: 'https://evil.example.com' });
check('foreign origin is rejected', evil.status === 403, `status ${evil.status}`);
check('foreign origin gets no CORS header', !evil.headers.get('access-control-allow-origin'));

const noOrigin = await req('/bridge/info');
check('non-browser request (no Origin) is allowed', noOrigin.status === 200, `status ${noOrigin.status}`);

const preflight = await req('/print', { method: 'OPTIONS', origin: APP_ORIGIN });
check('preflight succeeds', preflight.status === 204, `status ${preflight.status}`);
check(
  'preflight advertises the token header',
  (preflight.headers.get('access-control-allow-headers') ?? '').includes('X-Bridge-Token'),
);

// The gate matches on hostname, not on a "localhost*" prefix, and does not pin
// a port — vite silently moves to 3001 when 3000 is busy, and a fixed port used
// to turn that into an unexplained CORS failure.
const altPort = await req('/bridge/info', { origin: 'http://localhost:3001' });
check('another loopback port is accepted', altPort.status === 200, `status ${altPort.status}`);

const previewPort = await req('/bridge/info', { origin: 'http://127.0.0.1:4173' });
check('127.0.0.1 on the preview port is accepted', previewPort.status === 200, `status ${previewPort.status}`);

const ipv6 = await req('/bridge/info', { origin: 'http://[::1]:3000' });
check('IPv6 loopback is accepted', ipv6.status === 200, `status ${ipv6.status}`);

// Hostnames that merely *begin with* "localhost" belong to whoever owns that
// domain, not to this machine.
const lookalike = await req('/bridge/info', { origin: 'http://localhost.evil.com' });
check('localhost.evil.com is rejected', lookalike.status === 403, `status ${lookalike.status}`);
check('localhost.evil.com gets no CORS header', !lookalike.headers.get('access-control-allow-origin'));

const ipLookalike = await req('/bridge/info', { origin: 'http://127.0.0.1.evil.com:3000' });
check('127.0.0.1.evil.com is rejected', ipLookalike.status === 403, `status ${ipLookalike.status}`);

/* -------------------------------------------------------------------------- */
/* Token gate                                                                  */
/* -------------------------------------------------------------------------- */

console.log('\nToken gate');

const noToken = await req('/health', { origin: APP_ORIGIN });
check('missing token is rejected', noToken.status === 403, `status ${noToken.status}`);

const badToken = await req('/health', { origin: APP_ORIGIN, token: 'wrong' });
check('wrong token is rejected', badToken.status === 403, `status ${badToken.status}`);

const goodToken = await req('/health', { origin: APP_ORIGIN, token: TOKEN });
check('correct token is accepted', goodToken.status === 200, `status ${goodToken.status}`);
check(
  'health reports the file transport',
  goodToken.json?.transport === 'file',
  String(goodToken.json?.transport),
);

/* -------------------------------------------------------------------------- */
/* Job validation                                                              */
/* -------------------------------------------------------------------------- */

console.log('\nJob validation');

const noData = await req('/print', {
  method: 'POST',
  origin: APP_ORIGIN,
  token: TOKEN,
  body: { label: 'no bytes' },
});
check('missing payload is rejected', noData.status === 400, `status ${noData.status}`);

const badB64 = await req('/print', {
  method: 'POST',
  origin: APP_ORIGIN,
  token: TOKEN,
  body: { data: '!!!not-base64!!!' },
});
check(
  'undecodable payload does not crash the bridge',
  badB64.status === 400 || badB64.status === 500,
  `status ${badB64.status}`,
);

const oversized = await req('/print', {
  method: 'POST',
  origin: APP_ORIGIN,
  token: TOKEN,
  body: { data: Buffer.alloc(300 * 1024).toString('base64') },
});
check('oversized job is rejected', oversized.status === 413, `status ${oversized.status}`);

const printers = await req('/printers', { origin: APP_ORIGIN, token: TOKEN });
check('printer listing works', printers.status === 200, `status ${printers.status}`);

/* -------------------------------------------------------------------------- */
/* Byte delivery                                                               */
/* -------------------------------------------------------------------------- */

console.log('\nByte delivery');

// A minimal ESC/POS job: init, centered line, feed, partial cut.
const job = Buffer.from(
  '\x1b@\x1b\x61\x01HELPER-VERIFY\x0a\x1b\x64\x04\x1d\x56\x42\x03',
  'binary',
);

const before = new Set(await readdir(SPOOL).catch(() => [] as string[]));

const printed = await req('/print', {
  method: 'POST',
  origin: APP_ORIGIN,
  token: TOKEN,
  body: { data: job.toString('base64'), label: 'verify' },
});

check('print job is accepted', printed.status === 200 && printed.json?.ok === true,
  `status ${printed.status} ${printed.json?.error ?? ''}`);
check('bridge reports file transport', printed.json?.transport === 'file',
  String(printed.json?.transport));

const after = await readdir(SPOOL).catch(() => [] as string[]);
const created = after.filter((f) => !before.has(f));
check('a spool file was written', created.length === 1, `created ${created.length}`);

if (created.length === 1) {
  const bytes = await readFile(join(SPOOL, created[0]));
  check('spool file matches the sent bytes exactly', bytes.equals(job),
    `${bytes.length} bytes`);
  const text = bytes.toString('binary');
  check('ESC/POS init present', text.startsWith('\x1b@'));
  check('receipt text survived the round trip', text.includes('HELPER-VERIFY'));
  check('centre-align command present', text.includes('\x1b\x61\x01'));
  check('cut command present', text.includes('\x1d\x56\x42\x03'));
}

/* -------------------------------------------------------------------------- */
/* Cash drawer kick & real-time SSE stream                                     */
/* -------------------------------------------------------------------------- */

console.log('\nCash drawer kick & SSE');

const unauthDrawer = await req('/drawer/open', {
  method: 'POST',
  origin: APP_ORIGIN,
  body: { pin: 0 },
});
check('drawer endpoint requires token', unauthDrawer.status === 403, `status ${unauthDrawer.status}`);

// Open real-time SSE connection and verify initial `ready` + live `drawer` broadcast.
const sseController = new AbortController();
const sseRes = await fetch(`${BASE}/events?token=${encodeURIComponent(TOKEN)}`, {
  headers: { Origin: APP_ORIGIN },
  signal: sseController.signal,
});
check('SSE stream connects with 200', sseRes.status === 200, `status ${sseRes.status}`);
const sseReader = sseRes.body?.getReader();
const decoder = new TextDecoder();
let sseBuffer = '';

async function readSseUntil(needle: string, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && sseReader) {
    if (sseBuffer.includes(needle)) return true;
    const chunkPromise = sseReader.read();
    const timeoutPromise = new Promise<{ done: true; value: undefined }>((resolve) =>
      setTimeout(() => resolve({ done: true, value: undefined }), Math.max(50, deadline - Date.now())),
    );
    const { done, value } = await Promise.race([chunkPromise, timeoutPromise]);
    if (done || !value) break;
    sseBuffer += decoder.decode(value, { stream: true });
    if (sseBuffer.includes(needle)) return true;
  }
  return sseBuffer.includes(needle);
}

check('SSE emits ready event on connect', await readSseUntil('event: ready'));

const beforeDrawer = new Set(await readdir(SPOOL).catch(() => [] as string[]));
const drawerRes = await req('/drawer/open', {
  method: 'POST',
  origin: APP_ORIGIN,
  token: TOKEN,
  body: { pin: 0 },
});
check('drawer open succeeds', drawerRes.status === 200 && drawerRes.json?.ok === true, `status ${drawerRes.status}`);
check('SSE broadcasts drawer event in real time', await readSseUntil('event: drawer'));

sseController.abort();

const afterDrawer = await readdir(SPOOL).catch(() => [] as string[]);
const createdDrawer = afterDrawer.filter((f) => !beforeDrawer.has(f));
check('drawer kick wrote a spool file', createdDrawer.length === 1, `created ${createdDrawer.length}`);
if (createdDrawer.length === 1) {
  const drawerBytes = await readFile(join(SPOOL, createdDrawer[0]));
  check(
    'drawer kick matches ESC @ + ESC p 0 25 250',
    drawerBytes.equals(Buffer.from([0x1b, 0x40, 0x1b, 0x70, 0x00, 0x19, 0xfa])),
    `${drawerBytes.length} bytes`,
  );
}

/* -------------------------------------------------------------------------- */

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail > 0 ? 1 : 0);
