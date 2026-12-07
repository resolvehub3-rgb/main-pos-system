import type {
  CashMovement,
  CashRegisterShift,
  DailyFinancialReport,
  Expense,
  MonthlyFinancialReport,
  PaymentBreakdown,
  Product,
  Sale,
  ShiftClosingFinancialReport,
} from '../types/index.ts';

export const DEFAULT_BUSINESS_TIMEZONE = 'Africa/Accra';
export const DEFAULT_DAILY_REPORT_TIME = '21:00';
export const MAX_SMS_PART_CHARS = 600; // Strictly under SasuSync's 650-char API limit

export function toPesewas(amount: number | undefined | null): number {
  const num = Number(amount);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

export function fromPesewas(pesewas: number): number {
  return Math.round(pesewas) / 100;
}

export function formatSmsMoney(amount: number, currency = 'GHS'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const code = (currency || 'GHS').toUpperCase() === 'GHS' ? 'GHS' : currency.toUpperCase();
  return `${sign}${code} ${abs}`;
}

export function formatSignedSmsMoney(amount: number, currency = 'GHS'): string {
  const pesewas = toPesewas(amount);
  if (pesewas === 0) return formatSmsMoney(0, currency);
  const prefix = pesewas > 0 ? '+' : '';
  return `${prefix}${formatSmsMoney(fromPesewas(pesewas), currency)}`;
}

/**
 * Validate and normalize Ghanaian phone numbers into E.164 (`+233XXXXXXXXX`)
 * and SasuSync domestic/intl numeric (`233XXXXXXXXX`).
 *
 * Accepts:
 *  - `0241234567`
 *  - `233241234567`
 *  - `+233241234567`
 *  - whitespace/hyphens/parentheses around digits
 */
export function normalizeGhanaPhone(
  raw: string | null | undefined,
): { ok: true; e164: string; sasusync: string } | { ok: false; error: string } {
  const input = (raw ?? '').trim();
  if (!input) {
    return { ok: false, error: 'Recipient phone number is required.' };
  }

  // Reject characters outside digits, spaces, parentheses, hyphens, and leading +
  if (!/^\+?[\d\s()-]+$/.test(input)) {
    return {
      ok: false,
      error: 'Enter a valid Ghanaian phone number (e.g. +233241234567 or 0241234567).',
    };
  }

  const digits = input.replace(/\D/g, '');
  let national9 = '';

  if (digits.startsWith('233') && digits.length === 12) {
    national9 = digits.slice(3);
  } else if (digits.startsWith('0') && digits.length === 10) {
    national9 = digits.slice(1);
  } else {
    return {
      ok: false,
      error: 'Use a 10-digit Ghanaian number (024...) or +233 format (+23324...).',
    };
  }

  // Ghanaian mobile and fixed prefixes start with 2, 3, or 5
  if (!/^[235]\d{8}$/.test(national9)) {
    return {
      ok: false,
      error: 'Invalid Ghanaian network prefix. Expected 02x, 03x, or 05x.',
    };
  }

  return {
    ok: true,
    e164: `+233${national9}`,
    sasusync: `233${national9}`,
  };
}

export function isValidTimeZone(timeZone: string | undefined | null): boolean {
  if (!timeZone || typeof timeZone !== 'string') return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: timeZone.trim() });
    return true;
  } catch {
    return false;
  }
}

export function resolveTimeZone(timeZone: string | undefined | null): string {
  const candidate = (timeZone ?? '').trim();
  return isValidTimeZone(candidate) ? candidate : DEFAULT_BUSINESS_TIMEZONE;
}

export function isValidDailyReportTime(value: string | undefined | null): boolean {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim());
}

export interface LocalTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateStr: string; // YYYY-MM-DD
  monthKey: string; // YYYY-MM
  timeStr: string; // HH:MM
}

