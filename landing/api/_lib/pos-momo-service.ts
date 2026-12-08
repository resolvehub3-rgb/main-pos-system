/**
 * Server-side Mobile Money STK Push & Webhook Reconciliation for SamTill POS.
 *
 * SECURITY INVARIANTS:
 *  - Per-shop Moolre API keys & webhook secrets live exclusively on the server
 *    (`pos_momo_settings` + env fallback) and are never returned to browsers.
 *  - Every cashier/owner endpoint verifies the Supabase Auth session and
 *    authoritative `tenant_memberships` / `profiles` row via `authorizeTenantAccess`.
 *  - `pos_momo_transactions` rows are written strictly with the service role and
 *    transition from `pending`/`otp_required` -> `paid` atomically with amount
 *    and currency verification.
 */

import {
  GHANA_MOMO_NETWORKS,
  detectGhanaMomoNetwork,
  normalizeGhanaMomoPhone,
  type GhanaMomoChannel,
} from '../../../src/lib/ghanaMomo.ts';
import type {Bytes} from './codec.ts';
import type {CommerceConfig} from './env.ts';
import {
  initiateMomoPayment,
  majorToMinor,
  MoolreError,
  verifyTransaction,
  type MoolreCredentials,
} from './moolre-client.ts';
import {verifyMoolreSignature} from './moolre-signature.ts';
import {BackendError, insertRow, selectRows, updateRows} from './supabase.ts';

export interface PosMomoSettingsRow {
  id: string;
  tenant_id: string;
  enabled: boolean;
  use_platform_fallback: boolean;
  moolre_api_user: string;
  moolre_api_key: string;
  moolre_account_number: string;
  moolre_webhook_secret: string;
  created_at?: string;
  updated_at?: string;
}

export interface PosMomoSettingsSafe {
  tenantId: string;
  enabled: boolean;
  usePlatformFallback: boolean;
  moolreApiUser: string;
  moolreAccountNumberMasked: string;
  hasCustomCredentials: boolean;
  hasApiKey: boolean;
  hasWebhookSecret: boolean;
  platformConfigured: boolean;
  mode: 'sandbox' | 'live';
  webhookUrl: string;
}

export type PosMomoTxStatus = 'otp_required' | 'pending' | 'paid' | 'failed' | 'cancelled';

