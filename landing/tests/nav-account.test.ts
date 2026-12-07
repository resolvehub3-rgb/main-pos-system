import assert from 'node:assert/strict';
import {createClient} from '@supabase/supabase-js';
import {subscribeToApproval} from '../src/lib/accountStatus.ts';
import {resolveNavAccountAction} from '../src/lib/navAccount.ts';
import {test} from './harness.ts';

test('navbar: shows Login when no customer account is detected', () => {
  const action = resolveNavAccountAction({
    hasAccount: false,
    emailConfirmed: false,
    approval: null,
  });
  assert.deepEqual(action, {
    kind: 'login',
    label: 'Login',
    href: '/app/login',
  });
});

test('navbar: shows Login when account exists but email is not verified yet', () => {
  const action = resolveNavAccountAction({
    hasAccount: true,
    emailConfirmed: false,
    approval: 'approved',
  });
  assert.deepEqual(action, {
    kind: 'login',
    label: 'Login',
    href: '/app/login',
  });
});

test('navbar: shows Login when account is pending approval or unknown', () => {
  for (const approval of ['pending', 'rejected', 'unknown', null] as const) {
    const action = resolveNavAccountAction({
      hasAccount: true,
      emailConfirmed: true,
      approval,
    });
    assert.deepEqual(action, {
      kind: 'login',
      label: 'Login',
      href: '/app/login',
    });
  }
});

test('navbar: switches Login to My Account when registered, verified, and approved for .exe download', () => {
  const action = resolveNavAccountAction({
    hasAccount: true,
    emailConfirmed: true,
    approval: 'approved',
  });
  assert.deepEqual(action, {
    kind: 'account',
    label: 'My Account',
    href: '#/account',
  });
});

test('accountStatus: concurrent subscribeToApproval calls (Nav + AccountPage) never collide', () => {
  const client = createClient('https://example.supabase.co', 'anon-key-placeholder');
  const unsubNav = subscribeToApproval(client, 'user-123', () => {});
  const unsubPage = subscribeToApproval(client, 'user-123', () => {});
  unsubPage();
  unsubNav();
});