export function getLocalTimeParts(date: Date, timeZone: string): LocalTimeParts {
  const tz = resolveTimeZone(timeZone);
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((p) => p.type === type)?.value ?? '0';
    return Number.parseInt(raw, 10);
  };
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour') % 24;
  const minute = get('minute');
  const second = get('second');

  const pad2 = (n: number) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr: `${year}-${pad2(month)}-${pad2(day)}`,
    monthKey: `${year}-${pad2(month)}`,
    timeStr: `${pad2(hour)}:${pad2(minute)}`,
  };
}

/**
 * Convert a wall-clock YYYY-MM-DD HH:MM:SS in `timeZone` to an exact UTC Date.
 */
export function zonedWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  timeZone = DEFAULT_BUSINESS_TIMEZONE,
): Date {
  const tz = resolveTimeZone(timeZone);
  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  let utcGuessMs = targetWallMs;
  for (let i = 0; i < 4; i += 1) {
    const lp = getLocalTimeParts(new Date(utcGuessMs), tz);
    const actualWallMs = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, lp.second);
    const diff = targetWallMs - actualWallMs;
    if (diff === 0) break;
    utcGuessMs += diff;
  }
  return new Date(utcGuessMs);
}

export function getDayUtcWindow(
  dateStr: string,
  timeZone = DEFAULT_BUSINESS_TIMEZONE,
): { startIso: string; endIso: string; dateStr: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    throw new Error(`Invalid date string "${dateStr}". Expected YYYY-MM-DD.`);
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);

  const start = zonedWallClockToUtc(year, month, day, 0, 0, 0, timeZone);
  const nextCal = new Date(Date.UTC(year, month - 1, day + 1));
  const end = zonedWallClockToUtc(
    nextCal.getUTCFullYear(),
    nextCal.getUTCMonth() + 1,
    nextCal.getUTCDate(),
    0,
    0,
    0,
    timeZone,
  );
  return { startIso: start.toISOString(), endIso: end.toISOString(), dateStr };
}

export function getMonthUtcWindow(
  monthKey: string,
  timeZone = DEFAULT_BUSINESS_TIMEZONE,
): { startIso: string; endIso: string; monthKey: string; monthLabel: string } {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey.trim());
  if (!match) {
    throw new Error(`Invalid month key "${monthKey}". Expected YYYY-MM.`);
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const start = zonedWallClockToUtc(year, month, 1, 0, 0, 0, timeZone);

  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const end = zonedWallClockToUtc(nextYear, nextMonth, 1, 0, 0, 0, timeZone);

  const monthLabel = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: resolveTimeZone(timeZone),
  }).format(new Date(Date.UTC(year, month - 1, 15, 12, 0, 0)));

  return { startIso: start.toISOString(), endIso: end.toISOString(), monthKey, monthLabel };
}

export function getPreviousMonthKey(now: Date, timeZone = DEFAULT_BUSINESS_TIMEZONE): string {
  const { year, month } = getLocalTimeParts(now, timeZone);
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  return `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
}

export function getPreviousDayKey(now: Date, timeZone = DEFAULT_BUSINESS_TIMEZONE): string {
  const { year, month, day } = getLocalTimeParts(now, timeZone);
  const prev = new Date(Date.UTC(year, month - 1, day - 1));
  return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}-${String(
    prev.getUTCDate(),
  ).padStart(2, '0')}`;
}

export function formatSmsDateTime(iso: string, timeZone = DEFAULT_BUSINESS_TIMEZONE): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const lp = getLocalTimeParts(new Date(ms), timeZone);
  return `${lp.dateStr} ${lp.timeStr}`;
}

/**
 * Attribute a sale's `total_amount` cleanly into Cash / Mobile Money / Card / Other
 * in integer pesewas, supporting split tenders without dropping or double-counting.
 */
