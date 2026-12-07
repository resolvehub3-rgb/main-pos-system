import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  AUTO_LOCK_PRESETS,
  AUTO_LOCK_WARNING_MS,
  autoLockTimeoutMs,
  DEFAULT_AUTO_LOCK_MINUTES,
  evaluateInactivity,
  formatAutoLockDuration,
  MAX_AUTO_LOCK_MINUTES,
  normalizeAutoLockMinutes,
} from './autoLock.ts';

test('normalizeAutoLockMinutes sanitizes invalid, negative, zero, and oversized timeouts', () => {
  assert.equal(normalizeAutoLockMinutes(undefined), DEFAULT_AUTO_LOCK_MINUTES);
  assert.equal(normalizeAutoLockMinutes(Number.NaN), DEFAULT_AUTO_LOCK_MINUTES);
  assert.equal(normalizeAutoLockMinutes('5'), DEFAULT_AUTO_LOCK_MINUTES);
  assert.equal(normalizeAutoLockMinutes(0), 0);
  assert.equal(normalizeAutoLockMinutes(-3), 0);
  assert.equal(normalizeAutoLockMinutes(1), 1);
  assert.equal(normalizeAutoLockMinutes(5.9), 5);
  assert.equal(normalizeAutoLockMinutes(999), MAX_AUTO_LOCK_MINUTES);
});

test('autoLockTimeoutMs converts minutes to milliseconds and disables when zero', () => {
  assert.equal(autoLockTimeoutMs(0), 0);
  assert.equal(autoLockTimeoutMs(1), 60_000);
  assert.equal(autoLockTimeoutMs(5), 300_000);
});

test('evaluateInactivity enters warning window before expiring and expires at deadline', () => {
  const start = 1_700_000_000_000;
  const timeoutMs = autoLockTimeoutMs(5); // 300,000 ms

  // Well before deadline
  assert.deepEqual(evaluateInactivity(start, start + 60_000, timeoutMs), {
    expired: false,
    remainingMs: 240_000,
    warning: false,
  });

  // Inside final 15-second warning window
  const warningEval = evaluateInactivity(start, start + timeoutMs - 10_000, timeoutMs);
  assert.equal(warningEval.expired, false);
  assert.equal(warningEval.warning, true);
  assert.equal(warningEval.remainingMs, 10_000);
  assert.ok(warningEval.remainingMs <= AUTO_LOCK_WARNING_MS);

  // At or past deadline
  assert.deepEqual(evaluateInactivity(start, start + timeoutMs, timeoutMs), {
    expired: true,
    remainingMs: 0,
    warning: false,
  });
  assert.deepEqual(evaluateInactivity(start, start + timeoutMs + 50_000, timeoutMs), {
    expired: true,
    remainingMs: 0,
    warning: false,
  });

  // Disabled timeout never expires
  assert.deepEqual(evaluateInactivity(start, start + 10_000_000, 0), {
    expired: false,
    remainingMs: 0,
    warning: false,
  });
});

test('formatAutoLockDuration and presets stay consistent', () => {
  assert.equal(formatAutoLockDuration(0), 'Off');
  assert.equal(formatAutoLockDuration(1), '1 min');
  assert.equal(formatAutoLockDuration(10), '10 mins');
  assert.ok(AUTO_LOCK_PRESETS.some((p) => p.value === DEFAULT_AUTO_LOCK_MINUTES));
  assert.ok(AUTO_LOCK_PRESETS.some((p) => p.value === 0));
});
