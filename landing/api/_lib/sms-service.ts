/**
 * Server-side Automated SMS Financial Reporting Engine (SasuSync + Supabase).
 *
 * SECURITY & CORRECTNESS INVARIANTS:
 *  - Every financial figure is computed directly from real database records
 *    (`tenants`, `cash_register_shifts`, `sales`, `expenses`, `cash_movements`,
 *    `products`). Never generates mock or fallback financial data.
 *  - Idempotency is enforced at two layers:
 *    1) Postgres unique partial index on `sms_report_logs(tenant_id, report_type, period_key)`
 *    2) SasuSync `Idempotency-Key` header per logical report & SMS part.
 *  - Retries are bounded (max 3 retries with exponential backoff) and never
 *    re-attempted for permanent 4xx rejections (400/401/402/403/404/422).
 */

import type {CommerceConfig} from './env.ts';
import type {SmsBaseConfig, SmsDispatchConfig} from './sms-env.ts';
import {
  fetchSasuSyncTaskStatus,
  sendSasuSyncReportSms,
  verifySasuSyncWebhookSignature,
  type FetchLike,
} from './sasusync-client.ts';
import {BackendError, insertRow, selectRows, updateRows} from './supabase.ts';
import {
  calculateDailySummaryReport,
  calculateMonthlySummaryReport,
  calculateShiftClosingReport,
  DEFAULT_BUSINESS_TIMEZONE,
  DEFAULT_DAILY_REPORT_TIME,
  formatDailySummarySms,
  formatMonthlySummarySms,
  formatShiftClosingSms,
  formatTestSms,
  getDayUtcWindow,
  getLocalTimeParts,
  getMonthUtcWindow,
  getPreviousDayKey,
  getPreviousMonthKey,
  isValidDailyReportTime,
  isValidTimeZone,
  normalizeGhanaPhone,
  resolveTimeZone,
  splitSmsMessage,
} from '../../../src/lib/smsReporting.ts';
import type {
  CashMovement,
  CashRegisterShift,
  Expense,
  Product,
  Sale,
  SaleItem,
  SmsDeliveryStatus,
  SmsReportingSettings,
  SmsReportLog,
  SmsReportType,
} from '../../../src/types/index.ts';

export const MAX_SMS_RETRIES = 3;
const RETRY_DELAYS_MINUTES = [2, 10, 30];

function asDbCfg(cfg: SmsBaseConfig): CommerceConfig {
  return {
    supabaseUrl: cfg.supabaseUrl,
    supabaseServiceRoleKey: cfg.supabaseServiceRoleKey,
    authJwtSecret: cfg.authJwtSecret,
    tablePrefix: '',
    moolreApiUser: '',
    moolreApiKey: '',
    moolreAccountNumber: '',
    moolreApiUrl: 'https://sandbox.moolre.com',
    moolreMode: 'sandbox',
    appBaseUrl: 'http://localhost:3000',
    installerBucket: 'installers',
    downloadLinkTtlSeconds: 300,
    checkoutEnabled: true,
    publishPrices: true,
    downloadAccessMode: 'entitlement',
  };
}

function asDispatchCfg(cfg: SmsBaseConfig): SmsDispatchConfig {
  if (!cfg.sasusyncApiKey) {
    throw new BackendError('SASUSYNC_API_KEY is not configured on the server.', 503);
  }
  return {
    ...cfg,
    sasusyncApiKey: cfg.sasusyncApiKey,
  };
}

const text = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const optText = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v : undefined;
const num = (v: unknown, fallback = 0): number => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const parsed = Number(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
};

interface ServerTenantRow {
  id: string;
  name: string;
  phone?: string;
  currency: string;
  timezone: string;
  is_active: boolean;
  subscription_status: string;
}

function mapTenant(raw: Record<string, unknown>): ServerTenantRow {
  return {
    id: text(raw.id),
    name: text(raw.name, 'SamTill Shop'),
    phone: optText(raw.phone),
    currency: text(raw.currency, 'GHS') || 'GHS',
    timezone: resolveTimeZone(optText(raw.timezone)),
    is_active: raw.is_active !== false,
    subscription_status: text(raw.subscription_status, 'active'),
  };
}

function resolveTenantOwnerPhone(tenant: ServerTenantRow | null): string {
  if (!tenant?.phone) return '';
  const check = normalizeGhanaPhone(tenant.phone);
  return check.ok ? check.e164 : '';
}

function mapShift(raw: Record<string, unknown>): CashRegisterShift {
  return {
    id: text(raw.id),
    tenant_id: text(raw.tenant_id),
    branch_id: text(raw.branch_id, 'branch-main'),
    register_id: text(raw.register_id, 'reg-01'),
    cashier_id: text(raw.cashier_id),
    cashier_name: text(raw.cashier_name, 'Cashier'),
    opening_cash: num(raw.opening_cash),
    closing_cash: raw.closing_cash === null || raw.closing_cash === undefined ? undefined : num(raw.closing_cash),
    expected_cash: num(raw.expected_cash),
    cash_sales: num(raw.cash_sales),
    start_time: text(raw.start_time),
    end_time: optText(raw.end_time),
    status: text(raw.status) === 'closed' ? 'closed' : 'open',
    notes: optText(raw.notes),
  };
}

function mapSaleItem(value: unknown, saleId: string): SaleItem {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    id: text(raw.id),
    sale_id: saleId,
    product_id: text(raw.product_id),
    product_name: text(raw.product_name),
    barcode: text(raw.barcode),
    unit_price: num(raw.unit_price),
    cost_price: num(raw.cost_price),
    quantity: num(raw.quantity),
    discount_amount: num(raw.discount_amount),
    tax_amount: num(raw.tax_amount),
    total_amount: num(raw.total_amount),
  };
}

const PAYMENT_METHODS = new Set([
  'cash',
  'mobile_money',
  'card',
  'split',
  'bank_transfer',
  'other',
]);
const SALE_STATUSES = new Set(['completed', 'refunded', 'voided']);