export function allocateSalePaymentPesewas(sale: Pick<Sale, 'payment_method' | 'total_amount' | 'payment_details'>): {
  cash: number;
  mobileMoney: number;
  card: number;
  other: number;
} {
  const totalP = Math.max(0, toPesewas(sale.total_amount));
  if (totalP === 0) return { cash: 0, mobileMoney: 0, card: 0, other: 0 };

  switch (sale.payment_method) {
    case 'cash':
      return { cash: totalP, mobileMoney: 0, card: 0, other: 0 };
    case 'mobile_money':
      return { cash: 0, mobileMoney: totalP, card: 0, other: 0 };
    case 'card':
      return { cash: 0, mobileMoney: 0, card: totalP, other: 0 };
    case 'split': {
      const d = sale.payment_details;
      const cashP = Math.max(0, toPesewas(d?.cash_amount));
      const momoP = Math.max(0, toPesewas(d?.momo_amount));
      const cardP = Math.max(0, toPesewas(d?.card_amount));
      const extraP =
        Math.max(0, toPesewas(d?.bank_transfer_amount)) + Math.max(0, toPesewas(d?.other_amount));
      const sumP = cashP + momoP + cardP + extraP;
      if (sumP > 0) {
        const diff = totalP - sumP;
        return {
          cash: cashP,
          mobileMoney: momoP,
          card: cardP,
          other: Math.max(0, extraP + diff),
        };
      }
      return { cash: 0, mobileMoney: 0, card: 0, other: totalP };
    }
    case 'bank_transfer':
    case 'other':
    default:
      return { cash: 0, mobileMoney: 0, card: 0, other: totalP };
  }
}

function toBreakdownFromPesewas(p: {
  cash: number;
  mobileMoney: number;
  card: number;
  other: number;
}): PaymentBreakdown {
  return {
    cash: fromPesewas(p.cash),
    mobileMoney: fromPesewas(p.mobileMoney),
    card: fromPesewas(p.card),
    other: fromPesewas(p.other),
  };
}

function saleBelongsToShift(sale: Sale, shift: CashRegisterShift, shiftEndIso: string): boolean {
  if (sale.tenant_id !== shift.tenant_id) return false;
  if (sale.shift_id) return sale.shift_id === shift.id;
  // Fallback for legacy sales minted before `shift_id` was recorded
  return (
    sale.cashier_id === shift.cashier_id &&
    sale.created_at >= shift.start_time &&
    sale.created_at <= shiftEndIso
  );
}

function expenseBelongsToShift(expense: Expense, shift: CashRegisterShift, shiftEndIso: string): boolean {
  if (expense.tenant_id !== shift.tenant_id) return false;
  if (expense.shift_id) return expense.shift_id === shift.id;
  return expense.created_at >= shift.start_time && expense.created_at <= shiftEndIso;
}

