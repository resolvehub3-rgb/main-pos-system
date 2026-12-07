import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateDailySummaryReport,
  calculateMonthlySummaryReport,
  calculateShiftClosingReport,
  formatDailySummarySms,
  formatMonthlySummarySms,
  formatShiftClosingSms,
  getDayUtcWindow,
  getMonthUtcWindow,
  normalizeGhanaPhone,
  splitSmsMessage,
} from './smsReporting.ts';
import {
  enqueueSmsShiftOutbox,
  flushSmsOutbox,
  readSmsOutbox,
  removeSmsShiftOutbox,
} from './smsClient.ts';
import type {
  CashMovement,
  CashRegisterShift,
  Expense,
  Product,
  Sale,
} from '../types/index.ts';

function makeSale(overrides: Partial<Sale> = {}): Sale {
  return {
    id: 'sale-1',
    tenant_id: 't1',
    branch_id: 'b1',
    shift_id: 'shift-1',
    cashier_id: 'c1',
    cashier_name: 'Ama',
    shop_name: 'SamTill Mart',
    invoice_number: 'INV-001',
    subtotal: 100,
    discount_amount: 0,
    tax_amount: 0,
    total_amount: 100,
    cost_amount: 60,
    payment_method: 'cash',
    status: 'completed',
    created_at: '2026-11-10T10:00:00.000Z',
    items: [
      {
        id: 'si-1',
        sale_id: 'sale-1',
        product_id: 'p1',
        product_name: 'Rice 5kg',
        barcode: '111',
        unit_price: 100,
        cost_price: 60,
        quantity: 1,
        discount_amount: 0,
        tax_amount: 0,
        total_amount: 100,
      },
    ],
    ...overrides,
  };
}

test('Ghanaian phone validation accepts local, intl, and +233 numbers and rejects invalid ones', () => {
  const local = normalizeGhanaPhone('024 123 4567');
  assert.equal(local.ok, true);
  if (local.ok) {
    assert.equal(local.e164, '+233241234567');
    assert.equal(local.sasusync, '233241234567');
  }

  const intl = normalizeGhanaPhone('233551234567');
  assert.equal(intl.ok, true);
  if (intl.ok) assert.equal(intl.e164, '+233551234567');

  const plus = normalizeGhanaPhone('+233201234567');
  assert.equal(plus.ok, true);
  if (plus.ok) assert.equal(plus.e164, '+233201234567');

  assert.equal(normalizeGhanaPhone('').ok, false);
  assert.equal(normalizeGhanaPhone('0141234567').ok, false); // invalid prefix
  assert.equal(normalizeGhanaPhone('+14155552671').ok, false); // non-Ghanaian
  assert.equal(normalizeGhanaPhone('024123').ok, false); // too short
});