function mapSale(raw: Record<string, unknown>): Sale {
  const id = text(raw.id);
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const rawDetails =
    raw.payment_details && typeof raw.payment_details === 'object'
      ? (raw.payment_details as Record<string, unknown>)
      : undefined;

  const payment_details: Sale['payment_details'] | undefined = rawDetails
    ? {
        cash_tendered: rawDetails.cash_tendered !== undefined ? num(rawDetails.cash_tendered) : undefined,
        change_due: rawDetails.change_due !== undefined ? num(rawDetails.change_due) : undefined,
        cash_amount: rawDetails.cash_amount !== undefined ? num(rawDetails.cash_amount) : undefined,
        momo_amount: rawDetails.momo_amount !== undefined ? num(rawDetails.momo_amount) : undefined,
        card_amount: rawDetails.card_amount !== undefined ? num(rawDetails.card_amount) : undefined,
        bank_transfer_amount:
          rawDetails.bank_transfer_amount !== undefined
            ? num(rawDetails.bank_transfer_amount)
            : undefined,
        other_amount: rawDetails.other_amount !== undefined ? num(rawDetails.other_amount) : undefined,
        momo_network: optText(rawDetails.momo_network),
        momo_number: optText(rawDetails.momo_number),
        momo_reference: optText(rawDetails.momo_reference),
        card_reference: optText(rawDetails.card_reference),
      }
    : undefined;

  const method = text(raw.payment_method, 'other');
  const status = text(raw.status, 'completed');

  return {
    id,
    tenant_id: text(raw.tenant_id),
    branch_id: text(raw.branch_id, 'branch-main'),
    register_id: optText(raw.register_id),
    shift_id: optText(raw.shift_id),
    cashier_id: text(raw.cashier_id),
    cashier_name: text(raw.cashier_name),
    shop_name: text(raw.shop_name),
    customer_name: optText(raw.customer_name),
    invoice_number: text(raw.invoice_number),
    subtotal: num(raw.subtotal),
    discount_amount: num(raw.discount_amount),
    tax_amount: num(raw.tax_amount),
    total_amount: num(raw.total_amount),
    cost_amount: num(raw.cost_amount),
    payment_method: PAYMENT_METHODS.has(method) ? (method as Sale['payment_method']) : 'other',
    payment_details,
    status: SALE_STATUSES.has(status) ? (status as Sale['status']) : 'completed',
    created_at: text(raw.created_at),
    items: rawItems.map((it) => mapSaleItem(it, id)),
  };
}

function mapExpense(raw: Record<string, unknown>): Expense {
  return {
    id: text(raw.id),
    tenant_id: text(raw.tenant_id),
    branch_id: text(raw.branch_id, 'branch-main'),
    shift_id: optText(raw.shift_id),
    payment_method: optText(raw.payment_method) || 'cash',
    category: text(raw.category),
    amount: num(raw.amount),
    description: text(raw.description),
    expense_date: text(raw.expense_date),
    created_at: text(raw.created_at),
  };
}

function mapCashMovement(raw: Record<string, unknown>): CashMovement {
  return {
    id: text(raw.id),
    tenant_id: text(raw.tenant_id),
    shift_id: text(raw.shift_id),
    type: text(raw.type) === 'cash_in' ? 'cash_in' : 'cash_out',
    amount: num(raw.amount),
    reason: text(raw.reason),
    created_at: text(raw.created_at),
  };
}

function mapProductCost(raw: Record<string, unknown>): Product {
  return {
    id: text(raw.id),
    tenant_id: text(raw.tenant_id),
    name: '',
    sku: '',
    barcode: '',
    cost_price: num(raw.cost_price),
    avg_cost: raw.avg_cost !== null && raw.avg_cost !== undefined ? num(raw.avg_cost) : undefined,
    selling_price: num(raw.selling_price),
    stock_quantity: 0,
    min_stock_threshold: 0,
    image_url: '',
    unit: '',
    is_active: true,
    created_at: '',
  };
}

function mapSettings(raw: Record<string, unknown>): SmsReportingSettings {
  return {
    id: optText(raw.id),
    tenant_id: text(raw.tenant_id),
    recipient_phone: text(raw.recipient_phone),
    shift_closing_enabled: raw.shift_closing_enabled === true,
    daily_summary_enabled: raw.daily_summary_enabled === true,
    monthly_summary_enabled: raw.monthly_summary_enabled === true,
    daily_report_time: text(raw.daily_report_time, DEFAULT_DAILY_REPORT_TIME),
    timezone: resolveTimeZone(optText(raw.timezone)),
    last_successful_report_at: optText(raw.last_successful_report_at) ?? null,
    created_at: optText(raw.created_at),
    updated_at: optText(raw.updated_at),
  };
}

function mapLog(raw: Record<string, unknown>): SmsReportLog {
  const status = text(raw.status, 'pending') as SmsDeliveryStatus;
  const reportType = text(raw.report_type, 'SHIFT_CLOSING') as SmsReportType;
  return {
    id: text(raw.id),
    tenant_id: text(raw.tenant_id),
    report_type: reportType,
    period_key: text(raw.period_key),
    reporting_period_start: text(raw.reporting_period_start),
    reporting_period_end: text(raw.reporting_period_end),
    shift_id: optText(raw.shift_id) ?? null,
    recipient_phone: text(raw.recipient_phone),
    message_body: text(raw.message_body),
    message_parts: Math.max(1, Math.trunc(num(raw.message_parts, 1))),
    status,
    provider_task_id: optText(raw.provider_task_id) ?? null,
    provider_message_id: optText(raw.provider_message_id) ?? null,
    provider_response:
      raw.provider_response && typeof raw.provider_response === 'object'
        ? (raw.provider_response as Record<string, unknown>)
        : null,
    failure_reason: optText(raw.failure_reason) ?? null,
    retry_count: Math.max(0, Math.trunc(num(raw.retry_count, 0))),
    next_retry_at: optText(raw.next_retry_at) ?? null,
    financial_snapshot:
      raw.financial_snapshot && typeof raw.financial_snapshot === 'object'
        ? (raw.financial_snapshot as Record<string, unknown>)
        : null,
    sent_at: optText(raw.sent_at) ?? null,
    delivered_at: optText(raw.delivered_at) ?? null,
    created_at: text(raw.created_at),
    updated_at: text(raw.updated_at),
  };
}