export function calculateShiftClosingReport(params: {
  tenantId: string;
  businessName: string;
  currency?: string;
  shift: CashRegisterShift;
  sales: Sale[];
  expenses: Expense[];
  cashMovements: CashMovement[];
}): ShiftClosingFinancialReport {
  const { tenantId, businessName, shift, sales, expenses, cashMovements } = params;
  const currency = params.currency || 'GHS';
  const shiftEndTime = shift.end_time || new Date().toISOString();

  let grossP = 0;
  let discountP = 0;
  let refundP = 0;
  let cashRefundP = 0;
  let completedTransactions = 0;
  let refundedTransactions = 0;
  const completedPaymentsP = { cash: 0, mobileMoney: 0, card: 0, other: 0 };

  for (const sale of sales) {
    if (!saleBelongsToShift(sale, shift, shiftEndTime)) continue;
    if (sale.status === 'voided') continue;

    grossP += toPesewas(sale.subtotal);
    discountP += toPesewas(sale.discount_amount);

    const alloc = allocateSalePaymentPesewas(sale);
    if (sale.status === 'refunded') {
      refundedTransactions += 1;
      refundP += toPesewas(sale.total_amount);
      cashRefundP += alloc.cash;
    } else if (sale.status === 'completed') {
      completedTransactions += 1;
      completedPaymentsP.cash += alloc.cash;
      completedPaymentsP.mobileMoney += alloc.mobileMoney;
      completedPaymentsP.card += alloc.card;
      completedPaymentsP.other += alloc.other;
    }
  }

  let shiftExpensesP = 0;
  let cashExpensesP = 0;
  for (const exp of expenses) {
    if (!expenseBelongsToShift(exp, shift, shiftEndTime)) continue;
    const amtP = Math.max(0, toPesewas(exp.amount));
    shiftExpensesP += amtP;
    const method = (exp.payment_method || 'cash').toLowerCase();
    if (method === 'cash') {
      cashExpensesP += amtP;
    }
  }

  let cashInP = 0;
  let cashOutP = 0;
  for (const mv of cashMovements) {
    if (mv.tenant_id !== tenantId || mv.shift_id !== shift.id) continue;
    const amtP = Math.max(0, toPesewas(mv.amount));
    if (mv.type === 'cash_in') cashInP += amtP;
    else cashOutP += amtP;
  }

  const openingP = toPesewas(shift.opening_cash);
  // Note: `completedPaymentsP.cash` already equals (grossCashSales - cashRefunds).
  // So Opening + completedPaymentsP.cash - cashExpenses - cashOut + cashIn
  // equals Opening + GrossCashSales - CashRefunds - CashExpenses - CashOut + CashIn.
  const expectedClosingP = openingP + completedPaymentsP.cash - cashExpensesP - cashOutP + cashInP;
  const actualCountedP = toPesewas(shift.closing_cash ?? 0);
  const diffP = actualCountedP - expectedClosingP;
  const netSalesP = Math.max(0, grossP - discountP - refundP);

  const reconciliationStatus: 'shortage' | 'surplus' | 'balanced' =
    diffP < 0 ? 'shortage' : diffP > 0 ? 'surplus' : 'balanced';

  return {
    tenantId,
    businessName,
    currency,
    shiftId: shift.id,
    cashierId: shift.cashier_id,
    cashierName: shift.cashier_name || 'Cashier',
    shiftStartTime: shift.start_time,
    shiftEndTime,
    openingCash: fromPesewas(openingP),
    grossSales: fromPesewas(grossP),
    discounts: fromPesewas(discountP),
    refunds: fromPesewas(refundP),
    netSales: fromPesewas(netSalesP),
    payments: toBreakdownFromPesewas(completedPaymentsP),
    completedTransactions,
    refundedTransactions,
    shiftExpenses: fromPesewas(shiftExpensesP),
    cashExpenses: fromPesewas(cashExpensesP),
    cashRefunds: fromPesewas(cashRefundP),
    cashPaidIn: fromPesewas(cashInP),
    cashPaidOut: fromPesewas(cashOutP),
    expectedClosingCash: fromPesewas(expectedClosingP),
    actualCashCounted: fromPesewas(actualCountedP),
    cashDifference: fromPesewas(diffP),
    reconciliationStatus,
  };
}

function resolveSaleCostPesewas(
  sale: Sale,
  productsById: Map<string, Product>,
): { reliable: boolean; costP: number } {
  const items = Array.isArray(sale.items) ? sale.items : [];
  if (items.length === 0) {
    const fallbackP = toPesewas(sale.cost_amount);
    if (fallbackP > 0) return { reliable: true, costP: fallbackP };
    return { reliable: false, costP: 0 };
  }

  let totalCostP = 0;
  for (const item of items) {
    const qty = Number(item.quantity) || 0;
    if (qty <= 0) continue;
    let unitCost = Number(item.cost_price);
    if (!Number.isFinite(unitCost) || unitCost <= 0) {
      const prod = productsById.get(item.product_id);
      if (prod) {
        const candidate = prod.avg_cost && prod.avg_cost > 0 ? prod.avg_cost : prod.cost_price;
        if (Number.isFinite(candidate) && candidate > 0) {
          unitCost = candidate;
        }
      }
    }
    if (!Number.isFinite(unitCost) || unitCost <= 0) {
      return { reliable: false, costP: 0 };
    }
    totalCostP += Math.round(unitCost * qty * 100);
  }
  return { reliable: true, costP: totalCostP };
}

function inIsoWindow(iso: string | undefined | null, startIso: string, endIso: string): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return false;
  return ms >= Date.parse(startIso) && ms < Date.parse(endIso);
}

