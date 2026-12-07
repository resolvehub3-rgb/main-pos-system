/**
 * Core commerce logic tests: Moolre event reducer (access granting), entitlement
 * download decisions, plan resolution, rate limiting, dedupe-key derivation,
 * and pesewa/cedi amount conversion.
 */

import {
  addMonthsClamped,
  extractEventKeys,
  mapSubscriptionStatus,
  moolreDedupeKey,
  reduceMoolreEvent,
  type EntitlementState,
  type OrderState,
  type PlanState,
  type ProviderEvent,
  type ReduceContext,
} from '../api/_lib/event-reducer.ts';
import {
  evaluateDownloadAccess,
  toDownloadEventResult,
  type EntitlementRow,
} from '../api/_lib/entitlement.ts';
import {majorToMinor, minorToMajorString} from '../api/_lib/moolre-client.ts';
import {resolveCheckoutPlan, toPublicPlan, type PlanRow} from '../api/_lib/plans.ts';
import {checkRateLimit, type RateLimitBuckets} from '../api/_lib/rate-limit.ts';
import {assert, assertEqual, test} from './harness.ts';

const NOW = new Date('2026-06-15T12:00:00.000Z');

function makePlan(overrides: Partial<PlanState> = {}): PlanState {
  return {code: 'samtill-6m', interval_months: 6, entitlement_product: 'samtill-pos', ...overrides};
}

function makeOrder(overrides: Partial<OrderState> = {}): OrderState {
  return {
    id: 'ord-0001',
    reference: 'st_abc123def456',
    user_id: 'user-1',
    plan_code: 'samtill-6m',
    amount_minor: 50000, // GH₵500.00 in pesewas
    currency: 'GHS',
    status: 'pending',
    paid_at: null,
    moolre_transaction_id: null,
    ...overrides,
  };
}

function makeEntitlement(overrides: Partial<EntitlementState> = {}): EntitlementState {
  return {
    id: 'ent-0001',
    user_id: 'user-1',
    product_code: 'samtill-pos',
    plan_code: 'samtill-6m',
    source_order_id: 'ord-0000',
    status: 'active',
    valid_from: '2026-01-10T00:00:00.000Z',
    valid_to: '2026-12-15T12:00:00.000Z',
    ...overrides,
  };
}

function paymentSucceededEvent(overrides: Record<string, unknown> = {}): ProviderEvent {
  return {
    type: 'payment.succeeded',
    eventId: 'evt_moolre_001',
    data: {
      transactionid: '10000001',
      externalref: 'st_abc123def456',
      reference: 'st_abc123def456',
      amount: 50000,
      currency: 'GHS',
      paid_at: '2026-06-15T12:05:00.000Z',
      ...overrides,
    },
  };
}

