import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { db } from './supabaseClient.ts';
import type { UserAccount } from '../types/index';

/**
 * Stage A security regression tests.
 *
 * These lock in the fixes for the production-readiness audit's critical
 * findings:
 *  - client-side role escalation (register/addUser must not mint a super admin),
 *  - the "no stored password = open door" login hole,
 *  - credential leakage out of the device.
 *
 * A super admin can now only be created under an authenticated super-admin
 * session (production provisions the first one via the Supabase Admin API).
 * The tests establish that session directly where a privileged row is needed.
 */

const superAdminSession: UserAccount = {
  id: 'test-session-super-admin',
  full_name: 'Provisioned Admin',
  email: 'provisioned-admin@example.com',
  phone: '',
  role: 'super_admin',
  is_active: true,
  created_at: new Date().toISOString(),
};

function withSuperAdminSession<T>(fn: () => T): T {
  const prior = db.getCurrentUser();
  db.setCurrentUser(superAdminSession);
  try {
    return fn();
  } finally {
    db.setCurrentUser(prior);
  }
}

test('register cannot self-assign a privileged role', () => {
  const email = `esc_register_${Date.now()}@example.com`;
  const result = db.register({
    full_name: 'Escalation Attempt',
    email,
    phone: '+233 20 000 0001',
    password: 'some-strong-password',
    role: 'super_admin', // tampered request
    shop_name: 'Escalation Shop',
  });

  assert.strictEqual(result.success, true);
  assert.strictEqual(result.user?.role, 'shop_owner', 'a self-registration must never be super_admin');
});

test('addUser cannot mint a super admin without a super-admin session', () => {
  const prior = db.getCurrentUser();
  db.setCurrentUser({
    id: 'test-session-owner',
    full_name: 'Shop Owner',
    email: 'owner-for-escalation@example.com',
    phone: '',
    role: 'shop_owner',
    is_active: true,
    created_at: new Date().toISOString(),
  });
  try {
    const created = db.addUser({
      full_name: 'Escalated Staff',
      email: `esc_adduser_${Date.now()}@example.com`,
      phone: '+233 20 000 0002',
      role: 'super_admin', // tampered request from a non-super-admin session
      is_active: true,
    });
    assert.strictEqual(created.role, 'shop_owner', 'a shop-owner session must not create a super admin');
  } finally {
    db.setCurrentUser(prior);
  }
});

test('an authenticated super admin may still create a super admin', () => {
  const created = withSuperAdminSession(() =>
    db.addUser({
      full_name: 'Second Admin',
      email: `esc_admin_${Date.now()}@example.com`,
      phone: '+233 20 000 0003',
      role: 'super_admin',
      is_active: true,
    }),
  );
  assert.strictEqual(created.role, 'super_admin');
});

test('login is refused when the account has no stored sign-in credential', async () => {
  // An account synced/created without a password used to be an open door:
  // `if (user.password && …)` short-circuited and let anyone in by email.
  const email = `nocred_${Date.now()}@example.com`;
  db.addUser({
    full_name: 'No Credential User',
    email,
    phone: '+233 20 000 0004',
    role: 'cashier',
    is_active: true,
    // no password on purpose
  });

  const result = await db.login(email, 'anything');
  assert.strictEqual(result.success, false, 'an account with no credential must not sign in');
  assert.match(result.message ?? '', /no sign-in credential/i);
});

test('login still rejects a wrong password for a credentialed account', async () => {
  const email = `wrongpw_${Date.now()}@example.com`;
  db.register({
    full_name: 'Credentialed User',
    email,
    phone: '+233 20 000 0005',
    password: 'correct-horse-battery',
    role: 'shop_owner',
    shop_name: 'Credentialed Shop',
  });

  const bad = await db.login(email, 'not-the-password');
  assert.strictEqual(bad.success, false);

  const good = await db.login(email, 'correct-horse-battery');
  assert.strictEqual(good.success, true);
});

test('a cashier session cannot mint a super admin', () => {
  // Same coercion as the shop-owner case: only a super-admin session may grant
  // super_admin. A tampered cashier client is no exception.
  const prior = db.getCurrentUser();
  db.setCurrentUser({
    id: 'test-session-cashier',
    full_name: 'Till Operator',
    email: 'cashier-for-escalation@example.com',
    phone: '',
    role: 'cashier',
    is_active: true,
    created_at: new Date().toISOString(),
  });
  try {
    const created = db.addUser({
      full_name: 'Escalated From Till',
      email: `esc_cashier_${Date.now()}@example.com`,
      phone: '+233 20 000 0006',
      role: 'super_admin',
      is_active: true,
    });
    assert.strictEqual(created.role, 'shop_owner', 'a cashier session must not create a super admin');
  } finally {
    db.setCurrentUser(prior);
  }
});