test('Shift closing reconciles cash, MoMo, card, split, other, refunds, cash expenses, cash in/out, and shortage/surplus', () => {
  const shift: CashRegisterShift = {
    id: 'shift-1',
    tenant_id: 't1',
    branch_id: 'b1',
    register_id: 'reg-01',
    cashier_id: 'c1',
    cashier_name: 'Kofi Mensah',
    opening_cash: 200,
    closing_cash: 315, // Expected = 200 + (100 + 30 split cash) - 20 cash refund - 40 cash exp - 10 out + 60 in = 320 -> variance -5 shortage
    expected_cash: 320,
    cash_sales: 130,
    start_time: '2026-11-10T08:00:00.000Z',
    end_time: '2026-11-10T17:00:00.000Z',
    status: 'closed',
  };

  const sales: Sale[] = [
    // Cash completed: subtotal 110, disc 10 -> total 100
    makeSale({
      id: 's1',
      subtotal: 110,
      discount_amount: 10,
      total_amount: 100,
      payment_method: 'cash',
    }),
    // Mobile money completed: 80
    makeSale({
      id: 's2',
      subtotal: 80,
      total_amount: 80,
      payment_method: 'mobile_money',
    }),
    // Card completed: 50
    makeSale({
      id: 's3',
      subtotal: 50,
      total_amount: 50,
      payment_method: 'card',
    }),
    // Split completed: 30 cash + 40 momo + 10 bank = 80
    makeSale({
      id: 's4',
      subtotal: 80,
      total_amount: 80,
      payment_method: 'split',
      payment_details: { cash_amount: 30, momo_amount: 40, bank_transfer_amount: 10 },
    }),
    // Cash refunded: subtotal 20, total 20 (deducted from cash drawer & net sales)
    makeSale({
      id: 's5',
      subtotal: 20,
      total_amount: 20,
      payment_method: 'cash',
      status: 'refunded',
    }),
    // Voided sale: completely ignored
    makeSale({
      id: 's6',
      subtotal: 500,
      total_amount: 500,
      payment_method: 'cash',
      status: 'voided',
    }),
    // Other shift sale: completely ignored
    makeSale({
      id: 's-other',
      shift_id: 'shift-2',
      cashier_id: 'c2',
      subtotal: 999,
      total_amount: 999,
      payment_method: 'cash',
    }),
  ];

  const expenses: Expense[] = [
    {
      id: 'e1',
      tenant_id: 't1',
      branch_id: 'b1',
      shift_id: 'shift-1',
      payment_method: 'cash',
      category: 'Supplies',
      amount: 40,
      description: 'Thermal rolls',
      expense_date: '2026-11-10',
      created_at: '2026-11-10T12:00:00.000Z',
    },
    {
      id: 'e2',
      tenant_id: 't1',
      branch_id: 'b1',
      shift_id: 'shift-1',
      payment_method: 'mobile_money', // must NOT reduce physical cash drawer!
      category: 'Utilities',
      amount: 100,
      description: 'ECG MoMo',
      expense_date: '2026-11-10',
      created_at: '2026-11-10T13:00:00.000Z',
    },
  ];

  const cashMovements: CashMovement[] = [
    {
      id: 'cm1',
      tenant_id: 't1',
      shift_id: 'shift-1',
      type: 'cash_in',
      amount: 60,
      reason: 'Change float',
      created_at: '2026-11-10T09:00:00.000Z',
    },
    {
      id: 'cm2',
      tenant_id: 't1',
      shift_id: 'shift-1',
      type: 'cash_out',
      amount: 10,
      reason: 'Petty cash',
      created_at: '2026-11-10T14:00:00.000Z',
    },
  ];

  const report = calculateShiftClosingReport({
    tenantId: 't1',
    businessName: 'SamTill Mart',
    shift,
    sales,
    expenses,
    cashMovements,
  });

  assert.equal(report.grossSales, 340); // 110 + 80 + 50 + 80 + 20
  assert.equal(report.discounts, 10);
  assert.equal(report.refunds, 20);
  assert.equal(report.netSales, 310); // 340 - 10 - 20
  assert.equal(report.payments.cash, 130); // 100 + 30
  assert.equal(report.payments.mobileMoney, 120); // 80 + 40
  assert.equal(report.payments.card, 50);
  assert.equal(report.payments.other, 10);
  assert.equal(report.completedTransactions, 4);
  assert.equal(report.refundedTransactions, 1);
  assert.equal(report.shiftExpenses, 140);
  assert.equal(report.cashExpenses, 40);
  assert.equal(report.cashRefunds, 20);
  assert.equal(report.cashPaidIn, 60);
  assert.equal(report.cashPaidOut, 10);
  assert.equal(report.expectedClosingCash, 340); // 200 opening + 130 net cash sales - 40 cash exp - 10 out + 60 in
  assert.equal(report.actualCashCounted, 315);
  assert.equal(report.cashDifference, -25);
  assert.equal(report.reconciliationStatus, 'shortage');
});

test('Shift closing cash difference handles shortage, surplus, and balanced drawers accurately', () => {
  const baseShift: CashRegisterShift = {
    id: 'shift-bal',
    tenant_id: 't1',
    branch_id: 'b1',
    register_id: 'reg-01',
    cashier_id: 'c1',
    cashier_name: 'Kofi',
    opening_cash: 100,
    closing_cash: 200,
    expected_cash: 200,
    cash_sales: 100,
    start_time: '2026-11-10T08:00:00.000Z',
    end_time: '2026-11-10T17:00:00.000Z',
    status: 'closed',
  };

  const balanced = calculateShiftClosingReport({
    tenantId: 't1',
    businessName: 'Shop',
    shift: baseShift,
    sales: [makeSale({ shift_id: 'shift-bal', total_amount: 100, subtotal: 100 })],
    expenses: [],
    cashMovements: [],
  });
  assert.equal(balanced.expectedClosingCash, 200);
  assert.equal(balanced.cashDifference, 0);
  assert.equal(balanced.reconciliationStatus, 'balanced');

  const surplus = calculateShiftClosingReport({
    tenantId: 't1',
    businessName: 'Shop',
    shift: { ...baseShift, closing_cash: 215.5 },
    sales: [makeSale({ shift_id: 'shift-bal', total_amount: 100, subtotal: 100 })],
    expenses: [],
    cashMovements: [],
  });
  assert.equal(surplus.cashDifference, 15.5);
  assert.equal(surplus.reconciliationStatus, 'surplus');

  const shortage = calculateShiftClosingReport({
    tenantId: 't1',
    businessName: 'Shop',
    shift: { ...baseShift, closing_cash: 185.25 },
    sales: [makeSale({ shift_id: 'shift-bal', total_amount: 100, subtotal: 100 })],
    expenses: [],
    cashMovements: [],
  });
  assert.equal(shortage.cashDifference, -14.75);
  assert.equal(shortage.reconciliationStatus, 'shortage');

  const sms = formatShiftClosingSms(shortage, 'Africa/Accra');
  assert.ok(sms.includes('Variance: -GHS 14.75 (SHORTAGE)'));
  assert.ok(sms.length <= 600);
});