async function fetchTenant(db: CommerceConfig, tenantId: string): Promise<ServerTenantRow | null> {
  const rows = await selectRows<Record<string, unknown>>(
    db,
    'tenants',
    `select=id,name,phone,currency,timezone,is_active,subscription_status&id=eq.${encodeURIComponent(
      tenantId,
    )}&limit=1`,
  );
  return rows[0] ? mapTenant(rows[0]) : null;
}

export async function getSmsSettings(
  cfg: SmsBaseConfig,
  tenantId: string,
): Promise<SmsReportingSettings> {
  const db = asDbCfg(cfg);
  const [settingsRows, tenant] = await Promise.all([
    selectRows<Record<string, unknown>>(
      db,
      'sms_reporting_settings',
      `select=*&tenant_id=eq.${encodeURIComponent(tenantId)}&limit=1`,
    ),
    fetchTenant(db, tenantId),
  ]);

  const ownerPhone = resolveTenantOwnerPhone(tenant);

  if (settingsRows[0]) {
    const mapped = mapSettings(settingsRows[0]);
    if (!mapped.recipient_phone && ownerPhone) {
      mapped.recipient_phone = ownerPhone;
    }
    return mapped;
  }

  return {
    tenant_id: tenantId,
    recipient_phone: ownerPhone,
    shift_closing_enabled: false,
    daily_summary_enabled: false,
    monthly_summary_enabled: false,
    daily_report_time: DEFAULT_DAILY_REPORT_TIME,
    timezone: tenant?.timezone || DEFAULT_BUSINESS_TIMEZONE,
    last_successful_report_at: null,
  };
}

export interface UpdateSmsSettingsInput {
  recipient_phone?: string;
  shift_closing_enabled?: boolean;
  daily_summary_enabled?: boolean;
  monthly_summary_enabled?: boolean;
  daily_report_time?: string;
  timezone?: string;
}

export async function upsertSmsSettings(
  cfg: SmsBaseConfig,
  tenantId: string,
  input: UpdateSmsSettingsInput,
): Promise<SmsReportingSettings> {
  const db = asDbCfg(cfg);
  const current = await getSmsSettings(cfg, tenantId);

  const shiftEnabled =
    typeof input.shift_closing_enabled === 'boolean'
      ? input.shift_closing_enabled
      : current.shift_closing_enabled;
  const dailyEnabled =
    typeof input.daily_summary_enabled === 'boolean'
      ? input.daily_summary_enabled
      : current.daily_summary_enabled;
  const monthlyEnabled =
    typeof input.monthly_summary_enabled === 'boolean'
      ? input.monthly_summary_enabled
      : current.monthly_summary_enabled;

  const dailyTimeRaw =
    typeof input.daily_report_time === 'string'
      ? input.daily_report_time.trim()
      : current.daily_report_time;
  if (!isValidDailyReportTime(dailyTimeRaw)) {
    throw new BackendError('Daily report delivery time must be in 24-hour HH:MM format.', 400);
  }

  const timezoneRaw =
    typeof input.timezone === 'string' ? input.timezone.trim() : current.timezone;
  if (!isValidTimeZone(timezoneRaw)) {
    throw new BackendError('Timezone must be a valid IANA timezone (e.g. Africa/Accra).', 400);
  }

  const rawPhone =
    typeof input.recipient_phone === 'string'
      ? input.recipient_phone.trim()
      : current.recipient_phone.trim();

  let normalizedPhone = '';
  if (rawPhone !== '') {
    const check = normalizeGhanaPhone(rawPhone);
    if (!check.ok) {
      throw new BackendError(check.error, 400);
    }
    normalizedPhone = check.e164;
  } else if (shiftEnabled || dailyEnabled || monthlyEnabled) {
    throw new BackendError(
      'Enter a valid Ghanaian recipient phone number before enabling automated SMS reports.',
      400,
    );
  }

  const existingRows = await selectRows<Record<string, unknown>>(
    db,
    'sms_reporting_settings',
    `select=id&tenant_id=eq.${encodeURIComponent(tenantId)}&limit=1`,
  );

  const payload = {
    tenant_id: tenantId,
    recipient_phone: normalizedPhone,
    shift_closing_enabled: shiftEnabled,
    daily_summary_enabled: dailyEnabled,
    monthly_summary_enabled: monthlyEnabled,
    daily_report_time: dailyTimeRaw,
    timezone: timezoneRaw,
  };

  let savedRows: Record<string, unknown>[];
  if (existingRows[0]) {
    savedRows = await updateRows<Record<string, unknown>>(
      db,
      'sms_reporting_settings',
      `tenant_id=eq.${encodeURIComponent(tenantId)}`,
      payload,
    );
  } else {
    savedRows = await insertRow<Record<string, unknown>>(
      db,
      'sms_reporting_settings',
      payload,
    );
  }

  // Keep business timezone synchronized on tenants table for unified reporting
  await updateRows<Record<string, unknown>>(
    db,
    'tenants',
    `id=eq.${encodeURIComponent(tenantId)}`,
    {timezone: timezoneRaw},
  );

  if (savedRows[0]) {
    return mapSettings(savedRows[0]);
  }
  return getSmsSettings(cfg, tenantId);
}