test('a deactivated account cannot sign in', async () => {
  // Disabled users must be refused even with the correct password — the
  // is_active gate runs before the credential check.
  const email = `disabled_${Date.now()}@example.com`;
  const created = db.register({
    full_name: 'Disabled User',
    email,
    phone: '+233 20 000 0007',
    password: 'still-the-password',
    role: 'shop_owner',
    shop_name: 'Disabled Shop',
  });
  assert.ok(created.user);
  db.logout();
  db.toggleUserStatus(created.user!.id); // deactivate

  const result = await db.login(email, 'still-the-password');
  assert.strictEqual(result.success, false, 'a deactivated account must not sign in');
  assert.match(result.message ?? '', /deactivated/i);
});

test('logout clears the session so a subsequent login is required', async () => {
  // Session lifecycle: after logout there must be no current user, and the
  // same credentials must be re-presented to regain access.
  const email = `session_${Date.now()}@example.com`;
  db.register({
    full_name: 'Session User',
    email,
    phone: '+233 20 000 0008',
    password: 'session-password',
    role: 'shop_owner',
    shop_name: 'Session Shop',
  });
  assert.ok(db.getCurrentUser(), 'register signs the user in');

  db.logout();
  assert.strictEqual(db.getCurrentUser(), null, 'logout must clear the session');

  const back = await db.login(email, 'session-password');
  assert.strictEqual(back.success, true, 'the same credentials regain access');
});

test('cashier 5-digit PIN issuance hashes PIN, rejects non-5-digit PINs, and blocks non-owner callers', async () => {
  const ownerEmail = `pin_owner_${Date.now()}@example.com`;
  const reg = db.register({
    full_name: 'PIN Shop Owner',
    email: ownerEmail,
    phone: '+233 20 000 0010',
    password: 'owner-strong-password',
    role: 'shop_owner',
    shop_name: 'PIN Test Mart',
  });
  assert.ok(reg.user?.tenant_id);
  const tenantId = reg.user!.tenant_id!;

  const cashier = db.addUser({
    full_name: 'Ama Cashier',
    email: `cashier_${Date.now()}@pin.samtill.internal`,
    phone: '+233 20 000 0011',
    role: 'cashier',
    tenant_id: tenantId,
    shop_name: 'PIN Test Mart',
    is_active: true,
  });

  // Must reject 4-digit or 6-digit PINs
  const tooShort = await db.setCashierPin(cashier.id, '1234');
  assert.strictEqual(tooShort.ok, false);
  const tooLong = await db.setCashierPin(cashier.id, '123456');
  assert.strictEqual(tooLong.ok, false);

  // Must reject assigning a cashier PIN to a shop_owner
  const nonCashier = await db.setCashierPin(reg.user!.id, '48291');
  assert.strictEqual(nonCashier.ok, false);

  // Valid owner -> cashier 5-digit PIN assignment
  const issued = await db.setCashierPin(cashier.id, '48291');
  assert.strictEqual(issued.ok, true);
  assert.ok(cashier.pin_hash?.startsWith('pbkdf2-sha256$'));
  assert.strictEqual(cashier.pin, undefined, 'plaintext PIN must never remain on UserAccount');

  // Cashier session must not be able to reset another cashier PIN
  const otherCashier = db.addUser({
    full_name: 'Kwame Cashier',
    email: `cashier2_${Date.now()}@pin.samtill.internal`,
    phone: '+233 20 000 0012',
    role: 'cashier',
    tenant_id: tenantId,
    shop_name: 'PIN Test Mart',
    is_active: true,
  });
  db.setCurrentUser(cashier);
  const forbidden = await db.setCashierPin(otherCashier.id, '73915');
  assert.strictEqual(forbidden.ok, false);
});

test('loginWithPin restricts access to active cashiers only and locks after 5 wrong attempts', async () => {
  const ownerEmail = `pin_login_owner_${Date.now()}@example.com`;
  const reg = db.register({
    full_name: 'Lockout Shop Owner',
    email: ownerEmail,
    phone: '+233 20 000 0020',
    password: 'owner-strong-password',
    role: 'shop_owner',
    shop_name: 'Lockout Mart',
  });
  const owner = reg.user!;
  const tenantId = owner.tenant_id!;

  const cashier = db.addUser({
    full_name: 'Kofi Till',
    email: `kofi_${Date.now()}@pin.samtill.internal`,
    phone: '+233 20 000 0021',
    role: 'cashier',
    tenant_id: tenantId,
    shop_name: 'Lockout Mart',
    is_active: true,
  });

  const pinSet = await db.setCashierPin(cashier.id, '59283');
  assert.strictEqual(pinSet.ok, true);
  db.logout();

  // Shop owner cannot use loginWithPin
  const ownerAttempt = await db.loginWithPin(owner.id, '59283');
  assert.strictEqual(ownerAttempt.success, false);
  assert.match(ownerAttempt.message ?? '', /cashiers only/i);

  // 5 wrong attempts trigger a 15-minute lockout
  for (let i = 1; i <= 4; i += 1) {
    const wrong = await db.loginWithPin(cashier.id, '00001');
    assert.strictEqual(wrong.success, false);
    assert.match(wrong.message ?? '', /attempt/i);
  }
  const fifthWrong = await db.loginWithPin(cashier.id, '00001');
  assert.strictEqual(fifthWrong.success, false);
  assert.match(fifthWrong.message ?? '', /locked/i);

  // Even the valid PIN is rejected while locked
  const lockedCorrect = await db.loginWithPin(cashier.id, '59283');
  assert.strictEqual(lockedCorrect.success, false);
  assert.match(lockedCorrect.message ?? '', /locked/i);

  // Owner generating a new 5-digit PIN clears the lockout
  db.setCurrentUser(owner);
  const reset = await db.setCashierPin(cashier.id, '64819');
  assert.strictEqual(reset.ok, true);
  db.logout();

  // Deactivated cashier cannot sign in even with the valid PIN
  db.setCurrentUser(owner);
  db.toggleUserStatus(cashier.id);
  db.logout();
  const inactiveAttempt = await db.loginWithPin(cashier.id, '64819');
  assert.strictEqual(inactiveAttempt.success, false);
  assert.match(inactiveAttempt.message ?? '', /deactivated/i);

  // Reactivated cashier signs in with the 5-digit PIN straight into cashier role
  db.setCurrentUser(owner);
  db.toggleUserStatus(cashier.id);
  db.logout();
  const okAttempt = await db.loginWithPin(cashier.id, '64819');
  assert.strictEqual(okAttempt.success, true);
  assert.strictEqual(okAttempt.user?.role, 'cashier');
});