function makeContext(overrides: Partial<ReduceContext> & {event: ProviderEvent}): ReduceContext {
  return {
    order: null,
    entitlement: null,
    subscription: null,
    profile: null,
    plan: makePlan(),
    now: NOW,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Moolre amount conversions (cedis <-> pesewas)
// ---------------------------------------------------------------------------

test('minorToMajorString converts pesewas to Moolre 2-decimal major string', () => {
  assertEqual(minorToMajorString(50000), '500.00');
  assertEqual(minorToMajorString(49950), '499.50');
  assertEqual(minorToMajorString(5), '0.05');
});

test('majorToMinor converts Moolre major-unit strings and numbers cleanly', () => {
  assertEqual(majorToMinor('500'), 50000);
  assertEqual(majorToMinor('500.00'), 50000);
  assertEqual(majorToMinor('499.5'), 49950);
  assertEqual(majorToMinor('19.99'), 1999);
  assertEqual(majorToMinor(500), 50000);
  assertEqual(majorToMinor(101.25), 10125);
  assertEqual(majorToMinor('not-a-number'), null);
  assertEqual(majorToMinor('-10.00'), null);
  assertEqual(majorToMinor('10.123'), null);
});

// ---------------------------------------------------------------------------
// reducer: first payment
// ---------------------------------------------------------------------------

test('first successful Moolre payment marks order paid and creates 6-month entitlement', () => {
  const reduction = reduceMoolreEvent(makeContext({event: paymentSucceededEvent(), order: makeOrder()}));

  assertEqual(reduction.outcome, 'applied');
  assertEqual(reduction.orderAction, 'update');
  assertEqual(reduction.orderPatch?.status, 'paid');
  assertEqual(reduction.orderPatch?.moolre_transaction_id, '10000001');
  assertEqual(reduction.entitlementAction, 'create');
  assertEqual(reduction.entitlementPatch?.user_id, 'user-1');
  assertEqual(reduction.entitlementPatch?.product_code, 'samtill-pos');
  assertEqual(reduction.entitlementPatch?.status, 'active');
  assertEqual(reduction.entitlementPatch?.valid_from, '2026-06-15T12:00:00.000Z');
  assertEqual(reduction.entitlementPatch?.valid_to, '2026-12-15T12:00:00.000Z');
});

test('a second payment event for an already-paid order is a duplicate (no double grant)', () => {
  const reduction = reduceMoolreEvent(
    makeContext({
      event: paymentSucceededEvent(),
      order: makeOrder({status: 'paid', paid_at: '2026-06-15T12:05:00.000Z'}),
    }),
  );

  assertEqual(reduction.outcome, 'duplicate');
  assertEqual(reduction.orderAction, 'none');
  assertEqual(reduction.entitlementAction, 'none');
  assertEqual(reduction.notes[0], 'order_already_paid');
});

test('amount mismatch is refused and nothing is applied', () => {
  const reduction = reduceMoolreEvent(
    makeContext({event: paymentSucceededEvent({amount: 100}), order: makeOrder()}),
  );

  assertEqual(reduction.outcome, 'needs_attention');
  assertEqual(reduction.orderAction, 'none');
  assertEqual(reduction.entitlementAction, 'none');
  assert(reduction.notes[0]?.startsWith('amount_mismatch'), `unexpected notes: ${reduction.notes.join(',')}`);
});

test('missing amount in the payload is refused (fail closed)', () => {
  const event = paymentSucceededEvent();
  delete (event.data as Record<string, unknown>).amount;
  const reduction = reduceMoolreEvent(makeContext({event, order: makeOrder()}));

  assertEqual(reduction.outcome, 'needs_attention');
  assertEqual(reduction.orderAction, 'none');
});

test('currency mismatch is refused', () => {
  const reduction = reduceMoolreEvent(
    makeContext({event: paymentSucceededEvent({currency: 'NGN'}), order: makeOrder()}),
  );

  assertEqual(reduction.outcome, 'needs_attention');
  assertEqual(reduction.orderAction, 'none');
});

test('payment without a matching order is flagged, never guessed', () => {
  const reduction = reduceMoolreEvent(makeContext({event: paymentSucceededEvent(), order: null}));

  assertEqual(reduction.outcome, 'needs_attention');
  assertEqual(reduction.notes[0], 'payment_succeeded_without_matching_order');
});

test('missing plan: payment recorded but entitlement deliberately not extended', () => {
  const reduction = reduceMoolreEvent(
    makeContext({event: paymentSucceededEvent(), order: makeOrder(), plan: null}),
  );

  assertEqual(reduction.outcome, 'applied');
  assertEqual(reduction.orderPatch?.status, 'paid');
  assertEqual(reduction.entitlementAction, 'none');
  assert(reduction.notes.includes('plan_missing_entitlement_not_extended'));
});

// ---------------------------------------------------------------------------
// reducer: renewals, stacking, failure
// ---------------------------------------------------------------------------

test('renewal stacks onto the end of an active window (no gap, no shortening)', () => {
  const reduction = reduceMoolreEvent(
    makeContext({event: paymentSucceededEvent(), order: makeOrder(), entitlement: makeEntitlement()}),
  );

  assertEqual(reduction.outcome, 'applied');
  assertEqual(reduction.entitlementAction, 'update');
  assertEqual(reduction.entitlementPatch?.valid_to, '2027-06-15T12:00:00.000Z');
  assert(!('valid_from' in (reduction.entitlementPatch ?? {})), 'valid_from must not be reset on extension');
  assertEqual(reduction.entitlementPatch?.source_order_id, 'ord-0001');
});

test('a lapsed window restarts from now', () => {
  const reduction = reduceMoolreEvent(
    makeContext({
      event: paymentSucceededEvent(),
      order: makeOrder(),
      entitlement: makeEntitlement({valid_to: '2026-03-01T00:00:00.000Z'}),
    }),
  );

  assertEqual(reduction.entitlementPatch?.valid_to, '2026-12-15T12:00:00.000Z');
});

test('a revoked entitlement is reactivated with a fresh valid_from', () => {
  const reduction = reduceMoolreEvent(
    makeContext({
      event: paymentSucceededEvent(),
      order: makeOrder(),
      entitlement: makeEntitlement({status: 'revoked'}),
    }),
  );

  assertEqual(reduction.entitlementPatch?.status, 'active');
  assertEqual(reduction.entitlementPatch?.valid_from, '2026-06-15T12:00:00.000Z');
  assertEqual(reduction.entitlementPatch?.valid_to, '2026-12-15T12:00:00.000Z');
});

test('payment.failed marks pending order failed without touching active entitlement', () => {
  const event: ProviderEvent = {
    type: 'payment.failed',
    data: {externalref: 'st_abc123def456', txstatus: 2},
  };
  const reduction = reduceMoolreEvent(
    makeContext({event, order: makeOrder(), entitlement: makeEntitlement()}),
  );

  assertEqual(reduction.outcome, 'applied');
  assertEqual(reduction.orderAction, 'update');
  assertEqual(reduction.orderPatch?.status, 'failed');
  assertEqual(reduction.entitlementAction, 'none');
});

test('payment.failed never downgrades an already-paid order', () => {
  const event: ProviderEvent = {
    type: 'payment.failed',
    data: {externalref: 'st_abc123def456', txstatus: 2},
  };
  const reduction = reduceMoolreEvent(
    makeContext({event, order: makeOrder({status: 'paid', paid_at: '2026-06-15T12:05:00.000Z'})}),
  );

  assertEqual(reduction.outcome, 'duplicate');
  assertEqual(reduction.orderAction, 'none');
});

test('informational and unknown event types are ignored (never applied)', () => {
  const pending = reduceMoolreEvent(
    makeContext({event: {type: 'payment.pending', data: {}}, order: makeOrder()}),
  );
  assertEqual(pending.outcome, 'ignored');
  assertEqual(pending.orderAction, 'none');

  const unknown = reduceMoolreEvent(
    makeContext({event: {type: 'some.future.event', data: {}}, order: makeOrder()}),
  );
  assertEqual(unknown.outcome, 'ignored');
  assertEqual(unknown.orderAction, 'none');
});

// ---------------------------------------------------------------------------
// reducer helpers
// ---------------------------------------------------------------------------

test('addMonthsClamped handles short months (31 Jan -> 28 Feb)', () => {
  assertEqual(addMonthsClamped(new Date('2026-01-31T00:00:00.000Z'), 1).toISOString(), '2026-02-28T00:00:00.000Z');
  assertEqual(addMonthsClamped(new Date('2026-12-31T00:00:00.000Z'), 2).toISOString(), '2027-02-28T00:00:00.000Z');
  assertEqual(addMonthsClamped(new Date('2026-06-15T12:00:00.000Z'), 6).toISOString(), '2026-12-15T12:00:00.000Z');
});

test('extractEventKeys finds Moolre externalref, reference, and email', () => {
  const keys = extractEventKeys({
    type: 'payment.succeeded',
    data: {
      externalref: 'st_abc123def456',
      customer: {email: 'buyer@example.com'},
    },
  });
  assertEqual(keys.orderReference, 'st_abc123def456');
  assertEqual(keys.customerEmail, 'buyer@example.com');
});

test('moolreDedupeKey prefers event_id, then transactionid/externalref, then sha256', () => {
  assertEqual(
    moolreDedupeKey(
      {type: 'payment.succeeded', eventId: 'evt_123', data: {transactionid: '999', externalref: 'st_x'}},
      'feedface',
    ),
    'payment.succeeded:evt_123',
  );
  assertEqual(
    moolreDedupeKey({type: 'payment.succeeded', data: {transactionid: '999', externalref: 'st_x'}}, 'feedface'),
    'payment.succeeded:999',
  );
  assertEqual(
    moolreDedupeKey({type: 'payment.succeeded', data: {externalref: 'st_x'}}, 'feedface'),
    'payment.succeeded:st_x',
  );
  assertEqual(
    moolreDedupeKey({type: 'mystery.event', data: {}}, 'feedface'),
    'mystery.event:sha256:feedface',
  );
});

test('mapSubscriptionStatus maps known values and defaults safely', () => {
  assertEqual(mapSubscriptionStatus('attention'), 'attention');
  assertEqual(mapSubscriptionStatus('cancelled'), 'cancelled');
  assertEqual(mapSubscriptionStatus('something_new'), 'active');
  assertEqual(mapSubscriptionStatus(undefined), 'active');
});

// ---------------------------------------------------------------------------
// download entitlement decisions
// ---------------------------------------------------------------------------

const WINDOW: EntitlementRow = {
  product_code: 'samtill-pos',
  status: 'active',
  valid_from: '2026-01-01T00:00:00.000Z',
  valid_to: '2026-12-31T00:00:00.000Z',
};

test('active window grants download access', () => {
  const decision = evaluateDownloadAccess([WINDOW], {now: NOW});
  assertEqual(decision.allowed, true);
  assertEqual(decision.reason, 'granted');
  assertEqual(decision.validTo, WINDOW.valid_to);
});

test('expired window denies with reason "expired"', () => {
  const decision = evaluateDownloadAccess([WINDOW], {now: new Date('2027-01-01T00:00:00.000Z')});
  assertEqual(decision.allowed, false);
  assertEqual(decision.reason, 'expired');
});

test('future window denies with reason "not_yet_active"', () => {
  const decision = evaluateDownloadAccess([WINDOW], {now: new Date('2025-06-01T00:00:00.000Z')});
  assertEqual(decision.allowed, false);
  assertEqual(decision.reason, 'not_yet_active');
});

test('no rows denies with reason "no_entitlement"', () => {
  const decision = evaluateDownloadAccess([], {now: NOW});
  assertEqual(decision.allowed, false);
  assertEqual(decision.reason, 'no_entitlement');
});

test('rows for another product deny with reason "wrong_product"', () => {
  const decision = evaluateDownloadAccess([{...WINDOW, product_code: 'other-app'}], {now: NOW});
  assertEqual(decision.allowed, false);
  assertEqual(decision.reason, 'wrong_product');
});

test('revoked/expired status denies even inside a date window', () => {
  const decision = evaluateDownloadAccess([{...WINDOW, status: 'revoked'}], {now: NOW});
  assertEqual(decision.allowed, false);
  assertEqual(decision.reason, 'inactive_status');
});

test('corrupt dates fail closed', () => {
  const decision = evaluateDownloadAccess([{...WINDOW, valid_to: 'not-a-date'}], {now: NOW});
  assertEqual(decision.allowed, false);
  assertEqual(decision.reason, 'inactive_status');
});

test('the widest remaining window wins when several rows exist', () => {
  const lapsed: EntitlementRow = {...WINDOW, valid_to: '2026-03-01T00:00:00.000Z'};
  const decision = evaluateDownloadAccess([lapsed, WINDOW], {now: NOW});
  assertEqual(decision.allowed, true);
  assertEqual(decision.validTo, WINDOW.valid_to);
});

test('deny reasons map to audit result values', () => {
  assertEqual(toDownloadEventResult({allowed: true, reason: 'granted'}), 'granted');
  assertEqual(toDownloadEventResult({allowed: false, reason: 'no_entitlement'}), 'denied_no_entitlement');
  assertEqual(toDownloadEventResult({allowed: false, reason: 'expired'}), 'denied_expired');
  assertEqual(toDownloadEventResult({allowed: false, reason: 'inactive_status'}), 'denied_inactive');
});

// ---------------------------------------------------------------------------
// plan resolution (client-price rejection)
// ---------------------------------------------------------------------------

const PLANS: PlanRow[] = [
  {
    code: 'samtill-6m',
    name: '6-Month Subscription',
    amount_minor: 50000,
    currency: 'GHS',
    interval_months: 6,
    entitlement_product: 'samtill-pos',
    active: true,
  },
  {
    code: 'starter',
    name: 'Starter',
    amount_minor: 49900,
    currency: 'GHS',
    interval_months: 6,
    entitlement_product: 'samtill-pos',
    active: true,
  },
  {
    code: 'hidden',
    name: 'Hidden',
    amount_minor: 1,
    currency: 'GHS',
    interval_months: 1,
    entitlement_product: 'samtill-pos',
    active: false,
  },
];

test('checkout resolves price from the server row, not the client', () => {
  const resolution = resolveCheckoutPlan(PLANS, {planCode: 'samtill-6m'});
  assert(resolution.ok, 'expected resolution to succeed');
  assertEqual(resolution.plan.amount_minor, 50000);
  assertEqual(resolution.plan.currency, 'GHS');
  assertEqual(resolution.plan.interval_months, 6);
});

test('any client-supplied price field is rejected outright', () => {
  for (const body of [
    {planCode: 'starter', amount: 1},
    {planCode: 'starter', price: 0},
    {planCode: 'starter', amountMinor: 5},
    {planCode: 'starter', currency: 'USD'},
    {planCode: 'starter', intervalMonths: 99},
  ]) {
    const resolution = resolveCheckoutPlan(PLANS, body);
    assert(!resolution.ok, `body ${JSON.stringify(body)} must be rejected`);
    if (!resolution.ok) assertEqual(resolution.error, 'client_price_not_allowed');
  }
});

test('unknown and inactive plans are rejected', () => {
  const unknown = resolveCheckoutPlan(PLANS, {planCode: 'does-not-exist'});
  assert(!unknown.ok && unknown.error === 'plan_not_found');

  const inactive = resolveCheckoutPlan(PLANS, {planCode: 'hidden'});
  assert(!inactive.ok && inactive.error === 'plan_inactive');
});

test('missing plan code and non-object bodies are rejected', () => {
  const missing = resolveCheckoutPlan(PLANS, {});
  assert(!missing.ok && missing.error === 'plan_required');

  for (const body of ['string', 42, [], null]) {
    const resolution = resolveCheckoutPlan(PLANS, body);
    assert(!resolution.ok && resolution.error === 'invalid_request', `body ${JSON.stringify(body)} must be invalid`);
  }
});

test('toPublicPlan exposes only safe camelCase fields', () => {
  const publicPlan = toPublicPlan(PLANS[0]);
  assertEqual(publicPlan, {
    code: 'samtill-6m',
    name: '6-Month Subscription',
    amountMinor: 50000,
    currency: 'GHS',
    intervalMonths: 6,
  });
});

// ---------------------------------------------------------------------------
// rate limiting
// ---------------------------------------------------------------------------

test('rate limiter allows up to the limit then blocks with retry-after', () => {
  const buckets: RateLimitBuckets = new Map();
  const rule = {limit: 3, windowMs: 60_000};

  const first = checkRateLimit(buckets, 'ip:1.2.3.4', rule, 1_000);
  const second = checkRateLimit(buckets, 'ip:1.2.3.4', rule, 2_000);
  const third = checkRateLimit(buckets, 'ip:1.2.3.4', rule, 3_000);
  const fourth = checkRateLimit(buckets, 'ip:1.2.3.4', rule, 4_000);

  assertEqual([first.allowed, first.remaining], [true, 2]);
  assertEqual([second.allowed, second.remaining], [true, 1]);
  assertEqual([third.allowed, third.remaining], [true, 0]);
  assertEqual(fourth.allowed, false);
  assertEqual(fourth.retryAfterSeconds, 57);
});

test('rate limit window resets after expiry', () => {
  const buckets: RateLimitBuckets = new Map();
  const rule = {limit: 1, windowMs: 1_000};

  assertEqual(checkRateLimit(buckets, 'k', rule, 0).allowed, true);
  assertEqual(checkRateLimit(buckets, 'k', rule, 500).allowed, false);
  assertEqual(checkRateLimit(buckets, 'k', rule, 1_001).allowed, true);
});

test('rate limit keys are independent', () => {
  const buckets: RateLimitBuckets = new Map();
  const rule = {limit: 1, windowMs: 1_000};

  assertEqual(checkRateLimit(buckets, 'user-a', rule, 0).allowed, true);
  assertEqual(checkRateLimit(buckets, 'user-b', rule, 0).allowed, true);
  assertEqual(checkRateLimit(buckets, 'user-a', rule, 1).allowed, false);
});