function expenseInWindow(
  expense: Expense,
  startIso: string,
  endIso: string,
  windowStartLocalDate: string,
  windowEndLocalDateExclusive: string,
): boolean {
  // Prefer created_at timestamp when available and valid; fall back to expense_date string
  if (expense.created_at && Number.isFinite(Date.parse(expense.created_at))) {
    return inIsoWindow(expense.created_at, startIso, endIso);
  }
  const d = (expense.expense_date || '').slice(0, 10);
  return d >= windowStartLocalDate && d < windowEndLocalDateExclusive;
}

export function calculateDailySummaryReport(params: {
  tenantId: string;
  businessName: string;
  currency?: string;
  reportDate: string; // YYYY-MM-DD in business timezone
  timeZone?: string;
  sales: Sale[];
  expenses: Expense[];
  shifts: CashRegisterShift[];
  products?: Product[];
}): DailyFinancialReport {
  const tz = resolveTimeZone(params.timeZone);
  const currency = params.currency || 'GHS';
  const { startIso, endIso } = getDayUtcWindow(params.reportDate, tz);
  const nextLocalDate = getLocalTimeParts(new Date(Date.parse(endIso) + 1000), tz).dateStr;

  const productsById = new Map<string, Product>();
  for (const p of params.products ?? []) {
    productsById.set(p.id, p);
  }

  let grossP = 0;
  let discountP = 0;
  let refundP = 0;
  let cogsP = 0;
  let cogsComplete = true;
  let completedTransactions = 0;
  let refundedTransactions = 0;
  const paymentsP = { cash: 0, mobileMoney: 0, card: 0, other: 0 };

  for (const sale of params.sales) {
    if (sale.tenant_id !== params.tenantId) continue;
    if (sale.status === 'voided') continue;
    if (!inIsoWindow(sale.created_at, startIso, endIso)) continue;

    grossP += toPesewas(sale.subtotal);
    discountP += toPesewas(sale.discount_amount);

    if (sale.status === 'refunded') {
      refundedTransactions += 1;
      refundP += toPesewas(sale.total_amount);
    } else if (sale.status === 'completed') {
      completedTransactions += 1;
      const alloc = allocateSalePaymentPesewas(sale);
      paymentsP.cash += alloc.cash;
      paymentsP.mobileMoney += alloc.mobileMoney;
      paymentsP.card += alloc.card;
      paymentsP.other += alloc.other;

      if (cogsComplete) {
        const costCheck = resolveSaleCostPesewas(sale, productsById);
        if (!costCheck.reliable) cogsComplete = false;
        else cogsP += costCheck.costP;
      }
    }
  }

  let expensesP = 0;
  for (const exp of params.expenses) {
    if (exp.tenant_id !== params.tenantId) continue;
    if (!expenseInWindow(exp, startIso, endIso, params.reportDate, nextLocalDate)) continue;
    expensesP += Math.max(0, toPesewas(exp.amount));
  }

  let shiftsClosed = 0;
  for (const sh of params.shifts) {
    if (sh.tenant_id !== params.tenantId || sh.status !== 'closed') continue;
    if (inIsoWindow(sh.end_time, startIso, endIso)) shiftsClosed += 1;
  }

  const netSalesP = Math.max(0, grossP - discountP - refundP);
  const cogsAvailable = completedTransactions === 0 ? true : cogsComplete;

  return {
    tenantId: params.tenantId,
    businessName: params.businessName,
    currency,
    reportDate: params.reportDate,
    timezone: tz,
    periodStartIso: startIso,
    periodEndIso: endIso,
    grossSales: fromPesewas(grossP),
    discounts: fromPesewas(discountP),
    refunds: fromPesewas(refundP),
    netSales: fromPesewas(netSalesP),
    payments: toBreakdownFromPesewas(paymentsP),
    completedTransactions,
    refundedTransactions,
    operatingExpenses: fromPesewas(expensesP),
    shiftsClosed,
    cogsAvailable,
    cogs: cogsAvailable ? fromPesewas(cogsP) : null,
    grossProfit: cogsAvailable ? fromPesewas(netSalesP - cogsP) : null,
  };
}