export async function listSmsLogs(
  cfg: SmsBaseConfig,
  tenantId: string,
  options: {
    statusFilter?: string | null;
    limit?: number;
    refreshPending?: boolean;
    fetchImpl?: FetchLike;
  } = {},
): Promise<SmsReportLog[]> {
  const db = asDbCfg(cfg);
  const limit = Math.min(100, Math.max(1, options.limit ?? 40));

  let query = `select=*&tenant_id=eq.${encodeURIComponent(tenantId)}&order=created_at.desc&limit=${limit}`;
  if (
    options.statusFilter &&
    ['pending', 'processing', 'submitted', 'delivered', 'failed'].includes(options.statusFilter)
  ) {
    query += `&status=eq.${encodeURIComponent(options.statusFilter)}`;
  }

  const rows = await selectRows<Record<string, unknown>>(db, 'sms_report_logs', query);
  const logs = rows.map(mapLog);

  if (options.refreshPending && cfg.sasusyncApiKey) {
    const dispatchCfg = asDispatchCfg(cfg);
    const pendingToPoll = logs
      .filter((log) => log.status === 'submitted' && Boolean(log.provider_task_id))
      .slice(0, 5);

    for (const log of pendingToPoll) {
      if (!log.provider_task_id) continue;
      const statusRes = await fetchSasuSyncTaskStatus({
        config: dispatchCfg,
        taskId: log.provider_task_id,
        fetchImpl: options.fetchImpl,
      });
      if (!statusRes.ok || !statusRes.deliveryStatus) continue;
      if (statusRes.deliveryStatus === 'submitted') continue;

      const patch: Record<string, unknown> = {
        status: statusRes.deliveryStatus,
      };
      if (statusRes.firstMessageId) patch.provider_message_id = statusRes.firstMessageId;
      if (statusRes.deliveryStatus === 'delivered') {
        patch.delivered_at = statusRes.deliveredAt || new Date().toISOString();
      } else if (statusRes.deliveryStatus === 'failed') {
        patch.failure_reason = `Provider reported delivery status: ${statusRes.providerStatus}`;
      }

      const updated = await updateRows<Record<string, unknown>>(
        db,
        'sms_report_logs',
        `id=eq.${encodeURIComponent(log.id)}`,
        patch,
      );
      if (updated[0]) {
        const mapped = mapLog(updated[0]);
        const idx = logs.findIndex((item) => item.id === log.id);
        if (idx >= 0) logs[idx] = mapped;
      }
      if (statusRes.deliveryStatus === 'delivered') {
        await updateRows<Record<string, unknown>>(
          db,
          'sms_reporting_settings',
          `tenant_id=eq.${encodeURIComponent(tenantId)}`,
          {last_successful_report_at: patch.delivered_at},
        );
      }
    }
  }

  return logs;
}

export interface DispatchSmsResult {
  skipped: boolean;
  sent: boolean;
  reason?: string;
  error?: string;
  log?: SmsReportLog;
}

function buildIdempotencyKey(
  reportType: SmsReportType,
  tenantId: string,
  periodKey: string,
  retryCount = 0,
): string {
  const retrySuffix = retryCount > 0 ? `:r${retryCount}` : '';
  return `samtill-${reportType.toLowerCase()}-${tenantId}-${periodKey}${retrySuffix}`.slice(0, 240);
}

function computeNextRetryIso(
  now: Date,
  nextRetryCount: number,
  retryAfterSeconds?: number,
): string | null {
  if (nextRetryCount > MAX_SMS_RETRIES) return null;
  const idx = Math.min(RETRY_DELAYS_MINUTES.length - 1, Math.max(0, nextRetryCount - 1));
  const backoffMs = RETRY_DELAYS_MINUTES[idx] * 60_000;
  const headerMs =
    typeof retryAfterSeconds === 'number' && retryAfterSeconds > 0
      ? retryAfterSeconds * 1000
      : 0;
  return new Date(now.getTime() + Math.max(backoffMs, headerMs)).toISOString();
}