export interface PosMomoTransactionRow {
  id: string;
  tenant_id: string;
  cashier_id: string;
  shift_id: string | null;
  reference: string;
  amount_minor: number;
  currency: string;
  customer_phone: string;
  network_channel: GhanaMomoChannel;
  network_label: string;
  status: PosMomoTxStatus;
  provider: string;
  provider_transaction_id: string | null;
  provider_code: string | null;
  provider_message: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

const VALID_CHANNELS = new Set<GhanaMomoChannel>(['MTN', 'TELECEL', 'AT']);
const REF_RE = /^[A-Za-z0-9._-]{4,80}$/;

function eq(value: string): string {
  return encodeURIComponent(value);
}

function maskAccountNumber(raw: string): string {
  const clean = raw.trim();
  if (!clean) return '';
  if (clean.length <= 4) return '****';
  return `${'*'.repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
}

function asDbConfig(base: CommerceConfig): CommerceConfig {
  return {
    ...base,
    tablePrefix: '',
  };
}

function hasPlatformMoolreConfig(cfg: CommerceConfig): boolean {
  return Boolean(cfg.moolreApiUser && cfg.moolreApiKey && cfg.moolreAccountNumber);
}

async function fetchSettingsRow(
  cfg: CommerceConfig,
  tenantId: string,
): Promise<PosMomoSettingsRow | null> {
  const rows = await selectRows<PosMomoSettingsRow>(
    asDbConfig(cfg),
    'pos_momo_settings',
    `tenant_id=eq.${eq(tenantId)}&limit=1`,
  );
  return rows[0] ?? null;
}

export async function getPosMomoSettingsSafe(
  cfg: CommerceConfig,
  tenantId: string,
): Promise<PosMomoSettingsSafe> {
  const row = await fetchSettingsRow(cfg, tenantId);
  const platformConfigured = hasPlatformMoolreConfig(cfg);
  const hasCustomCredentials = Boolean(
    row?.moolre_api_user && row?.moolre_api_key && row?.moolre_account_number,
  );

  return {
    tenantId,
    enabled: row ? row.enabled !== false : true,
    usePlatformFallback: row ? row.use_platform_fallback !== false : true,
    moolreApiUser: row?.moolre_api_user ?? '',
    moolreAccountNumberMasked: row?.moolre_account_number
      ? maskAccountNumber(row.moolre_account_number)
      : '',
    hasCustomCredentials,
    hasApiKey: Boolean(row?.moolre_api_key),
    hasWebhookSecret: Boolean(row?.moolre_webhook_secret),
    platformConfigured,
    mode: cfg.moolreMode,
    webhookUrl: `${cfg.appBaseUrl.replace(/\/+$/, '')}/api/pos/momo/webhook`,
  };
}

export async function upsertPosMomoSettings(
  cfg: CommerceConfig,
  tenantId: string,
  input: {
    enabled?: boolean;
    usePlatformFallback?: boolean;
    moolreApiUser?: string;
    moolreApiKey?: string;
    moolreAccountNumber?: string;
    moolreWebhookSecret?: string;
    clearCustomCredentials?: boolean;
  },
): Promise<PosMomoSettingsSafe> {
  const dbCfg = asDbConfig(cfg);
  const existing = await fetchSettingsRow(cfg, tenantId);

  const nextEnabled = input.enabled !== undefined ? input.enabled : (existing?.enabled ?? true);
  const nextFallback =
    input.usePlatformFallback !== undefined
      ? input.usePlatformFallback
      : (existing?.use_platform_fallback ?? true);

  let nextUser = existing?.moolre_api_user ?? '';
  let nextKey = existing?.moolre_api_key ?? '';
  let nextAcct = existing?.moolre_account_number ?? '';
  let nextSecret = existing?.moolre_webhook_secret ?? '';

  if (input.clearCustomCredentials) {
    nextUser = '';
    nextKey = '';
    nextAcct = '';
    nextSecret = '';
  } else {
    if (typeof input.moolreApiUser === 'string') {
      nextUser = input.moolreApiUser.trim();
    }
    if (typeof input.moolreApiKey === 'string' && input.moolreApiKey.trim() !== '') {
      nextKey = input.moolreApiKey.trim();
    }
    if (typeof input.moolreAccountNumber === 'string' && input.moolreAccountNumber.trim() !== '') {
      const acct = input.moolreAccountNumber.trim();
      if (!/^[A-Za-z0-9_-]{3,40}$/.test(acct)) {
        throw new BackendError('Invalid Moolre account number format.', 400);
      }
      nextAcct = acct;
    }
    if (
      typeof input.moolreWebhookSecret === 'string' &&
      input.moolreWebhookSecret.trim() !== ''
    ) {
      nextSecret = input.moolreWebhookSecret.trim();
    }
  }

  const patch = {
    tenant_id: tenantId,
    enabled: nextEnabled,
    use_platform_fallback: nextFallback,
    moolre_api_user: nextUser,
    moolre_api_key: nextKey,
    moolre_account_number: nextAcct,
    moolre_webhook_secret: nextSecret,
  };

  if (existing) {
    await updateRows(dbCfg, 'pos_momo_settings', `tenant_id=eq.${eq(tenantId)}`, patch);
  } else {
    await insertRow(dbCfg, 'pos_momo_settings', patch);
  }

  return getPosMomoSettingsSafe(cfg, tenantId);
}

export async function resolveShopMoolreCredentials(
  cfg: CommerceConfig,
  tenantId: string,
): Promise<{
  creds: MoolreCredentials;
  webhookSecret?: string;
  source: 'shop' | 'platform';
}> {
  let settings: PosMomoSettingsRow | null = null;
  try {
    settings = await fetchSettingsRow(cfg, tenantId);
  } catch (err) {
    // Allow graceful fallback if migration hasn't created pos_momo_settings yet
    // when platform Moolre config is available.
    if (!(err instanceof BackendError && err.status === 404)) {
      throw err;
    }
  }

  if (settings && settings.enabled === false) {
    throw new BackendError(
      'Direct Mobile Money STK Push is turned off for this shop. Enable it in Shop Settings.',
      403,
    );
  }

  if (
    settings &&
    settings.moolre_api_user.trim() &&
    settings.moolre_api_key.trim() &&
    settings.moolre_account_number.trim()
  ) {
    return {
      source: 'shop',
      creds: {
        moolreApiUrl: cfg.moolreApiUrl,
        moolreApiUser: settings.moolre_api_user.trim(),
        moolreApiKey: settings.moolre_api_key.trim(),
        moolreAccountNumber: settings.moolre_account_number.trim(),
      },
      webhookSecret: settings.moolre_webhook_secret.trim() || cfg.moolreWebhookSecret,
    };
  }

  const allowFallback = settings ? settings.use_platform_fallback !== false : true;
  if (allowFallback && hasPlatformMoolreConfig(cfg)) {
    return {
      source: 'platform',
      creds: {
        moolreApiUrl: cfg.moolreApiUrl,
        moolreApiUser: cfg.moolreApiUser,
        moolreApiKey: cfg.moolreApiKey,
        moolreAccountNumber: cfg.moolreAccountNumber,
      },
      webhookSecret: cfg.moolreWebhookSecret,
    };
  }

  throw new BackendError(
    'Moolre Mobile Money credentials are not configured yet. Ask the shop owner to add their Moolre account in Shop Settings.',
    503,
  );
}

function generatePosReference(): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `SM-${ts}-${rand}`;
}

export interface InitiatePosMomoInput {
  tenantId: string;
  cashierId: string;
  shiftId?: string | null;
  shopName?: string;
  customerPhone: string;
  amountMinor: number;
  channel?: GhanaMomoChannel;
  reference?: string;
  otpCode?: string;
  sessionId?: string;
}

export async function initiatePosMomoPrompt(
  cfg: CommerceConfig,
  input: InitiatePosMomoInput,
): Promise<PosMomoTransactionRow> {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new BackendError('Sale amount must be greater than zero.', 400);
  }

  const phoneCheck = normalizeGhanaMomoPhone(input.customerPhone);
  if (!phoneCheck.ok) {
    throw new BackendError(phoneCheck.error, 400);
  }

  let resolvedChannel: GhanaMomoChannel | undefined = input.channel;
  if (resolvedChannel !== undefined && !VALID_CHANNELS.has(resolvedChannel)) {
    throw new BackendError('Unsupported Mobile Money network.', 400);
  }
  if (!resolvedChannel) {
    resolvedChannel =
      phoneCheck.detectedNetwork?.channel ??
      detectGhanaMomoNetwork(phoneCheck.local10)?.channel;
  }
  if (!resolvedChannel) {
    throw new BackendError(
      'Could not detect Mobile Money network from this number. Select MTN, Telecel, or AT.',
      400,
    );
  }

  const networkInfo = GHANA_MOMO_NETWORKS[resolvedChannel];
  const {creds} = await resolveShopMoolreCredentials(cfg, input.tenantId);
  const dbCfg = asDbConfig(cfg);

  let reference = input.reference?.trim() || generatePosReference();
  if (!REF_RE.test(reference)) {
    throw new BackendError('Invalid transaction reference format.', 400);
  }

  // When continuing an OTP step (TP14), reuse the existing pending row.
  let txRow: PosMomoTransactionRow | null = null;
  if (input.reference && input.otpCode) {
    const existing = await selectRows<PosMomoTransactionRow>(
      dbCfg,
      'pos_momo_transactions',
      `reference=eq.${eq(reference)}&tenant_id=eq.${eq(input.tenantId)}&limit=1`,
    );
    txRow = existing[0] ?? null;
    if (!txRow) {
      throw new BackendError('Original MoMo prompt session was not found.', 404);
    }
    if (txRow.status === 'paid') {
      return txRow;
    }
  } else {
    const inserted = await insertRow<PosMomoTransactionRow>(
      dbCfg,
      'pos_momo_transactions',
      {
        tenant_id: input.tenantId,
        cashier_id: input.cashierId,
        shift_id: input.shiftId ?? null,
        reference,
        amount_minor: input.amountMinor,
        currency: 'GHS',
        customer_phone: phoneCheck.local10,
        network_channel: resolvedChannel,
        network_label: networkInfo.label,
        status: 'pending',
        provider: 'moolre',
      },
    );
    txRow = inserted[0] ?? null;
    if (!txRow) {
      throw new BackendError('Could not initialize MoMo transaction record.', 500);
    }
  }

  try {
    const promptResult = await initiateMomoPayment(creds, {
      channel: resolvedChannel,
      payerLocal10: phoneCheck.local10,
      amountMinor: txRow.amount_minor,
      currency: txRow.currency,
      externalref: txRow.reference,
      description: input.shopName ? `${input.shopName} POS` : 'SamTill POS Purchase',
      otpCode: input.otpCode,
      sessionId: input.sessionId,
    });

    const nextStatus: PosMomoTxStatus =
      promptResult.outcome === 'otp_required' ? 'otp_required' : 'pending';

    const updated = await updateRows<PosMomoTransactionRow>(
      dbCfg,
      'pos_momo_transactions',
      `reference=eq.${eq(txRow.reference)}&status=in.(pending,otp_required)`,
      {
        status: nextStatus,
        provider_code: promptResult.code,
        provider_message: promptResult.message.slice(0, 300),
      },
    );

    return updated[0] ?? {
      ...txRow,
      status: nextStatus,
      provider_code: promptResult.code,
      provider_message: promptResult.message.slice(0, 300),
    };
  } catch (err) {
    const reason =
      err instanceof MoolreError || err instanceof BackendError
        ? err.message
        : 'Could not send MoMo prompt.';
    await updateRows(
      dbCfg,
      'pos_momo_transactions',
      `reference=eq.${eq(txRow.reference)}&status=in.(pending,otp_required)`,
      {
        status: 'failed',
        provider_message: reason.slice(0, 300),
      },
    ).catch(() => undefined);

    throw new BackendError(
      reason,
      err instanceof MoolreError || err instanceof BackendError ? err.status : 502,
    );
  }
}

export async function checkPosMomoStatus(
  cfg: CommerceConfig,
  tenantId: string,
  reference: string,
): Promise<PosMomoTransactionRow> {
  if (!REF_RE.test(reference)) {
    throw new BackendError('Invalid transaction reference.', 400);
  }
  const dbCfg = asDbConfig(cfg);
  const rows = await selectRows<PosMomoTransactionRow>(
    dbCfg,
    'pos_momo_transactions',
    `reference=eq.${eq(reference)}&tenant_id=eq.${eq(tenantId)}&limit=1`,
  );
  const row = rows[0];
  if (!row) {
    throw new BackendError('MoMo transaction not found.', 404);
  }

  // If the webhook already updated this transaction, return immediately.
  if (row.status === 'paid' || row.status === 'failed' || row.status === 'cancelled') {
    return row;
  }

  // Otherwise run an authoritative server check against Moolre in case webhook
  // delivery is lagging or testing locally without a public callback tunnel.
  try {
    const {creds} = await resolveShopMoolreCredentials(cfg, tenantId);
    const verified = await verifyTransaction(creds, reference);

    if (verified.status === 'success') {
      if (verified.amount < row.amount_minor || verified.currency !== row.currency) {
        const failed = await updateRows<PosMomoTransactionRow>(
          dbCfg,
          'pos_momo_transactions',
          `reference=eq.${eq(reference)}&status=in.(pending,otp_required)`,
          {
            status: 'failed',
            provider_message: `Amount or currency mismatch (${verified.currency} ${verified.amount}).`,
          },
        );
        return failed[0] ?? {...row, status: 'failed'};
      }

      const paid = await updateRows<PosMomoTransactionRow>(
        dbCfg,
        'pos_momo_transactions',
        `reference=eq.${eq(reference)}&status=in.(pending,otp_required)`,
        {
          status: 'paid',
          provider_transaction_id: verified.id || reference,
          provider_message: 'Payment confirmed',
          paid_at: verified.paidAt ?? new Date().toISOString(),
        },
      );
      return paid[0] ?? (await selectRows<PosMomoTransactionRow>(
        dbCfg,
        'pos_momo_transactions',
        `reference=eq.${eq(reference)}&tenant_id=eq.${eq(tenantId)}&limit=1`,
      ))[0] ?? row;
    }

    if (verified.status === 'failed') {
      const failed = await updateRows<PosMomoTransactionRow>(
        dbCfg,
        'pos_momo_transactions',
        `reference=eq.${eq(reference)}&status=in.(pending,otp_required)`,
        {
          status: 'failed',
          provider_message: 'Customer declined or MoMo prompt failed.',
        },
      );
      return failed[0] ?? {...row, status: 'failed'};
    }
  } catch (err) {
    // Transient lookup failure while waiting should leave row pending so next poll/webhook succeeds.
    console.warn(`pos-momo: status check warning for ${reference}: ${String(err)}`);
  }

  return row;
}

export async function cancelPosMomoPrompt(
  cfg: CommerceConfig,
  tenantId: string,
  reference: string,
): Promise<PosMomoTransactionRow | null> {
  if (!REF_RE.test(reference)) {
    throw new BackendError('Invalid transaction reference.', 400);
  }
  const dbCfg = asDbConfig(cfg);
  const updated = await updateRows<PosMomoTransactionRow>(
    dbCfg,
    'pos_momo_transactions',
    `reference=eq.${eq(reference)}&tenant_id=eq.${eq(tenantId)}&status=in.(pending,otp_required)`,
    {
      status: 'cancelled',
      provider_message: 'Cancelled by cashier at till.',
    },
  );
  if (updated[0]) return updated[0];
  const existing = await selectRows<PosMomoTransactionRow>(
    dbCfg,
    'pos_momo_transactions',
    `reference=eq.${eq(reference)}&tenant_id=eq.${eq(tenantId)}&limit=1`,
  );
  return existing[0] ?? null;
}

export interface PosMomoWebhookOutcome {
  matchedPosTx: boolean;
  status: number;
  body: Record<string, unknown>;
}

/**
 * Process a signed Moolre webhook event if its `externalref` / `reference`
 * belongs to a POS MoMo checkout (`pos_momo_transactions`).
 *
 * Returns `{ matchedPosTx: false }` when the reference is not a POS checkout
 * so the shared `/api/webhooks/moolre` route can fall through to subscription
 * billing orders cleanly.
 */
export async function tryHandlePosMomoWebhook(
  cfg: CommerceConfig,
  options: {
    rawBytes: Bytes;
    signatureHeader: string | null;
    parsed: {
      status?: unknown;
      event?: unknown;
      data?: Record<string, unknown>;
    };
    requirePosMatch?: boolean;
  },
): Promise<PosMomoWebhookOutcome> {
  const data = options.parsed.data ?? {};
  const referenceRaw =
    typeof data.externalref === 'string' && data.externalref.trim()
      ? data.externalref.trim()
      : typeof data.reference === 'string' && data.reference.trim()
        ? data.reference.trim()
        : '';

  if (!referenceRaw || !REF_RE.test(referenceRaw)) {
    return {
      matchedPosTx: false,
      status: 400,
      body: {error: 'invalid_payload', message: 'Missing transaction reference.'},
    };
  }

  const dbCfg = asDbConfig(cfg);
  const rows = await selectRows<PosMomoTransactionRow>(
    dbCfg,
    'pos_momo_transactions',
    `reference=eq.${eq(referenceRaw)}&limit=1`,
  );
  const txRow = rows[0];
  if (!txRow) {
    return {
      matchedPosTx: false,
      status: 200,
      body: {received: true, outcome: 'ignored'},
    };
  }

  // Verify HMAC signature against the shop's webhook secret (or platform secret).
  const settings = await fetchSettingsRow(cfg, txRow.tenant_id).catch(() => null);
  const webhookSecret =
    settings?.moolre_webhook_secret?.trim() || cfg.moolreWebhookSecret || '';
  if (!webhookSecret) {
    return {
      matchedPosTx: true,
      status: 503,
      body: {error: 'not_configured', message: 'MOOLRE_WEBHOOK_SECRET is not configured.'},
    };
  }

  const sigValid = await verifyMoolreSignature(
    options.rawBytes,
    options.signatureHeader,
    webhookSecret,
  );
  if (!sigValid) {
    return {
      matchedPosTx: true,
      status: 401,
      body: {error: 'invalid_signature', message: 'Signature verification failed.'},
    };
  }

  if (txRow.status === 'paid') {
    return {
      matchedPosTx: true,
      status: 200,
      body: {received: true, outcome: 'duplicate', reference: txRow.reference},
    };
  }

  const rawTxStatus =
    typeof data.txstatus === 'string' ? Number.parseInt(data.txstatus, 10) : data.txstatus;
  const eventStr = typeof options.parsed.event === 'string' ? options.parsed.event.trim() : '';
  const isSuccess =
    rawTxStatus === 1 || (eventStr === 'payment.succeeded' && rawTxStatus === undefined);
  const isFailed = rawTxStatus === 2 || eventStr === 'payment.failed';

  if (isSuccess) {
    const amountMinor = majorToMinor(data.amount);
    const currency =
      typeof data.currency === 'string' && data.currency.trim()
        ? data.currency.trim().toUpperCase()
        : 'GHS';

    if (amountMinor === null || amountMinor < txRow.amount_minor || currency !== txRow.currency) {
      await updateRows(
        dbCfg,
        'pos_momo_transactions',
        `reference=eq.${eq(txRow.reference)}&status=in.(pending,otp_required)`,
        {
          status: 'failed',
          provider_message: 'Webhook amount or currency mismatch.',
        },
      );
      return {
        matchedPosTx: true,
        status: 200,
        body: {received: true, outcome: 'needs_attention', reference: txRow.reference},
      };
    }

    const providerTxId =
      data.transactionid !== undefined && data.transactionid !== null
        ? String(data.transactionid)
        : typeof data.id === 'string' || typeof data.id === 'number'
          ? String(data.id)
          : txRow.reference;

    await updateRows(
      dbCfg,
      'pos_momo_transactions',
      `reference=eq.${eq(txRow.reference)}&status=in.(pending,otp_required)`,
      {
        status: 'paid',
        provider_transaction_id: providerTxId,
        provider_message: 'Payment confirmed via MoMo webhook',
        paid_at:
          typeof data.ts === 'string' && data.ts.trim()
            ? new Date(data.ts).toISOString()
            : new Date().toISOString(),
      },
    );

    return {
      matchedPosTx: true,
      status: 200,
      body: {received: true, outcome: 'applied', reference: txRow.reference},
    };
  }

  if (isFailed) {
    await updateRows(
      dbCfg,
      'pos_momo_transactions',
      `reference=eq.${eq(txRow.reference)}&status=in.(pending,otp_required)`,
      {
        status: 'failed',
        provider_message: 'Customer declined or MoMo payment failed.',
      },
    );
    return {
      matchedPosTx: true,
      status: 200,
      body: {received: true, outcome: 'failed', reference: txRow.reference},
    };
  }

  return {
    matchedPosTx: true,
    status: 200,
    body: {received: true, outcome: 'pending', reference: txRow.reference},
  };
}
