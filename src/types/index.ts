export type UserRole = 'super_admin' | 'shop_owner' | 'cashier';

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  logo_url?: string;
  phone: string;
  email: string;
  address: string;
  /**
   * Owner-edited note printed at the foot of every receipt.
   *
   * `undefined` = never edited, so the app prints its built-in default note;
   * `''` = the owner cleared it on purpose and no footer line is printed.
   */
  receipt_footer?: string;
  tax_number?: string;
  currency: string;
  is_active: boolean;
  subscription_status: 'active' | 'trial' | 'past_due' | 'suspended' | 'expired';
  subscription_plan_code?: string | null;
  subscription_started_at?: string | null;
  subscription_expires_at?: string | null;
  timezone?: string;
  created_at: string;
}

export interface Branch {
  id: string;
  tenant_id: string;
  name: string;
  code: string;
  address: string;
  phone?: string;
  is_main: boolean;
  is_active: boolean;
}

export interface ProductCategory {
  id: string;
  tenant_id: string;
  name: string;
  description?: string;
  color?: string;
  /** Optional parent category — enables one level of subcategories per shop. */
  parent_id?: string | null;
  /** Deactivated categories keep history but cannot receive new products. */
  is_active: boolean;
  deactivated_at?: string;
  deactivated_by?: string;
  created_at: string;
}

export interface Product {
  id: string;
  tenant_id: string;
  category_id?: string;
  category_name?: string;
  name: string;
  sku: string;
  barcode: string;
  cost_price: number;
  /** Weighted-average purchase cost maintained by stock-in receipts. */
  avg_cost?: number;
  selling_price: number;
  stock_quantity: number;
  min_stock_threshold: number;
  image_url: string;
  unit: string;
  is_active: boolean;
  created_at: string;
}

export interface CartItem {
  product: Product;
  quantity: number;
  discount_percent: number;
}

/**
 * Customer-facing projection of one cart line.
 *
 * The customer display (in-page modal or the second-monitor popup window)
 * only ever sees these fields — never cost, stock, tenant ids or any other
 * internal product data. Built by `src/lib/customerDisplay.ts`.
 */
export interface CustomerDisplayItem {
  id: string;
  name: string;
  imageUrl: string;
  unitPrice: number;
  quantity: number;
  /**
   * What this line costs after its own discount (unit price × quantity −
   * line discount) — the figure the customer sees on the right of the row.
   */
  lineTotal: number;
  /** Line discount percent the cashier applied (0 when none). */
  discountPercent: number;
}

/**
 * Payment confirmation pushed to the customer display once the existing
 * checkout process has actually committed the sale (App.handleCompleteSale →
 * db.processSale). It is projected from the sale the till already produced —
 * the customer screen never runs a payment of its own.
 */
export interface CustomerDisplayPayment {
  method: PaymentMethod;
  /** Total the customer paid for the sale. */
  amount: number;
  /** Change handed back (cash payments only, when applicable). */
  changeDue?: number;
  /** Short operator reference when the payment method carries one (MoMo/card). */
  reference?: string;
  /** ISO timestamp of the completed sale. */
  paidAt: string;
}

export interface CustomerDisplayMomoPrompt {
  active: boolean;
  phase: 'entering_phone' | 'awaiting_otp' | 'awaiting_pin' | 'paid' | 'failed';
  amount: number;
  phoneInput: string;
  networkLabel?: string;
  reference?: string;
  message?: string;
}

/**
 * Everything the customer display is allowed to show: shop name, the projected
 * cart lines and the amount due. This is the exact payload that travels from
 * the cashier window to the customer display popup over BroadcastChannel
 * (src/lib/customerDisplayChannel.ts).
 */
export interface CustomerDisplayState {
  tenantName: string;
  /**
   * Shop photo as a compressed data-URL (see src/lib/image.ts), or omitted
   * when the shop has none — the screen falls back to its branded placeholder.
   * Carried in the same payload as the name so a logo saved on the owner's
   * device reaches an already-open customer screen without a reload.
   */
  tenantLogo?: string;
  items: CustomerDisplayItem[];
  /** Sum of the cart lines before discounts — the till's own subtotal. */
  subtotal: number;
  /** Total discounts applied to this sale (line discounts included). */
  discountTotal: number;
  /** Tax applied to this sale (0.00 where the till charges none). */
  taxTotal: number;
  /** Amount due: subtotal − discounts + tax. */
  totalAmount: number;
  /**
   * Present only while the customer should see the "payment received"
   * confirmation for the sale that just completed; omitted otherwise so the
   * screen stays a pure read-only mirror of the active cart.
   */
  payment?: CustomerDisplayPayment;
  /**
   * Active Mobile Money STK Push state so the customer can enter their phone
   * number on the Customer Display keypad and see PIN prompt status live.
   */
  momoPrompt?: CustomerDisplayMomoPrompt;
}

