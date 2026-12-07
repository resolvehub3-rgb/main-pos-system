import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  CASHIER_PIN_LENGTH,
  generateCashierPin,
  generateInternalStaffPassword,
  hashPin,
  isValidCashierPin,
  lockoutState,
  PIN_LOCKOUT_MS,
  PIN_MAX_ATTEMPTS,
  verifyPin,
} from './pinAuth.ts';

test('generateCashierPin always emits a 5-digit non-trivial numeric PIN', () => {
  for (let i = 0; i < 100; i += 1) {
    const pin = generateCashierPin();
    assert.equal(pin.length, CASHIER_PIN_LENGTH);
    assert.equal(isValidCashierPin(pin), true, `Expected valid 5-digit PIN, got ${pin}`);
    assert.notEqual(pin, '12345');
    assert.notEqual(pin, '00000');
  }
});

test('isValidCashierPin accepts only exact 5-digit numeric codes', () => {
  assert.equal(isValidCashierPin('48291'), true);
  assert.equal(isValidCashierPin('00412'), true);
  assert.equal(isValidCashierPin('1234'), false);
  assert.equal(isValidCashierPin('123456'), false);
  assert.equal(isValidCashierPin('12a45'), false);
  assert.equal(isValidCashierPin(''), false);
});

test('hashPin and verifyPin validate 5-digit PINs without storing plaintext', async () => {
  const pin = '73915';
  const stored = await hashPin(pin);
  assert.equal(stored.includes(pin), false, 'hash must not contain plaintext PIN');
  assert.equal(stored.startsWith('pbkdf2-sha256$'), true);
  assert.equal(await verifyPin(pin, stored), true);
  assert.equal(await verifyPin('73914', stored), false);
  assert.equal(await verifyPin(pin, undefined), false);
});

test('lockoutState enforces 5 wrong attempts before locking for 15 minutes', () => {
  const now = 1_700_000_000_000;
  assert.deepEqual(lockoutState(0, undefined, now), {
    locked: false,
    remainingMs: 0,
    attemptsLeft: PIN_MAX_ATTEMPTS,
  });

  const activeLock = new Date(now + PIN_LOCKOUT_MS).toISOString();
  const locked = lockoutState(5, activeLock, now);
  assert.equal(locked.locked, true);
  assert.equal(locked.attemptsLeft, 0);
  assert.equal(locked.remainingMs, PIN_LOCKOUT_MS);

  const expired = lockoutState(5, new Date(now - 1000).toISOString(), now);
  assert.equal(expired.locked, false);
  assert.equal(expired.attemptsLeft, PIN_MAX_ATTEMPTS);
});

test('generateInternalStaffPassword creates a high-entropy 24-character fallback password', () => {
  const pw = generateInternalStaffPassword();
  assert.equal(pw.length, 24);
  assert.notEqual(pw, generateInternalStaffPassword());
});