export function calculateMonthlySummaryReport(params: {
  tenantId: string;
  businessName: string;
  currency?: string;
  monthKey: string; // YYYY-MM in business timezone
  timeZone?: string;
  sales: Sale[];
  expenses: Expense[];
  shifts: CashRegisterShift[];
  cashMovements: CashMovement[];
  products?: Product[];
}): MonthlyFinancialReport {
  const tz = resolveTimeZone(params.timeZone);
  const currency = params.currency || 'GHS';
  const { startIso, endIso, monthLabel } = getMonthUtcWindow(params.monthKey, tz);
  const firstLocalDate = `${params.monthKey}-01`;
  const nextMonthLocalDate = getLocalTimeParts(new Date(Date.parse(endIso) + 1000), tz).dateStr;

  const productsById = new Map<string, Product>();
  for (const p of params.products ?? []) {
    productsById.set(p.id, p);
  }

  let grossP = 0;
  let discountP = 0;
  let refundP = 0;
  let cogsP = 0;
  let cogsComplete = true;
  let completedTransactions = 0;
  let refundedTransactions = 0;
  const paymentsP = { cash: 0, mobileMoney: 0, card: 0, other: 0 };
  const netSalesByDayP = new Map<string, number>();

  for (const sale of params.sales) {
    if (sale.tenant_id !== params.tenantId) continue;
    if (sale.status === 'voided') continue;
    if (!inIsoWindow(sale.created_at, startIso, endIso)) continue;

    grossP += toPesewas(sale.subtotal);
    discountP += toPesewas(sale.discount_amount);

    if (sale.status === 'refunded') {
      refundedTransactions += 1;
      refundP += toPesewas(sale.total_amount);
    } else if (sale.status === 'completed') {
      completedTransactions += 1;
      const alloc = allocateSalePaymentPesewas(sale);
      paymentsP.cash += alloc.cash;
      paymentsP.mobileMoney += alloc.mobileMoney;
      paymentsP.card += alloc.card;
      paymentsP.other += alloc.other;

      const dayKey = getLocalTimeParts(new Date(Date.parse(sale.created_at)), tz).dateStr;
      netSalesByDayP.set(dayKey, (netSalesByDayP.get(dayKey) ?? 0) + toPesewas(sale.total_amount));

      if (cogsComplete) {
        const costCheck = resolveSaleCostPesewas(sale, productsById);
        if (!costCheck.reliable) cogsComplete = false;
        else cogsP += costCheck.costP;
      }
    }
  }

  let expensesP = 0;
  for (const exp of params.expenses) {
    if (exp.tenant_id !== params.tenantId) continue;
    if (!expenseInWindow(exp, startIso, endIso, firstLocalDate, nextMonthLocalDate)) continue;
    expensesP += Math.max(0, toPesewas(exp.amount));
  }

  let shiftsClosed = 0;
  let totalShortageP = 0;
  let totalSurplusP = 0;
  for (const sh of params.shifts) {
    if (sh.tenant_id !== params.tenantId || sh.status !== 'closed') continue;
    if (!inIsoWindow(sh.end_time, startIso, endIso)) continue;
    shiftsClosed += 1;
    const shiftReport = calculateShiftClosingReport({
      tenantId: params.tenantId,
      businessName: params.businessName,
      currency,
      shift: sh,
      sales: params.sales,
      expenses: params.expenses,
      cashMovements: params.cashMovements,
    });
    const diffP = toPesewas(shiftReport.cashDifference);
    if (diffP < 0) totalShortageP += Math.abs(diffP);
    else if (diffP > 0) totalSurplusP += diffP;
  }

  let bestPerformingDay: { date: string; netSales: number } | null = null;
  for (const [date, dayNetP] of netSalesByDayP.entries()) {
    if (!bestPerformingDay || dayNetP > toPesewas(bestPerformingDay.netSales)) {
      bestPerformingDay = { date, netSales: fromPesewas(dayNetP) };
    }
  }

  const netSalesP = Math.max(0, grossP - discountP - refundP);
  const cogsAvailable = completedTransactions === 0 ? true : cogsComplete;
  const grossProfitP = cogsAvailable ? netSalesP - cogsP : null;
  const operatingProfitP = grossProfitP !== null ? grossProfitP - expensesP : null;

  return {
    tenantId: params.tenantId,
    businessName: params.businessName,
    currency,
    monthKey: params.monthKey,
    monthLabel,
    timezone: tz,
    periodStartIso: startIso,
    periodEndIso: endIso,
    grossSales: fromPesewas(grossP),
    discounts: fromPesewas(discountP),
    refunds: fromPesewas(refundP),
    netSales: fromPesewas(netSalesP),
    payments: toBreakdownFromPesewas(paymentsP),
    operatingExpenses: fromPesewas(expensesP),
    cogsAvailable,
    cogs: cogsAvailable ? fromPesewas(cogsP) : null,
    grossProfit: grossProfitP !== null ? fromPesewas(grossProfitP) : null,
    operatingProfit: operatingProfitP !== null ? fromPesewas(operatingProfitP) : null,
    completedTransactions,
    refundedTransactions,
    shiftsClosed,
    totalCashShortage: fromPesewas(totalShortageP),
    totalCashSurplus: fromPesewas(totalSurplusP),
    bestPerformingDay,
  };
}