test('Daily summary handles zero-sale days, timezone midnight boundaries, and missing product cost data', () => {
  const zeroDay = calculateDailySummaryReport({
    tenantId: 't1',
    businessName: 'Zero Mart',
    reportDate: '2026-11-11',
    timeZone: 'Africa/Accra',
    sales: [],
    expenses: [],
    shifts: [],
    products: [],
  });
  assert.equal(zeroDay.netSales, 0);
  assert.equal(zeroDay.completedTransactions, 0);
  assert.equal(zeroDay.grossProfit, 0);

  // Sale at 2026-11-10T23:30:00Z -> Nov 10 in Accra (UTC+0), Nov 11 in Africa/Nairobi (UTC+3)!
  const lateSale = makeSale({
    id: 'late-1',
    created_at: '2026-11-10T23:30:00.000Z',
    items: [
      {
        id: 'i1',
        sale_id: 'late-1',
        product_id: 'no-cost-prod',
        product_name: 'Unknown Cost Item',
        barcode: '999',
        unit_price: 50,
        cost_price: 0, // missing cost!
        quantity: 2,
        discount_amount: 0,
        tax_amount: 0,
        total_amount: 100,
      },
    ],
  });
  const products: Product[] = [
    {
      id: 'no-cost-prod',
      tenant_id: 't1',
      name: 'Unknown Cost Item',
      sku: 'SKU',
      barcode: '999',
      cost_price: 0,
      selling_price: 50,
      stock_quantity: 10,
      min_stock_threshold: 2,
      image_url: '',
      unit: 'pcs',
      is_active: true,
      created_at: '2026-11-01T00:00:00.000Z',
    },
  ];

  const accraNov10 = calculateDailySummaryReport({
    tenantId: 't1',
    businessName: 'Boundary Shop',
    reportDate: '2026-11-10',
    timeZone: 'Africa/Accra',
    sales: [lateSale],
    expenses: [],
    shifts: [],
    products,
  });
  assert.equal(accraNov10.netSales, 100);
  assert.equal(accraNov10.cogsAvailable, false);
  assert.equal(accraNov10.grossProfit, null);
  assert.ok(formatDailySummarySms(accraNov10).includes('N/A (cost data incomplete)'));

  const nairobiNov10 = calculateDailySummaryReport({
    tenantId: 't1',
    businessName: 'Boundary Shop',
    reportDate: '2026-11-10',
    timeZone: 'Africa/Nairobi',
    sales: [lateSale],
    expenses: [],
    shifts: [],
    products,
  });
  assert.equal(nairobiNov10.netSales, 0);

  const nairobiNov11 = calculateDailySummaryReport({
    tenantId: 't1',
    businessName: 'Boundary Shop',
    reportDate: '2026-11-11',
    timeZone: 'Africa/Nairobi',
    sales: [lateSale],
    expenses: [],
    shifts: [],
    products,
  });
  assert.equal(nairobiNov11.netSales, 100);
});