export async function dispatchIdempotentSms(params: {
  cfg: SmsBaseConfig;
  tenantId: string;
  reportType: SmsReportType;
  periodKey: string;
  periodStartIso: string;
  periodEndIso: string;
  shiftId?: string | null;
  recipientPhoneE164: string;
  recipientPhoneSasuSync: string;
  messageBody: string;
  financialSnapshot?: Record<string, unknown> | null;
  now?: Date;
  forceRetry?: boolean;
  fetchImpl?: FetchLike;
}): Promise<DispatchSmsResult> {
  const dispatchCfg = asDispatchCfg(params.cfg);
  const db = asDbCfg(params.cfg);
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const parts = splitSmsMessage(params.messageBody);

  let claimedLog: SmsReportLog | null = null;
  let retryCount = 0;

  if (params.reportType !== 'TEST_SMS') {
    const existingRows = await selectRows<Record<string, unknown>>(
      db,
      'sms_report_logs',
      `select=*&tenant_id=eq.${encodeURIComponent(
        params.tenantId,
      )}&report_type=eq.${encodeURIComponent(params.reportType)}&period_key=eq.${encodeURIComponent(
        params.periodKey,
      )}&limit=1`,
    );

    const existing = existingRows[0] ? mapLog(existingRows[0]) : null;
    if (existing) {
      if (
        existing.status === 'processing' ||
        existing.status === 'submitted' ||
        existing.status === 'delivered'
      ) {
        return {
          skipped: true,
          sent: false,
          reason: 'already_sent_or_processing',
          log: existing,
        };
      }

      if (!params.forceRetry) {
        if (existing.retry_count >= MAX_SMS_RETRIES) {
          return {
            skipped: true,
            sent: false,
            reason: 'retry_limit_reached',
            log: existing,
          };
        }
        if (existing.next_retry_at && Date.parse(existing.next_retry_at) > now.getTime()) {
          return {
            skipped: true,
            sent: false,
            reason: 'retry_backoff_pending',
            log: existing,
          };
        }
      }

      const claimed = await updateRows<Record<string, unknown>>(
        db,
        'sms_report_logs',
        `id=eq.${encodeURIComponent(existing.id)}&status=in.(pending,failed)`,
        {
          status: 'processing',
          recipient_phone: params.recipientPhoneE164,
          message_body: params.messageBody,
          message_parts: parts.length,
          financial_snapshot: params.financialSnapshot ?? existing.financial_snapshot ?? null,
          failure_reason: null,
        },
      );
      if (!claimed[0]) {
        return {
          skipped: true,
          sent: false,
          reason: 'concurrent_claim_lost',
        };
      }
      claimedLog = mapLog(claimed[0]);
      retryCount = existing.retry_count;
    }
  }

  if (!claimedLog) {
    try {
      const inserted = await insertRow<Record<string, unknown>>(db, 'sms_report_logs', {
        tenant_id: params.tenantId,
        report_type: params.reportType,
        period_key: params.periodKey,
        reporting_period_start: params.periodStartIso,
        reporting_period_end: params.periodEndIso,
        shift_id: params.shiftId ?? null,
        recipient_phone: params.recipientPhoneE164,
        message_body: params.messageBody,
        message_parts: parts.length,
        status: 'processing',
        financial_snapshot: params.financialSnapshot ?? null,
      });
      if (!inserted[0]) {
        return {skipped: true, sent: false, reason: 'insert_unacknowledged'};
      }
      claimedLog = mapLog(inserted[0]);
    } catch (err) {
      if (err instanceof BackendError && err.status === 409) {
        return {skipped: true, sent: false, reason: 'concurrent_duplicate'};
      }
      throw err;
    }
  }

  const idempotencyKey = buildIdempotencyKey(
    params.reportType,
    params.tenantId,
    params.periodKey,
    retryCount,
  );

  const sendResult = await sendSasuSyncReportSms({
    config: dispatchCfg,
    recipient: params.recipientPhoneSasuSync,
    message: params.messageBody,
    baseIdempotencyKey: idempotencyKey,
    metadata: {
      log_id: claimedLog.id,
      tenant_id: params.tenantId,
      report_type: params.reportType,
      period_key: params.periodKey,
    },
    fetchImpl: params.fetchImpl,
  });

  if (sendResult.ok) {
    const updatedRows = await updateRows<Record<string, unknown>>(
      db,
      'sms_report_logs',
      `id=eq.${encodeURIComponent(claimedLog.id)}`,
      {
        status: 'submitted',
        provider_task_id: sendResult.firstTaskId ?? null,
        provider_response: {
          partsSent: sendResult.partsSent,
          totalParts: sendResult.totalParts,
          taskIds: sendResult.taskIds,
          responses: sendResult.responses,
        },
        sent_at: nowIso,
        failure_reason: null,
        next_retry_at: null,
      },
    );

    if (params.reportType !== 'TEST_SMS') {
      await updateRows<Record<string, unknown>>(
        db,
        'sms_reporting_settings',
        `tenant_id=eq.${encodeURIComponent(params.tenantId)}`,
        {last_successful_report_at: nowIso},
      );
    }

    return {
      skipped: false,
      sent: true,
      log: updatedRows[0] ? mapLog(updatedRows[0]) : claimedLog,
    };
  }

  const nextRetryCount = retryCount + 1;
  const nextRetryAt = sendResult.retryable
    ? computeNextRetryIso(now, nextRetryCount, sendResult.retryAfterSeconds)
    : null;

  const failedRows = await updateRows<Record<string, unknown>>(
    db,
    'sms_report_logs',
    `id=eq.${encodeURIComponent(claimedLog.id)}`,
    {
      status: 'failed',
      failure_reason: sendResult.error ?? 'SasuSync dispatch failed.',
      provider_response: {
        partsSent: sendResult.partsSent,
        totalParts: sendResult.totalParts,
        taskIds: sendResult.taskIds,
        responses: sendResult.responses,
      },
      retry_count: nextRetryCount,
      next_retry_at: nextRetryAt,
    },
  );

  return {
    skipped: false,
    sent: false,
    error: sendResult.error ?? 'SasuSync dispatch failed.',
    log: failedRows[0] ? mapLog(failedRows[0]) : claimedLog,
  };
}

export async function triggerShiftClosingSms(params: {
  cfg: SmsBaseConfig;
  tenantId: string;
  shiftId: string;
  now?: Date;
  fetchImpl?: FetchLike;
}): Promise<DispatchSmsResult> {
  const db = asDbCfg(params.cfg);
  const [tenant, settings] = await Promise.all([
    fetchTenant(db, params.tenantId),
    getSmsSettings(params.cfg, params.tenantId),
  ]);

  if (!tenant || !tenant.is_active) {
    return {skipped: true, sent: false, reason: 'tenant_inactive_or_missing'};
  }
  if (!settings.shift_closing_enabled) {
    return {skipped: true, sent: false, reason: 'shift_closing_sms_disabled'};
  }

  const phone = normalizeGhanaPhone(settings.recipient_phone);
  if (!phone.ok) {
    return {skipped: true, sent: false, reason: 'recipient_phone_missing_or_invalid'};
  }

  const shiftRows = await selectRows<Record<string, unknown>>(
    db,
    'cash_register_shifts',
    `select=*&id=eq.${encodeURIComponent(params.shiftId)}&tenant_id=eq.${encodeURIComponent(
      params.tenantId,
    )}&limit=1`,
  );
  const shift = shiftRows[0] ? mapShift(shiftRows[0]) : null;
  if (!shift) {
    throw new BackendError('Closed shift record was not found for this shop.', 404);
  }
  if (shift.status !== 'closed') {
    throw new BackendError('Shift must be closed before generating a shift closing SMS.', 400);
  }

  const shiftEndTime = shift.end_time || (params.now ?? new Date()).toISOString();
  const timeWindowFilter = `or=(shift_id.eq.${encodeURIComponent(
    shift.id,
  )},and(created_at.gte.${encodeURIComponent(shift.start_time)},created_at.lte.${encodeURIComponent(
    shiftEndTime,
  )}))`;

  const [salesRows, expenseRows, movementRows] = await Promise.all([
    selectRows<Record<string, unknown>>(
      db,
      'sales',
      `select=*&tenant_id=eq.${encodeURIComponent(params.tenantId)}&${timeWindowFilter}`,
    ),
    selectRows<Record<string, unknown>>(
      db,
      'expenses',
      `select=*&tenant_id=eq.${encodeURIComponent(params.tenantId)}&${timeWindowFilter}`,
    ),
    selectRows<Record<string, unknown>>(
      db,
      'cash_movements',
      `select=*&tenant_id=eq.${encodeURIComponent(
        params.tenantId,
      )}&shift_id=eq.${encodeURIComponent(shift.id)}`,
    ),
  ]);

  const tz = settings.timezone || tenant.timezone || DEFAULT_BUSINESS_TIMEZONE;
  const report = calculateShiftClosingReport({
    tenantId: params.tenantId,
    businessName: tenant.name,
    currency: tenant.currency,
    shift,
    sales: salesRows.map(mapSale),
    expenses: expenseRows.map(mapExpense),
    cashMovements: movementRows.map(mapCashMovement),
  });

  const messageBody = formatShiftClosingSms(report, tz);

  return dispatchIdempotentSms({
    cfg: params.cfg,
    tenantId: params.tenantId,
    reportType: 'SHIFT_CLOSING',
    periodKey: shift.id,
    periodStartIso: shift.start_time,
    periodEndIso: report.shiftEndTime,
    shiftId: shift.id,
    recipientPhoneE164: phone.e164,
    recipientPhoneSasuSync: phone.sasusync,
    messageBody,
    financialSnapshot: report as unknown as Record<string, unknown>,
    now: params.now,
    fetchImpl: params.fetchImpl,
  });
}