export function formatShiftClosingSms(
  report: ShiftClosingFinancialReport,
  timeZone = DEFAULT_BUSINESS_TIMEZONE,
): string {
  const m = (v: number) => formatSmsMoney(v, report.currency);
  const statusLine =
    report.reconciliationStatus === 'shortage'
      ? `Variance: ${formatSignedSmsMoney(report.cashDifference, report.currency)} (SHORTAGE)`
      : report.reconciliationStatus === 'surplus'
      ? `Variance: ${formatSignedSmsMoney(report.cashDifference, report.currency)} (SURPLUS)`
      : `Variance: ${m(0)} (BALANCED)`;

  return [
    'SAMTILL POS - SHIFT CLOSING',
    `Shop: ${report.businessName}`,
    `Cashier: ${report.cashierName}`,
    `Opened: ${formatSmsDateTime(report.shiftStartTime, timeZone)}`,
    `Closed: ${formatSmsDateTime(report.shiftEndTime, timeZone)}`,
    `Tx: ${report.completedTransactions} ok, ${report.refundedTransactions} ref`,
    `Gross: ${m(report.grossSales)} | Disc: ${m(report.discounts)} | Ref: ${m(report.refunds)}`,
    `Net Sales: ${m(report.netSales)}`,
    `Pay: Cash ${m(report.payments.cash)}, MoMo ${m(report.payments.mobileMoney)}, Card ${m(report.payments.card)}, Other ${m(report.payments.other)}`,
    `Float: ${m(report.openingCash)} | Exp: ${m(report.shiftExpenses)} (Cash ${m(report.cashExpenses)})`,
    `Cash In/Out: +${m(report.cashPaidIn)} / -${m(report.cashPaidOut)}`,
    `Expected Cash: ${m(report.expectedClosingCash)}`,
    `Counted Cash: ${m(report.actualCashCounted)}`,
    statusLine,
  ].join('\n');
}

export function formatDailySummarySms(report: DailyFinancialReport): string {
  const m = (v: number) => formatSmsMoney(v, report.currency);
  const profitLine =
    report.cogsAvailable && report.grossProfit !== null
      ? `Gross Profit: ${m(report.grossProfit)}`
      : 'Gross Profit: N/A (cost data incomplete)';

  return [
    'SAMTILL POS - DAILY SUMMARY',
    `Shop: ${report.businessName}`,
    `Date: ${report.reportDate} (${report.timezone})`,
    `Shifts Closed: ${report.shiftsClosed} | Tx: ${report.completedTransactions} ok, ${report.refundedTransactions} ref`,
    `Gross: ${m(report.grossSales)} | Disc: ${m(report.discounts)} | Ref: ${m(report.refunds)}`,
    `Net Sales: ${m(report.netSales)}`,
    `Pay: Cash ${m(report.payments.cash)}, MoMo ${m(report.payments.mobileMoney)}, Card ${m(report.payments.card)}, Other ${m(report.payments.other)}`,
    `Expenses: ${m(report.operatingExpenses)}`,
    profitLine,
  ].join('\n');
}