test('setCashierPin enforces unique 5-digit PINs per shop and loginWithPin(pin) auto-detects the cashier', async () => {
  const reg = db.register({
    full_name: 'AutoDetect Owner',
    email: `autodetect_owner_${Date.now()}@example.com`,
    phone: '+233 20 000 0030',
    password: 'owner-strong-password',
    role: 'shop_owner',
    shop_name: 'AutoDetect Mart',
  });
  const owner = reg.user!;
  const tenantId = owner.tenant_id!;

  const cashierA = db.addUser({
    full_name: 'Esi Till',
    email: `esi_${Date.now()}@pin.samtill.internal`,
    phone: '+233 20 000 0031',
    role: 'cashier',
    tenant_id: tenantId,
    shop_name: 'AutoDetect Mart',
    is_active: true,
  });

  const cashierB = db.addUser({
    full_name: 'Kojo Till',
    email: `kojo_${Date.now()}@pin.samtill.internal`,
    phone: '+233 20 000 0032',
    role: 'cashier',
    tenant_id: tenantId,
    shop_name: 'AutoDetect Mart',
    is_active: true,
  });

  const setA = await db.setCashierPin(cashierA.id, '31415');
  assert.strictEqual(setA.ok, true);

  // Assigning the same 5-digit PIN to another cashier in the same shop must be rejected
  const duplicate = await db.setCashierPin(cashierB.id, '31415');
  assert.strictEqual(duplicate.ok, false);
  assert.match(duplicate.message ?? '', /unique|already uses/i);

  const uniquePin = await db.generateUniqueCashierPin(tenantId, cashierB.id);
  assert.match(uniquePin, /^\d{5}$/);
  assert.notStrictEqual(uniquePin, '31415');

  const setB = await db.setCashierPin(cashierB.id, '92653');
  assert.strictEqual(setB.ok, true);

  db.logout();

  // Single-argument loginWithPin(pin) automatically identifies cashierB without a dropdown selection
  const detectedB = await db.loginWithPin('92653');
  assert.strictEqual(detectedB.success, true);
  assert.strictEqual(detectedB.user?.id, cashierB.id);
  assert.strictEqual(detectedB.user?.role, 'cashier');

  db.logout();

  // Single-argument loginWithPin(pin) automatically identifies cashierA
  const detectedA = await db.loginWithPin('31415');
  assert.strictEqual(detectedA.success, true);
  assert.strictEqual(detectedA.user?.id, cashierA.id);

  // Deactivated cashier cannot sign in via PIN-only detection
  db.setCurrentUser(owner);
  db.toggleUserStatus(cashierA.id);
  db.logout();
  const inactiveRes = await db.loginWithPin('31415');
  assert.strictEqual(inactiveRes.success, false);
  assert.match(inactiveRes.message ?? '', /deactivated/i);

  // 5 consecutive unknown PIN guesses trigger a 15-minute lookup lockout
  for (let i = 1; i <= 4; i += 1) {
    const wrong = await db.loginWithPin('11119');
    assert.strictEqual(wrong.success, false);
    assert.match(wrong.message ?? '', /attempt/i);
  }
  const locked = await db.loginWithPin('11119');
  assert.strictEqual(locked.success, false);
  assert.match(locked.message ?? '', /locked/i);

  // Even cashierB's valid PIN is blocked while lookup lockout is active
  const blockedDuringLock = await db.loginWithPin('92653');
  assert.strictEqual(blockedDuringLock.success, false);
  assert.match(blockedDuringLock.message ?? '', /locked/i);

  // Owner issuing/resetting a PIN clears the lookup lockout cleanly
  db.setCurrentUser(owner);
  const resetAfterLock = await db.setCashierPin(cashierB.id, '82741');
  assert.strictEqual(resetAfterLock.ok, true);
  db.logout();

  const resumed = await db.loginWithPin('82741');
  assert.strictEqual(resumed.success, true);
  assert.strictEqual(resumed.user?.id, cashierB.id);
  db.logout();
});