export type PaymentMethod = 'cash' | 'mobile_money' | 'card' | 'split' | 'bank_transfer' | 'other';

export interface SaleItem {
  id: string;
  sale_id: string;
  product_id: string;
  product_name: string;
  barcode: string;
  unit_price: number;
  cost_price: number;
  quantity: number;
  discount_amount: number;
  tax_amount: number;
  total_amount: number;
}

export interface Sale {
  id: string;
  tenant_id: string;
  branch_id: string;
  register_id?: string;
  shift_id?: string;
  cashier_id: string;
  cashier_name: string;
  shop_name: string;
  customer_name?: string;
  invoice_number: string;
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  total_amount: number;
  cost_amount: number;
  payment_method: PaymentMethod;
  payment_details?: {
    cash_tendered?: number;
    change_due?: number;
    cash_amount?: number;
    momo_amount?: number;
    card_amount?: number;
    bank_transfer_amount?: number;
    other_amount?: number;
    momo_network?: string;
    momo_number?: string;
    momo_reference?: string;
    card_reference?: string;
  };
  status: 'completed' | 'refunded' | 'voided';
  created_at: string;
  items: SaleItem[];
}

export interface CashRegisterShift {
  id: string;
  tenant_id: string;
  branch_id: string;
  register_id: string;
  cashier_id: string;
  cashier_name: string;
  opening_cash: number;
  closing_cash?: number;
  expected_cash: number;
  cash_sales: number;
  start_time: string;
  end_time?: string;
  status: 'open' | 'closed';
  notes?: string;
}

/**
 * Canonical stock movement types.
 * - in-flow:  opening_stock, restock (supplier receipt), customer_return, transfer_in, refund
 * - out-flow: sale, supplier_return, damage, expired, transfer_out
 * - signed:   adjustment (quantity carries its own +/- sign), reversal (mirrors target)
 */
export type InventoryMovementType =
  | 'opening_stock'
  | 'sale'
  | 'restock'
  | 'customer_return'
  | 'supplier_return'
  | 'damage'
  | 'expired'
  | 'adjustment'
  | 'transfer_in'
  | 'transfer_out'
  | 'refund'
  | 'reversal';

export type MovementReferenceType =
  | 'sale'
  | 'receipt'
  | 'refund'
  | 'adjustment'
  | 'transfer'
  | 'count'
  | 'manual';

export interface InventoryMovement {
  id: string;
  tenant_id: string;
  branch_id: string;
  product_id: string;
  product_name?: string;
  type: InventoryMovementType;
  /** Magnitude for in/out types; signed value for adjustment/reversal. */
  quantity: number;
  /** Unit cost at the time of movement (stock receipts / COGS snapshot). */
  unit_cost?: number;
  /** Product stock balance immediately after this movement. */
  balance_after?: number;
  reference_id?: string;
  reference_type?: MovementReferenceType;
  /** Links a reversal to the movement it reverses. */
  reversal_of?: string;
  reason?: string;
  created_by?: string;
  created_by_name?: string;
  created_at: string;
}

export interface Expense {
  id: string;
  tenant_id: string;
  branch_id: string;
  shift_id?: string;
  payment_method?: PaymentMethod | string;
  category: string;
  amount: number;
  description: string;
  expense_date: string;
  receipt_image_url?: string;
  recorded_by_name?: string;
  created_at: string;
}

export interface UserAccount {
  id: string;
  tenant_id?: string;
  shop_name?: string;
  full_name: string;
  email: string;
  role: UserRole;
  phone: string;
  password?: string;
  /**
   * Legacy plaintext till PIN from the old registration form. Never read,
   * never verified, never mirrored — the cashier PIN flow uses `pin_hash`.
   */
  pin?: string;
  /**
   * Cashier sign-in PIN as a salted device-side hash (`pbkdf2-sha256$…`,
   * see src/lib/pinAuth.ts). Never plaintext, never mirrored to Supabase —
   * the backend keeps its own bcrypt copy in `public.cashier_pins`.
   */
  pin_hash?: string;
  /** Consecutive wrong PIN attempts; resets on a correct PIN or a new PIN. */
  pin_failed_count?: number;
  /** ISO timestamp until which this cashier's PIN is locked (5 wrong → 15 min). */
  pin_locked_until?: string;
  is_active: boolean;
  created_at: string;
}