export async function sendOwnerTestSms(params: {
  cfg: SmsBaseConfig;
  tenantId: string;
  recipientPhoneOverride?: string;
  now?: Date;
  fetchImpl?: FetchLike;
}): Promise<DispatchSmsResult> {
  const db = asDbCfg(params.cfg);
  const now = params.now ?? new Date();
  const [tenant, settings] = await Promise.all([
    fetchTenant(db, params.tenantId),
    getSmsSettings(params.cfg, params.tenantId),
  ]);

  const rawPhone = (params.recipientPhoneOverride ?? settings.recipient_phone ?? '').trim();
  const phone = normalizeGhanaPhone(rawPhone);
  if (!phone.ok) {
    throw new BackendError(phone.error, 400);
  }

  const tz = settings.timezone || tenant?.timezone || DEFAULT_BUSINESS_TIMEZONE;
  const messageBody = formatTestSms(
    tenant?.name || 'SamTill Shop',
    phone.e164,
    now.toISOString(),
    tz,
  );

  return dispatchIdempotentSms({
    cfg: params.cfg,
    tenantId: params.tenantId,
    reportType: 'TEST_SMS',
    periodKey: `test:${now.toISOString()}:${Math.random().toString(36).slice(2, 8)}`,
    periodStartIso: now.toISOString(),
    periodEndIso: now.toISOString(),
    recipientPhoneE164: phone.e164,
    recipientPhoneSasuSync: phone.sasusync,
    messageBody,
    financialSnapshot: {test: true, recipient: phone.e164},
    now,
    fetchImpl: params.fetchImpl,
  });
}

async function fetchWindowFinancialData(
  db: CommerceConfig,
  tenantId: string,
  startIso: string,
  endIso: string,
  includeCashMovements: boolean,
): Promise<{
  sales: Sale[];
  expenses: Expense[];
  shifts: CashRegisterShift[];
  cashMovements: CashMovement[];
  products: Product[];
}> {
  const encodedTenant = encodeURIComponent(tenantId);
  const startDayWide = new Date(Date.parse(startIso) - 24 * 60 * 60_000).toISOString().slice(0, 10);
  const endDayWide = new Date(Date.parse(endIso) + 24 * 60 * 60_000).toISOString().slice(0, 10);

  const [salesRows, expenseRows, shiftRows, productRows, movementRows] = await Promise.all([
    selectRows<Record<string, unknown>>(
      db,
      'sales',
      `select=*&tenant_id=eq.${encodedTenant}&created_at=gte.${encodeURIComponent(
        startIso,
      )}&created_at=lt.${encodeURIComponent(endIso)}`,
    ),
    selectRows<Record<string, unknown>>(
      db,
      'expenses',
      `select=*&tenant_id=eq.${encodedTenant}&or=(and(created_at.gte.${encodeURIComponent(
        startIso,
      )},created_at.lt.${encodeURIComponent(endIso)}),and(expense_date.gte.${encodeURIComponent(
        startDayWide,
      )},expense_date.lte.${encodeURIComponent(endDayWide)}))`,
    ),
    selectRows<Record<string, unknown>>(
      db,
      'cash_register_shifts',
      `select=*&tenant_id=eq.${encodedTenant}&status=eq.closed&end_time=gte.${encodeURIComponent(
        startIso,
      )}&end_time=lt.${encodeURIComponent(endIso)}`,
    ),
    selectRows<Record<string, unknown>>(
      db,
      'products',
      `select=id,tenant_id,cost_price,avg_cost,selling_price&tenant_id=eq.${encodedTenant}`,
    ),
    includeCashMovements
      ? selectRows<Record<string, unknown>>(
          db,
          'cash_movements',
          `select=*&tenant_id=eq.${encodedTenant}&created_at=gte.${encodeURIComponent(
            new Date(Date.parse(startIso) - 24 * 60 * 60_000).toISOString(),
          )}&created_at=lt.${encodeURIComponent(endIso)}`,
        )
      : Promise.resolve([]),
  ]);

  return {
    sales: salesRows.map(mapSale),
    expenses: expenseRows.map(mapExpense),
    shifts: shiftRows.map(mapShift),
    cashMovements: movementRows.map(mapCashMovement),
    products: productRows.map(mapProductCost),
  };
}

export interface ScheduledRunSummary {
  ranAt: string;
  dailyAttempted: number;
  dailySent: number;
  monthlyAttempted: number;
  monthlySent: number;
  retriesAttempted: number;
  retriesSent: number;
  errors: Array<{tenantId: string; reportType: string; error: string}>;
}

