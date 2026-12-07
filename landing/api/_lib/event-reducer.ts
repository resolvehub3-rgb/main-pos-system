/**
 * Pure reduction of provider (Moolre) events into local state transitions.
 *
 * Why a pure function: this is the logic that grants or extends access to
 * paid software, so it must be deterministic and unit-testable without a
 * database or network. The orchestration (dedupe, loading rows, writing
 * patches) lives in apply-reduction.ts; everything here only *decides*.
 *
 * IDEMPOTENCY MODEL (two independent guards):
 *   1. `webhook_events.dedupe_key` is UNIQUE — a provider event is claimed
 *      exactly once (see apply-reduction.ts),
 *   2. an order is `pending -> paid` exactly once: the state transition
 *      itself refuses to re-apply when the order is already `paid`
 *      (outcome `duplicate`). This also stops a webhook and a manual
 *      /api/verify from double-extending an entitlement, because they use
 *      different dedupe keys but the same order.
 *
 * ACCESS MODEL:
 *   - SamTill POS uses a single upfront GH₵500.00 payment for 6 calendar months
 *     of access via Moolre (Mobile Money & Card). Renewals are a new order +
 *     verified payment that EXTENDS the current entitlement (stacked onto
 *     valid_to — never a gap, never a shortening),
 *   - Cancellation/failure events never shorten active paid access.
 */

export type IsoString = string;
export type SubscriptionStatus = 'active' | 'attention' | 'non_renewing' | 'cancelled' | 'completed';

export interface OrderState {
  id: string;
  reference: string;
  user_id: string;
  plan_code: string;
  amount_minor: number;
  currency: string;
  status: 'pending' | 'paid' | 'failed' | 'refunded';
  paid_at: IsoString | null;
  moolre_transaction_id?: string | null;
}

export interface EntitlementState {
  id: string;
  user_id: string;
  product_code: string;
  plan_code: string | null;
  source_order_id: string | null;
  status: 'active' | 'expired' | 'revoked';
  valid_from: IsoString;
  valid_to: IsoString;
}

export interface SubscriptionState {
  id: string;
  user_id: string;
  plan_code: string;
  paystack_subscription_code: string | null;
  status: SubscriptionStatus;
  auto_renew: boolean;
  current_period_start: IsoString | null;
  current_period_end: IsoString | null;
  cancel_at_period_end: boolean;
  cancelled_at: IsoString | null;
}

export interface PlanState {
  code: string;
  interval_months: number;
  entitlement_product: string;
}

export interface ProfileState {
  id: string;
}

export interface ProviderEvent {
  type: string;
  eventId?: string;
  data: Record<string, unknown>;
}

export interface ReduceContext {
  event: ProviderEvent;
  order: OrderState | null;
  entitlement: EntitlementState | null;
  subscription: SubscriptionState | null;
  profile: ProfileState | null;
  plan: PlanState | null;
  now: Date;
}

export type ReductionOutcome = 'applied' | 'duplicate' | 'ignored' | 'needs_attention';

export interface Reduction {
  outcome: ReductionOutcome;
  orderAction: 'none' | 'update';
  orderPatch: Partial<OrderState> | null;
  entitlementAction: 'none' | 'create' | 'update';
  entitlementPatch: Partial<EntitlementState> | null;
  subscriptionAction: 'none' | 'create' | 'update';
  subscriptionPatch: Partial<SubscriptionState> | null;
  notes: string[];
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function base(outcome: ReductionOutcome, notes: string[] = []): Reduction {
  return {
    outcome,
    orderAction: 'none',
    orderPatch: null,
    entitlementAction: 'none',
    entitlementPatch: null,
    subscriptionAction: 'none',
    subscriptionPatch: null,
    notes,
  };
}

/**
 * Add calendar months with day clamping (31 Jan + 1 month = 28/29 Feb),
 * so entitlement windows never silently overshoot into the next month.
 */
export function addMonthsClamped(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const dayOfMonth = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const daysInTargetMonth = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(dayOfMonth, daysInTargetMonth));
  return result;
}

/** When a new paid period starts: stacked after an active window, else now. */
function periodStartMs(entitlement: EntitlementState | null, now: Date): number {
  const nowMs = now.getTime();
  if (!entitlement || entitlement.status !== 'active') return nowMs;
  const currentTo = Date.parse(entitlement.valid_to);
  if (Number.isNaN(currentTo)) return nowMs;
  return Math.max(nowMs, currentTo);
}

/** Extract the identifiers a handler needs in order to load state. */
export interface EventKeys {
  orderReference: string | null;
  subscriptionCode: string | null;
  customerEmail: string | null;
}

export function extractEventKeys(event: ProviderEvent): EventKeys {
  const data = event.data ?? {};

  let orderReference: string | null =
    typeof data.reference === 'string' && data.reference.trim().length > 0
      ? data.reference.trim()
      : typeof data.externalref === 'string' && data.externalref.trim().length > 0
        ? data.externalref.trim()
        : null;

  if (orderReference === null && typeof data.transaction === 'object' && data.transaction !== null) {
    const nested = (data.transaction as Record<string, unknown>).reference;
    if (typeof nested === 'string' && nested.trim().length > 0) {
      orderReference = nested.trim();
    }
  }

  let subscriptionCode: string | null = null;
  const subscription = data.subscription;
  if (typeof subscription === 'object' && subscription !== null) {
    const code = (subscription as Record<string, unknown>).subscription_code;
    if (typeof code === 'string') subscriptionCode = code;
  }
  if (subscriptionCode === null && typeof data.subscription_code === 'string') {
    subscriptionCode = data.subscription_code;
  }
  if (subscriptionCode === null) {
    const metadata = data.metadata;
    if (typeof metadata === 'object' && metadata !== null) {
      const code = (metadata as Record<string, unknown>).subscription_code;
      if (typeof code === 'string') subscriptionCode = code;
    }
  }

  let customerEmail: string | null = null;
  const customer = data.customer;
  if (typeof customer === 'object' && customer !== null) {
    const email = (customer as Record<string, unknown>).email;
    if (typeof email === 'string') customerEmail = email;
  }
  if (customerEmail === null && typeof data.email === 'string') customerEmail = data.email;

  return {orderReference, subscriptionCode, customerEmail};
}