export interface Customer {
  id: string;
  tenant_id: string;
  name: string;
  phone: string;
  email?: string;
  loyalty_points: number;
  total_spent: number;
  created_at: string;
}

export interface SubscriptionPlan {
  id: string;
  name: string;
  slug: string;
  price_monthly: number;
  price_yearly: number;
  max_branches: number;
  max_users: number;
  max_products: number;
  features: string[];
  is_active: boolean;
}

export interface ParkedCart {
  id: string;
  tenant_id: string;
  customer_name?: string;
  notes?: string;
  items: CartItem[];
  created_at: string;
  total_amount: number;
}

export interface CashMovement {
  id: string;
  tenant_id: string;
  shift_id: string;
  type: 'cash_in' | 'cash_out';
  amount: number;
  reason: string;
  created_at: string;
}

export type SmsReportType =
  | 'SHIFT_CLOSING'
  | 'DAILY_SUMMARY'
  | 'MONTHLY_SUMMARY'
  | 'TEST_SMS';

export type SmsDeliveryStatus =
  | 'pending'
  | 'processing'
  | 'submitted'
  | 'delivered'
  | 'failed';

export interface SmsReportingSettings {
  id?: string;
  tenant_id: string;
  recipient_phone: string;
  shift_closing_enabled: boolean;
  daily_summary_enabled: boolean;
  monthly_summary_enabled: boolean;
  daily_report_time: string; // HH:MM (24-hour local business time)
  timezone: string; // IANA timezone, e.g. 'Africa/Accra'
  last_successful_report_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface SmsReportLog {
  id: string;
  tenant_id: string;
  report_type: SmsReportType;
  period_key: string;
  reporting_period_start: string;
  reporting_period_end: string;
  shift_id?: string | null;
  recipient_phone: string;
  message_body: string;
  message_parts: number;
  status: SmsDeliveryStatus;
  provider_task_id?: string | null;
  provider_message_id?: string | null;
  provider_response?: Record<string, unknown> | null;
  failure_reason?: string | null;
  retry_count: number;
  next_retry_at?: string | null;
  financial_snapshot?: Record<string, unknown> | null;
  sent_at?: string | null;
  delivered_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentBreakdown {
  cash: number;
  mobileMoney: number;
  card: number;
  other: number;
}

export interface ShiftClosingFinancialReport {
  tenantId: string;
  businessName: string;
  currency: string;
  shiftId: string;
  cashierId: string;
  cashierName: string;
  shiftStartTime: string;
  shiftEndTime: string;
  openingCash: number;
  grossSales: number;
  discounts: number;
  refunds: number;
  netSales: number;
  payments: PaymentBreakdown;
  completedTransactions: number;
  refundedTransactions: number;
  shiftExpenses: number;
  cashExpenses: number;
  cashRefunds: number;
  cashPaidIn: number;
  cashPaidOut: number;
  expectedClosingCash: number;
  actualCashCounted: number;
  cashDifference: number; // actual - expected
  reconciliationStatus: 'shortage' | 'surplus' | 'balanced';
}

export interface DailyFinancialReport {
  tenantId: string;
  businessName: string;
  currency: string;
  reportDate: string; // YYYY-MM-DD in business timezone
  timezone: string;
  periodStartIso: string;
  periodEndIso: string;
  grossSales: number;
  discounts: number;
  refunds: number;
  netSales: number;
  payments: PaymentBreakdown;
  completedTransactions: number;
  refundedTransactions: number;
  operatingExpenses: number;
  shiftsClosed: number;
  cogsAvailable: boolean;
  cogs: number | null;
  grossProfit: number | null;
}

export interface MonthlyFinancialReport {
  tenantId: string;
  businessName: string;
  currency: string;
  monthKey: string; // YYYY-MM
  monthLabel: string; // e.g. November 2026
  timezone: string;
  periodStartIso: string;
  periodEndIso: string;
  grossSales: number;
  discounts: number;
  refunds: number;
  netSales: number;
  payments: PaymentBreakdown;
  operatingExpenses: number;
  cogsAvailable: boolean;
  cogs: number | null;
  grossProfit: number | null;
  operatingProfit: number | null;
  completedTransactions: number;
  refundedTransactions: number;
  shiftsClosed: number;
  totalCashShortage: number;
  totalCashSurplus: number;
  bestPerformingDay: { date: string; netSales: number } | null;
}