export async function runScheduledSmsReports(params: {
  cfg: SmsBaseConfig;
  now?: Date;
  tenantIdFilter?: string;
  reportTypeFilter?: 'DAILY_SUMMARY' | 'MONTHLY_SUMMARY';
  fetchImpl?: FetchLike;
}): Promise<ScheduledRunSummary> {
  const db = asDbCfg(params.cfg);
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();

  const summary: ScheduledRunSummary = {
    ranAt: nowIso,
    dailyAttempted: 0,
    dailySent: 0,
    monthlyAttempted: 0,
    monthlySent: 0,
    retriesAttempted: 0,
    retriesSent: 0,
    errors: [],
  };

  let settingsQuery =
    'select=*&or=(daily_summary_enabled.eq.true,monthly_summary_enabled.eq.true)';
  if (params.tenantIdFilter) {
    settingsQuery = `select=*&tenant_id=eq.${encodeURIComponent(params.tenantIdFilter)}`;
  }

  const settingRows = await selectRows<Record<string, unknown>>(
    db,
    'sms_reporting_settings',
    settingsQuery,
  );

  for (const rawSetting of settingRows) {
    const setting = mapSettings(rawSetting);
    let phone = normalizeGhanaPhone(setting.recipient_phone);

    const tenant = await fetchTenant(db, setting.tenant_id);
    if (!tenant || !tenant.is_active || tenant.subscription_status === 'suspended') continue;

    if (!phone.ok && tenant.phone) {
      phone = normalizeGhanaPhone(tenant.phone);
    }
    if (!phone.ok) continue;

    const tz = setting.timezone || tenant.timezone || DEFAULT_BUSINESS_TIMEZONE;
    const localNow = getLocalTimeParts(now, tz);
    const settingsCreatedMs = setting.created_at ? Date.parse(setting.created_at) : 0;

    // 1. Daily summary reports
    if (
      setting.daily_summary_enabled &&
      (!params.reportTypeFilter || params.reportTypeFilter === 'DAILY_SUMMARY')
    ) {
      const candidateDates: string[] = [];
      if (localNow.timeStr >= (setting.daily_report_time || DEFAULT_DAILY_REPORT_TIME)) {
        candidateDates.push(localNow.dateStr);
      }
      // Catch previous business day during early morning hours if cron missed the exact minute
      if (localNow.hour < 3) {
        const prevDate = getPreviousDayKey(now, tz);
        const prevWindow = getDayUtcWindow(prevDate, tz);
        if (!settingsCreatedMs || settingsCreatedMs <= Date.parse(prevWindow.endIso)) {
          candidateDates.push(prevDate);
        }
      }

      for (const reportDate of candidateDates) {
        summary.dailyAttempted += 1;
        try {
          const window = getDayUtcWindow(reportDate, tz);
          const data = await fetchWindowFinancialData(
            db,
            setting.tenant_id,
            window.startIso,
            window.endIso,
            false,
          );
          const report = calculateDailySummaryReport({
            tenantId: setting.tenant_id,
            businessName: tenant.name,
            currency: tenant.currency,
            reportDate,
            timeZone: tz,
            sales: data.sales,
            expenses: data.expenses,
            shifts: data.shifts,
            products: data.products,
          });
          const body = formatDailySummarySms(report);
          const res = await dispatchIdempotentSms({
            cfg: params.cfg,
            tenantId: setting.tenant_id,
            reportType: 'DAILY_SUMMARY',
            periodKey: reportDate,
            periodStartIso: report.periodStartIso,
            periodEndIso: report.periodEndIso,
            recipientPhoneE164: phone.e164,
            recipientPhoneSasuSync: phone.sasusync,
            messageBody: body,
            financialSnapshot: report as unknown as Record<string, unknown>,
            now,
            fetchImpl: params.fetchImpl,
          });
          if (res.sent) summary.dailySent += 1;
          else if (res.error) {
            summary.errors.push({
              tenantId: setting.tenant_id,
              reportType: 'DAILY_SUMMARY',
              error: res.error,
            });
          }
        } catch (err) {
          summary.errors.push({
            tenantId: setting.tenant_id,
            reportType: 'DAILY_SUMMARY',
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    // 2. Monthly summary reports (runs on local days 1..3 for the completed previous month)
    if (
      setting.monthly_summary_enabled &&
      (!params.reportTypeFilter || params.reportTypeFilter === 'MONTHLY_SUMMARY') &&
      localNow.day <= 3
    ) {
      const monthKey = getPreviousMonthKey(now, tz);
      const monthWindow = getMonthUtcWindow(monthKey, tz);
      if (!settingsCreatedMs || settingsCreatedMs <= Date.parse(monthWindow.endIso)) {
        summary.monthlyAttempted += 1;
        try {
          // Include sales across full month + shifts closed during month (plus sales linked to those shifts)
          const data = await fetchWindowFinancialData(
            db,
            setting.tenant_id,
            monthWindow.startIso,
            monthWindow.endIso,
            true,
          );
          const report = calculateMonthlySummaryReport({
            tenantId: setting.tenant_id,
            businessName: tenant.name,
            currency: tenant.currency,
            monthKey,
            timeZone: tz,
            sales: data.sales,
            expenses: data.expenses,
            shifts: data.shifts,
            cashMovements: data.cashMovements,
            products: data.products,
          });
          const body = formatMonthlySummarySms(report);
          const res = await dispatchIdempotentSms({
            cfg: params.cfg,
            tenantId: setting.tenant_id,
            reportType: 'MONTHLY_SUMMARY',
            periodKey: monthKey,
            periodStartIso: report.periodStartIso,
            periodEndIso: report.periodEndIso,
            recipientPhoneE164: phone.e164,
            recipientPhoneSasuSync: phone.sasusync,
            messageBody: body,
            financialSnapshot: report as unknown as Record<string, unknown>,
            now,
            fetchImpl: params.fetchImpl,
          });
          if (res.sent) summary.monthlySent += 1;
          else if (res.error) {
            summary.errors.push({
              tenantId: setting.tenant_id,
              reportType: 'MONTHLY_SUMMARY',
              error: res.error,
            });
          }
        } catch (err) {
          summary.errors.push({
            tenantId: setting.tenant_id,
            reportType: 'MONTHLY_SUMMARY',
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
  }

  // 3. Process due retryable failed reports across enabled tenants (or scoped tenant)
  if (!params.reportTypeFilter) {
    let retryQuery = `select=*&status=eq.failed&retry_count=lt.${MAX_SMS_RETRIES}&next_retry_at=lte.${encodeURIComponent(
      nowIso,
    )}&order=next_retry_at.asc&limit=25`;
    if (params.tenantIdFilter) {
      retryQuery += `&tenant_id=eq.${encodeURIComponent(params.tenantIdFilter)}`;
    }
    const retryRows = await selectRows<Record<string, unknown>>(db, 'sms_report_logs', retryQuery);
    for (const rawLog of retryRows) {
      const log = mapLog(rawLog);
      if (log.report_type === 'TEST_SMS') continue;
      const phone = normalizeGhanaPhone(log.recipient_phone);
      if (!phone.ok) continue;

      summary.retriesAttempted += 1;
      try {
        const res = await dispatchIdempotentSms({
          cfg: params.cfg,
          tenantId: log.tenant_id,
          reportType: log.report_type,
          periodKey: log.period_key,
          periodStartIso: log.reporting_period_start,
          periodEndIso: log.reporting_period_end,
          shiftId: log.shift_id,
          recipientPhoneE164: phone.e164,
          recipientPhoneSasuSync: phone.sasusync,
          messageBody: log.message_body,
          financialSnapshot: log.financial_snapshot,
          now,
          fetchImpl: params.fetchImpl,
        });
        if (res.sent) summary.retriesSent += 1;
        else if (res.error) {
          summary.errors.push({
            tenantId: log.tenant_id,
            reportType: log.report_type,
            error: res.error,
          });
        }
      } catch (err) {
        summary.errors.push({
          tenantId: log.tenant_id,
          reportType: log.report_type,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return summary;
}

export async function processSasuSyncWebhook(params: {
  cfg: SmsBaseConfig;
  rawBody: Uint8Array;
  signatureHeader: string | null | undefined;
  now?: Date;
}): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  if (!params.cfg.sasusyncWebhookSecret) {
    return {
      status: 503,
      body: {
        error: 'webhook_not_configured',
        message: 'SASUSYNC_WEBHOOK_SECRET is not configured.',
      },
    };
  }

  const valid = await verifySasuSyncWebhookSignature(
    params.rawBody,
    params.signatureHeader,
    params.cfg.sasusyncWebhookSecret,
  );
  if (!valid) {
    return {
      status: 401,
      body: {
        error: 'invalid_signature',
        message: 'Invalid SasuSync webhook signature.',
      },
    };
  }

  let payload: Record<string, unknown>;
  try {
    const decoded = new TextDecoder().decode(params.rawBody);
    payload = JSON.parse(decoded) as Record<string, unknown>;
  } catch {
    return {
      status: 400,
      body: {error: 'invalid_json', message: 'Webhook body is not valid JSON.'},
    };
  }

  const data = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<
    string,
    unknown
  >;
  const metadata = (
    payload.metadata && typeof payload.metadata === 'object'
      ? payload.metadata
      : data.metadata && typeof data.metadata === 'object'
      ? data.metadata
      : {}
  ) as Record<string, unknown>;

  const logId = optText(metadata.log_id);
  const messageId = optText(payload.message_id) ?? optText(data.message_id);
  const taskId = optText(payload.task_id) ?? optText(data.task_id);
  const rawEvent = String(
    payload.event ?? payload.status ?? data.status ?? '',
  ).toLowerCase();

  const db = asDbCfg(params.cfg);
  let targetLog: SmsReportLog | null = null;

  if (logId) {
    const rows = await selectRows<Record<string, unknown>>(
      db,
      'sms_report_logs',
      `select=*&id=eq.${encodeURIComponent(logId)}&limit=1`,
    );
    if (rows[0]) targetLog = mapLog(rows[0]);
  }
  if (!targetLog && messageId) {
    const rows = await selectRows<Record<string, unknown>>(
      db,
      'sms_report_logs',
      `select=*&provider_message_id=eq.${encodeURIComponent(messageId)}&limit=1`,
    );
    if (rows[0]) targetLog = mapLog(rows[0]);
  }
  if (!targetLog && taskId) {
    const rows = await selectRows<Record<string, unknown>>(
      db,
      'sms_report_logs',
      `select=*&provider_task_id=eq.${encodeURIComponent(taskId)}&limit=1`,
    );
    if (rows[0]) targetLog = mapLog(rows[0]);
  }

  if (!targetLog) {
    return {status: 200, body: {ok: true, matched: false}};
  }

  const nowIso = (params.now ?? new Date()).toISOString();
  const patch: Record<string, unknown> = {};
  if (messageId) patch.provider_message_id = messageId;
  if (taskId && !targetLog.provider_task_id) patch.provider_task_id = taskId;

  let resolvedStatus: SmsDeliveryStatus = targetLog.status;
  if (rawEvent === 'delivered' || rawEvent === 'message.delivered') {
    resolvedStatus = 'delivered';
    patch.status = 'delivered';
    patch.delivered_at = optText(payload.delivered_at) ?? optText(data.delivered_at) ?? nowIso;
    patch.failure_reason = null;
  } else if (
    rawEvent === 'failed' ||
    rawEvent === 'expired' ||
    rawEvent === 'message.failed' ||
    rawEvent === 'message.expired'
  ) {
    // Don't downgrade an already-delivered log
    if (targetLog.status !== 'delivered') {
      resolvedStatus = 'failed';
      patch.status = 'failed';
      patch.failure_reason =
        optText(payload.reason) ??
        optText(payload.error) ??
        optText(data.reason) ??
        `Delivery ${rawEvent} via SasuSync webhook.`;
    }
  } else if (rawEvent === 'sent' || rawEvent === 'message.sent') {
    if (targetLog.status !== 'delivered' && targetLog.status !== 'failed') {
      resolvedStatus = 'submitted';
      patch.status = 'submitted';
      patch.sent_at = targetLog.sent_at || nowIso;
    }
  }

  if (Object.keys(patch).length > 0) {
    await updateRows<Record<string, unknown>>(
      db,
      'sms_report_logs',
      `id=eq.${encodeURIComponent(targetLog.id)}`,
      patch,
    );
  }

  if (resolvedStatus === 'delivered' && targetLog.report_type !== 'TEST_SMS') {
    await updateRows<Record<string, unknown>>(
      db,
      'sms_reporting_settings',
      `tenant_id=eq.${encodeURIComponent(targetLog.tenant_id)}`,
      {last_successful_report_at: patch.delivered_at ?? nowIso},
    );
  }

  return {
    status: 200,
    body: {
      ok: true,
      matched: true,
      logId: targetLog.id,
      status: resolvedStatus,
    },
  };
}