export function formatMonthlySummarySms(report: MonthlyFinancialReport): string {
  const m = (v: number) => formatSmsMoney(v, report.currency);
  const profitLines =
    report.cogsAvailable && report.grossProfit !== null && report.operatingProfit !== null
      ? `COGS: ${m(report.cogs ?? 0)} | Gross Profit: ${m(report.grossProfit)} | Op Profit: ${m(report.operatingProfit)}`
      : 'Profit: N/A (cost data incomplete)';
  const bestDayLine = report.bestPerformingDay
    ? `Best Day: ${report.bestPerformingDay.date} (${m(report.bestPerformingDay.netSales)})`
    : 'Best Day: None';

  return [
    'SAMTILL POS - MONTHLY REPORT',
    `Shop: ${report.businessName}`,
    `Period: ${report.monthLabel} (${report.monthKey})`,
    `Shifts: ${report.shiftsClosed} | Tx: ${report.completedTransactions} ok, ${report.refundedTransactions} ref`,
    `Gross: ${m(report.grossSales)} | Disc: ${m(report.discounts)} | Ref: ${m(report.refunds)}`,
    `Net Sales: ${m(report.netSales)}`,
    `Pay: Cash ${m(report.payments.cash)}, MoMo ${m(report.payments.mobileMoney)}, Card ${m(report.payments.card)}, Other ${m(report.payments.other)}`,
    `Expenses: ${m(report.operatingExpenses)}`,
    profitLines,
    `Cash Variance: Shortage ${m(report.totalCashShortage)} | Surplus ${m(report.totalCashSurplus)}`,
    bestDayLine,
  ].join('\n');
}

export function formatTestSms(
  businessName: string,
  recipientPhone: string,
  nowIso: string,
  timeZone = DEFAULT_BUSINESS_TIMEZONE,
): string {
  return [
    'SAMTILL POS - TEST SMS',
    `Shop: ${businessName}`,
    `Recipient: ${recipientPhone}`,
    `Time: ${formatSmsDateTime(nowIso, timeZone)}`,
    'Automated SasuSync SMS reporting is connected and active.',
  ].join('\n');
}

/**
 * Split a multi-line SMS cleanly on line boundaries so every part stays <= maxChars
 * (600 chars by default, safely under SasuSync's 650-char limit) without truncating numbers.
 */
export function splitSmsMessage(body: string, maxChars = MAX_SMS_PART_CHARS): string[] {
  const trimmed = body.trim();
  if (!trimmed) return [''];
  if (trimmed.length <= maxChars) return [trimmed];

  const lines = trimmed.split('\n');
  const reserveHeader = 14; // "[Part 10/10]\n"
  const budget = Math.max(80, maxChars - reserveHeader);

  const chunks: string[] = [];
  let current = '';

  const flush = () => {
    if (current) {
      chunks.push(current);
      current = '';
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!current) {
      if (line.length <= budget) {
        current = line;
      } else {
        // Hard-wrap an abnormally long single line cleanly
        for (let i = 0; i < line.length; i += budget) {
          chunks.push(line.slice(i, i + budget));
        }
      }
      continue;
    }

    if (current.length + 1 + line.length <= budget) {
      current = `${current}\n${line}`;
    } else {
      flush();
      if (line.length <= budget) {
        current = line;
      } else {
        for (let i = 0; i < line.length; i += budget) {
          chunks.push(line.slice(i, i + budget));
        }
      }
    }
  }
  flush();

  if (chunks.length <= 1) return chunks;
  return chunks.map((chunk, idx) => `[Part ${idx + 1}/${chunks.length}]\n${chunk}`);
}