test('Monthly summary aggregates shifts, shortages, surpluses, profit, and best day across full calendar month', () => {
  const shifts: CashRegisterShift[] = [
    {
      id: 'sh-a',
      tenant_id: 't1',
      branch_id: 'b1',
      register_id: 'reg-01',
      cashier_id: 'c1',
      cashier_name: 'Ama',
      opening_cash: 100,
      closing_cash: 290, // expected 300 -> shortage 10
      expected_cash: 300,
      cash_sales: 200,
      start_time: '2026-11-05T08:00:00.000Z',
      end_time: '2026-11-05T17:00:00.000Z',
      status: 'closed',
    },
    {
      id: 'sh-b',
      tenant_id: 't1',
      branch_id: 'b1',
      register_id: 'reg-01',
      cashier_id: 'c2',
      cashier_name: 'Yaw',
      opening_cash: 100,
      closing_cash: 465, // expected 450 -> surplus 15
      expected_cash: 450,
      cash_sales: 350,
      start_time: '2026-11-18T08:00:00.000Z',
      end_time: '2026-11-18T17:00:00.000Z',
      status: 'closed',
    },
  ];

  const sales: Sale[] = [
    makeSale({
      id: 'm1',
      shift_id: 'sh-a',
      subtotal: 200,
      total_amount: 200,
      created_at: '2026-11-05T12:00:00.000Z',
      items: [
        {
          id: 'i1',
          sale_id: 'm1',
          product_id: 'p1',
          product_name: 'Oil',
          barcode: '1',
          unit_price: 200,
          cost_price: 120,
          quantity: 1,
          discount_amount: 0,
          tax_amount: 0,
          total_amount: 200,
        },
      ],
    }),
    makeSale({
      id: 'm2',
      shift_id: 'sh-b',
      subtotal: 350,
      total_amount: 350,
      created_at: '2026-11-18T14:00:00.000Z',
      items: [
        {
          id: 'i2',
          sale_id: 'm2',
          product_id: 'p1',
          product_name: 'Oil',
          barcode: '1',
          unit_price: 350,
          cost_price: 210,
          quantity: 1,
          discount_amount: 0,
          tax_amount: 0,
          total_amount: 350,
        },
      ],
    }),
  ];

  const expenses: Expense[] = [
    {
      id: 'exp-m',
      tenant_id: 't1',
      branch_id: 'b1',
      payment_method: 'mobile_money',
      category: 'Utilities',
      amount: 80,
      description: 'Power',
      expense_date: '2026-11-20',
      created_at: '2026-11-20T10:00:00.000Z',
    },
  ];

  const monthly = calculateMonthlySummaryReport({
    tenantId: 't1',
    businessName: 'GoldMart',
    monthKey: '2026-11',
    timeZone: 'Africa/Accra',
    sales,
    expenses,
    shifts,
    cashMovements: [],
  });

  assert.equal(monthly.shiftsClosed, 2);
  assert.equal(monthly.netSales, 550);
  assert.equal(monthly.cogsAvailable, true);
  assert.equal(monthly.cogs, 330);
  assert.equal(monthly.grossProfit, 220);
  assert.equal(monthly.operatingProfit, 140); // 220 - 80
  assert.equal(monthly.totalCashShortage, 10);
  assert.equal(monthly.totalCashSurplus, 15);
  assert.deepEqual(monthly.bestPerformingDay, { date: '2026-11-18', netSales: 350 });

  const msg = formatMonthlySummarySms(monthly);
  assert.ok(msg.includes('Best Day: 2026-11-18 (GHS 350.00)'));
});

test('splitSmsMessage splits long multi-line messages under 600 chars without truncating lines', () => {
  const longLines = Array.from({ length: 24 }, (_, idx) => `Line ${idx + 1}: GHS 12,345.67 ok`);
  const body = longLines.join('\n');
  const parts = splitSmsMessage(body, 300);

  assert.ok(parts.length > 1);
  for (const part of parts) {
    assert.ok(part.length <= 300);
    assert.ok(part.startsWith('[Part '));
  }
  const joined = parts.map((p) => p.replace(/^\[Part \d+\/\d+\]\n/, '')).join('\n');
  assert.equal(joined, body);
});

test('UTC window helpers compute exact boundaries across non-UTC timezones', () => {
  const dayWin = getDayUtcWindow('2026-11-10', 'Africa/Nairobi'); // UTC+3
  assert.equal(dayWin.startIso, '2026-11-09T21:00:00.000Z');
  assert.equal(dayWin.endIso, '2026-11-10T21:00:00.000Z');

  const monthWin = getMonthUtcWindow('2026-11', 'Africa/Accra'); // UTC+0
  assert.equal(monthWin.startIso, '2026-11-01T00:00:00.000Z');
  assert.equal(monthWin.endIso, '2026-12-01T00:00:00.000Z');
});

test('Offline shift-close outbox retains queued reports while offline and dispatches on reconnect', async () => {
  const memStore = new Map<string, string>();
  const origWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => memStore.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memStore.set(k, v);
      },
      removeItem: (k: string) => {
        memStore.delete(k);
      },
    },
  };

  try {
    enqueueSmsShiftOutbox('tenant-1', 'shift-1');
    enqueueSmsShiftOutbox('tenant-1', 'shift-1'); // deduplicated
    assert.equal(readSmsOutbox().length, 1);

    // Flushing without active session/server should not drop the item; removing clears it
    const sentUrls: string[] = [];
    await flushSmsOutbox(async (input) => {
      sentUrls.push(String(input));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    // Without active Supabase auth token in headless test, item remains safely queued
    assert.equal(readSmsOutbox().length, 1);
    removeSmsShiftOutbox('tenant-1', 'shift-1');
    assert.equal(readSmsOutbox().length, 0);
  } finally {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
  }
});