/**
 * Build the deduplication key for a Moolre webhook delivery.
 * Prefers Moolre's top-level `event_id` (`evt_...`), then transaction id or
 * externalref; falls back to a SHA-256 hash of the raw body.
 */
export function moolreDedupeKey(event: ProviderEvent, rawBodySha256: string): string {
  const data = event.data ?? {};
  const candidate =
    event.eventId ??
    data.event_id ??
    data.transactionid ??
    data.id ??
    data.externalref ??
    data.reference;

  if (candidate !== undefined && candidate !== null) {
    const asString = String(candidate).trim();
    if (asString.length > 0 && asString.length <= 120) {
      return `${event.type}:${asString}`;
    }
  }
  return `${event.type}:sha256:${rawBodySha256}`;
}

/** Map a subscription status onto our enum (unknown -> active). */
export function mapSubscriptionStatus(value: unknown): SubscriptionStatus {
  switch (value) {
    case 'active':
    case 'attention':
    case 'non_renewing':
    case 'cancelled':
    case 'completed':
      return value;
    default:
      return 'active';
  }
}

// ---------------------------------------------------------------------------
// per-event reducers
// ---------------------------------------------------------------------------

function reducePaymentSuccess(context: ReduceContext): Reduction {
  const {event, order, entitlement, plan, now} = context;
  const data = event.data ?? {};

  if (!order) {
    return base('needs_attention', ['payment_succeeded_without_matching_order']);
  }
  if (order.status === 'paid') {
    return base('duplicate', ['order_already_paid']);
  }

  // Integrity checks against the provider's copy of what was paid (minor units).
  if (typeof data.amount !== 'number' || !Number.isInteger(data.amount) || data.amount !== order.amount_minor) {
    return base('needs_attention', [
      `amount_mismatch_expected_${order.amount_minor}_got_${String(data.amount)}`,
    ]);
  }
  if (typeof data.currency !== 'string' || data.currency.toUpperCase() !== order.currency.toUpperCase()) {
    return base('needs_attention', [
      `currency_mismatch_expected_${order.currency}_got_${String(data.currency)}`,
    ]);
  }

  const reduction = base('applied');
  const paidAt = typeof data.paid_at === 'string' ? data.paid_at : now.toISOString();
  const rawTxId = data.transactionid ?? data.id;
  const transactionId =
    rawTxId !== undefined && rawTxId !== null && String(rawTxId).trim().length > 0
      ? String(rawTxId).trim()
      : null;

  reduction.orderAction = 'update';
  reduction.orderPatch = {status: 'paid', paid_at: paidAt};
  if (transactionId !== null) {
    reduction.orderPatch.moolre_transaction_id = transactionId;
  }

  if (!plan) {
    reduction.notes.push('plan_missing_entitlement_not_extended');
  } else {
    const startMs = periodStartMs(entitlement, now);
    const endMs = addMonthsClamped(new Date(startMs), plan.interval_months).toISOString();
    const startIso = new Date(startMs).toISOString();

    if (entitlement) {
      reduction.entitlementAction = 'update';
      reduction.entitlementPatch = {
        status: 'active',
        valid_to: endMs,
        plan_code: plan.code,
        source_order_id: order.id,
      };
      if (entitlement.status !== 'active') {
        reduction.entitlementPatch.valid_from = startIso;
      }
      reduction.notes.push('entitlement_extended');
    } else {
      reduction.entitlementAction = 'create';
      reduction.entitlementPatch = {
        user_id: order.user_id,
        product_code: plan.entitlement_product,
        plan_code: plan.code,
        source_order_id: order.id,
        status: 'active',
        valid_from: startIso,
        valid_to: endMs,
      };
      reduction.notes.push('entitlement_created');
    }
  }

  return reduction;
}

function reducePaymentFailed(context: ReduceContext): Reduction {
  const {order} = context;
  if (!order) {
    return base('ignored', ['payment_failed_without_matching_order']);
  }
  if (order.status === 'paid') {
    // Never downgrade an already-paid order.
    return base('duplicate', ['order_already_paid']);
  }
  if (order.status === 'failed') {
    return base('duplicate', ['order_already_failed']);
  }
  const reduction = base('applied', ['order_marked_failed']);
  reduction.orderAction = 'update';
  reduction.orderPatch = {status: 'failed'};
  return reduction;
}

function ignored(type: string, note: string): Reduction {
  return base('ignored', [note, `event_${type}`]);
}

// ---------------------------------------------------------------------------
// entry point
// ---------------------------------------------------------------------------

const INFORMATIONAL_EVENTS = new Set([
  'payment.pending',
  'payment.initiated',
  'payment.expired',
]);

/**
 * Decide the local effect of one Moolre provider event.
 * Unknown or informational event types are recorded and safely ignored.
 */
export function reduceMoolreEvent(context: ReduceContext): Reduction {
  const {type} = context.event;
  switch (type) {
    case 'payment.succeeded':
    case 'charge.success':
      return reducePaymentSuccess(context);
    case 'payment.failed':
      return reducePaymentFailed(context);
    default:
      if (INFORMATIONAL_EVENTS.has(type)) return ignored(type, 'informational_event');
      return ignored(type, 'unhandled_event_type');
  }
}
