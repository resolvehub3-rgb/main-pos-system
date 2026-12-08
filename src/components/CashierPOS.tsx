import React, { useEffect, useState, useRef } from 'react';
import {
  Search,
  Barcode,
  Plus,
  Minus,
  Trash2,
  Printer,
  RotateCcw,
  CreditCard,
  Phone,
  Banknote,
  CheckCircle2,
  Clock,
  Sparkles,
  ShoppingBag,
  Package,
  Boxes,
  DollarSign,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Monitor,
  PauseCircle,
  PlayCircle,
  Percent,
  Check,
  ChevronRight,
  ShieldAlert,
  Lock,
  Loader2,
  Users,
  KeyRound,
  XCircle,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { formatGHS, calculateCartTotals, calculateCashChange } from '../lib/money';
import { playScannerBeep, playSaleChime } from '../lib/sound';
import { findProductByBarcode } from '../lib/barcode';
import { useTerminalSettings } from '../lib/terminalSettings';
import { formatAutoLockDuration } from '../lib/autoLock';
import { useCustomerDisplayConnection } from '../lib/customerDisplayStatus';
import {
  isDesktopApp,
  openCashDrawer,
  shouldOpenDrawerForSale,
  useBridgeStatus,
} from '../lib/printBridge';
import { ReceiptPrinterModal } from './ReceiptPrinterModal';
import {
  Product,
  CartItem,
  Sale,
  Tenant,
  CashRegisterShift,
  ParkedCart,
  Customer,
  CustomerDisplayMomoPrompt,
} from '../types';
import { db } from '../lib/supabaseClient';
import { triggerShiftClosingSmsNotification } from '../lib/smsClient';
import {
  GHANA_MOMO_NETWORKS,
  detectGhanaMomoNetwork,
  formatGhanaMomoDisplay,
  normalizeGhanaMomoPhone,
  toLocalGhanaDigits,
  type GhanaMomoChannel,
} from '../lib/ghanaMomo';
import {
  cancelPosMomoPrompt,
  initiatePosMomoPrompt,
  watchPosMomoTransaction,
  type PosMomoTransaction,
} from '../lib/posMomoClient';

interface CashierPOSProps {
  currentTenant: Tenant;
  products: Product[];
  activeShift?: CashRegisterShift;
  onCompleteSale: (saleData: {
    customer_name?: string;
    payment_method: Sale['payment_method'];
    payment_details?: Sale['payment_details'];
    items: { productId: string; quantity: number; discountPercent?: number }[];
  }) => Sale;
  onPrintLastReceipt: (sale: Sale, opts?: { autoPrint?: boolean }) => void;
  onOpenCustomerDisplay: () => void;
  onCustomerMomoStateChange?: (prompt: CustomerDisplayMomoPrompt | null) => void;
  registerMomoDisplayListeners?: (handlers: {
    onPhoneInput?: (phone: string) => void;
    onPhoneSubmit?: (phone: string) => void;
  }) => void;
  cart: CartItem[];
  setCart: React.Dispatch<React.SetStateAction<CartItem[]>>;
  /**
   * App is holding a sign-out request until this till's shift is closed.
   * While it is set, the close-shift Z-report modal is forced open so the
   * operator can count the drawer and release the sign-out.
   */
  pendingSignOut?: boolean;
  /** The operator dismissed the close-shift prompt — keep them signed in. */
  onCancelSignOut?: () => void;
  /** Seconds remaining before inactivity auto-lock logs out the current session. */
  idleWarningSeconds?: number | null;
  /** Reset inactivity timer when the operator clicks "Stay Signed In". */
  onDismissIdleWarning?: () => void;
  /** Immediately lock the till (logs out to the 5-digit PIN login screen). */
  onLockTillNow?: () => void;
}

export const CashierPOS: React.FC<CashierPOSProps> = ({
  currentTenant,
  products,
  activeShift,
  onCompleteSale,
  onPrintLastReceipt,
  onOpenCustomerDisplay,
  onCustomerMomoStateChange,
  registerMomoDisplayListeners,
  cart,
  setCart,
  pendingSignOut = false,
  onCancelSignOut,
  idleWarningSeconds = null,
  onDismissIdleWarning,
  onLockTillNow,
}) => {
  // Navigation Tabs for Cashier
  const [activeTab, setActiveTab] = useState<'pos' | 'history' | 'checker' | 'shift'>('pos');

  // Live customer-display connection status (dual-screen) — drives the
  // sidebar status row and doubles as the reopen/reconnect affordance.
  const displayConnection = useCustomerDisplayConnection();

  // POS State
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [barcodeInput, setBarcodeInput] = useState('');
  const [activePaymentModal, setActivePaymentModal] = useState<'cash' | 'momo' | 'card' | 'split' | null>(null);

  // Transient feedback for the scan field: added to cart / barcode not
  // registered / out of stock. Replaces the old blocking `alert()`s so a
  // cashier can keep pulling the scanner trigger without dismissing dialogs.
  const [scanMessage, setScanMessage] = useState<
    { kind: 'success' | 'error'; text: string } | null
  >(null);
  const scanMessageTimerRef = useRef<number | null>(null);

  // Cash tendered state
  const [cashTendered, setCashTendered] = useState<number>(0);

  // Mobile money STK Push state (zero reference typing)
  const [momoPhone, setMomoPhone] = useState<string>('');
  const [momoNetworkOverride, setMomoNetworkOverride] = useState<GhanaMomoChannel | null>(null);
  const [showNetworkOverride, setShowNetworkOverride] = useState<boolean>(false);
  const [momoFlowState, setMomoFlowState] = useState<
    'entering' | 'submitting' | 'otp_required' | 'awaiting_pin' | 'failed'
  >('entering');
  const [momoActiveTx, setMomoActiveTx] = useState<PosMomoTransaction | null>(null);
  const [momoOtpCode, setMomoOtpCode] = useState<string>('');
  const [momoError, setMomoError] = useState<string>('');
  const [momoCustomerSearch, setMomoCustomerSearch] = useState<string>('');
  const [selectedMomoCustomer, setSelectedMomoCustomer] = useState<Customer | null>(null);
  const [showManualFallback, setShowManualFallback] = useState<boolean>(false);
  const [manualMomoRef, setManualMomoRef] = useState<string>('');
  const completedMomoRef = useRef<string | null>(null);

  // Split payment state
  const [splitCashAmount, setSplitCashAmount] = useState<number>(0);
  const [splitMomoAmount, setSplitMomoAmount] = useState<number>(0);

  // Discount modal state
  const [discountItem, setDiscountItem] = useState<CartItem | null>(null);
  const [discountPercentInput, setDiscountPercentInput] = useState<number>(5);

  // Parked carts modal
  const [showParkedModal, setShowParkedModal] = useState(false);
  const [parkNote, setParkNote] = useState('');

  // Cash movement modal (Cash In / Float vs Cash Out / Drop)
  const [showCashMovementModal, setShowCashMovementModal] = useState<'cash_in' | 'cash_out' | null>(null);
  const [movementAmount, setMovementAmount] = useState<string>('50.00');
  const [movementReason, setMovementReason] = useState<string>('Change float replenishment');

  // Shift closing modal
  const [showCloseShiftModal, setShowCloseShiftModal] = useState(false);
  const [countedCash, setCountedCash] = useState<string>('');
  const [shiftCloseNotes, setShiftCloseNotes] = useState('');

  // Shift opening modal — every control on the drawer screen resolves against
  // an open shift, so a till that cannot open one has nothing to reconcile.
  const [showOpenShiftModal, setShowOpenShiftModal] = useState(false);
  const [openingFloat, setOpeningFloat] = useState<string>('');

  // Price checker state
  const [checkerQuery, setCheckerQuery] = useState('');
  const [checkedProduct, setCheckedProduct] = useState<Product | null>(null);

  // Terminal preferences are owned by the Shop Owner dashboard and read live here.
  const terminalSettings = useTerminalSettings();
  const beepEnabled = terminalSettings.beep_enabled;
  const autoPrintEnabled = terminalSettings.auto_print_receipt;

  // Real-time local thermal printer & cash drawer bridge connection (SSE).
  const bridgeStatus = useBridgeStatus();
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [drawerFeedback, setDrawerFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const drawerFeedbackTimerRef = useRef<number | null>(null);

  const showDrawerFeedback = (kind: 'success' | 'error', text: string) => {
    setDrawerFeedback({ kind, text });
    if (drawerFeedbackTimerRef.current !== null) {
      window.clearTimeout(drawerFeedbackTimerRef.current);
    }
    drawerFeedbackTimerRef.current = window.setTimeout(() => {
      setDrawerFeedback(null);
    }, 5000);
  };

  const handlePopCashDrawer = async (silentIfOffline = false) => {
    if (drawerBusy) return;
    setDrawerBusy(true);
    try {
      const result = await openCashDrawer();
      if (result.ok) {
        showDrawerFeedback(
          'success',
          `Cash drawer popped (${result.transport ?? 'bridge'}${result.target ? ` → ${result.target}` : ''}).`,
        );
      } else if (!silentIfOffline) {
        showDrawerFeedback('error', result.error ?? 'Could not open cash drawer.');
      }
    } finally {
      setDrawerBusy(false);
    }
  };

  // Sale shown in the automatic animated receipt-printing display
  const [printingSale, setPrintingSale] = useState<Sale | null>(null);

  // Scanner autofocus input ref
  const searchInputRef = useRef<HTMLInputElement>(null);
  const checkerInputRef = useRef<HTMLInputElement>(null);

  // Categories list — derived live from the shop's managed categories
  // (cashiers can FILTER by category but cannot create or edit categories)
  const categories = React.useMemo(() => {
    const names = new Set<string>();
    for (const c of db.getCategories(currentTenant.id, { activeOnly: true })) {
      names.add(c.name);
    }
    for (const p of products) {
      if (p.category_name) names.add(p.category_name);
    }
    return ['All', ...Array.from(names).sort((a, b) => a.localeCompare(b))];
  }, [currentTenant.id, products]);

  // Dynamic calculations from DB
  const sales = db.getSales(currentTenant.id);
  const parkedCarts = db.getParkedCarts(currentTenant.id);
  const currentShift = activeShift || db.getActiveShift(currentTenant.id);
  // `getCashMovements` with no filter returns *every* movement in the store,
  // so an unfiltered call here would keep showing a closed shift's drawer.
  const cashMovements = currentShift ? db.getCashMovements(currentShift.id) : [];

  // Takings since this shift opened. The four summary cards sit under a
  // "Shift" heading, so lifetime totals would report the shop's whole month
  // as this drawer's takings — and with no shift open there is nothing to
  // report at all.
  const salesSinceShift = currentShift
    ? sales.filter(
        (s) => new Date(s.created_at).getTime() >= new Date(currentShift.start_time).getTime()
      )
    : [];

  // Who is actually signed on to this till, and whether their till is open.
  // The sidebar footer used to print a fixed placeholder name and initials
  // regardless of the account, so every till claimed to belong to the same
  // person — and claimed a shift was open even when none was.
  const signedInCashier = db.getCurrentUser();
  const cashierInitials =
    signedInCashier?.full_name
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('') || '?';

  // Filter products by search and category
  const filteredProducts = products.filter((p) => {
    const matchesSearch =
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.barcode.includes(searchQuery.trim());
    const matchesCategory =
      selectedCategory === 'All' || p.category_name === selectedCategory;
    return matchesSearch && matchesCategory;
  });

  // Calculate totals
  const cartCalculations = cart.map((item) => ({
    price: item.product.selling_price,
    quantity: item.quantity,
    discountPercent: item.discount_percent,
  }));
  const totals = calculateCartTotals(cartCalculations);

  // Keep the cursor in the scan box so the next scanner trigger lands here:
  // a USB/Bluetooth scanner types into whatever input has focus.
  const focusScanInput = () => {
    searchInputRef.current?.focus();
  };

  // Show a transient scan result; successes fade on their own, errors stay
  // until the next scan so the cashier can read the barcode off the message.
  const showScanMessage = (kind: 'success' | 'error', text: string) => {
    if (scanMessageTimerRef.current !== null) {
      window.clearTimeout(scanMessageTimerRef.current);
      scanMessageTimerRef.current = null;
    }
    setScanMessage({ kind, text });
    if (kind === 'success') {
      scanMessageTimerRef.current = window.setTimeout(() => setScanMessage(null), 2500);
    }
  };

  /**
   * Resolves a scanned/typed code against this shop's LOCAL product data
   * (works offline — no Supabase round trip): barcode first (EAN-13, EAN-8,
   * UPC-A, UPC-E, Code 128/39, including the UPC-A ↔ EAN-13 leading-zero
   * equivalence), then SKU, then name.
   */
  const findSellableProduct = (code: string): Product | undefined =>
    findProductByBarcode(products, code, { tenantId: currentTenant.id, activeOnly: true }) ||
    products.find(
      (p) => p.is_active !== false && p.sku.toLowerCase() === code.trim().toLowerCase()
    );

  // Barcode scanner keydown listener (Enter triggers scan)
  const handleBarcodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const code = barcodeInput.trim();
    if (!code) {
      focusScanInput();
      return;
    }

    const matched = findSellableProduct(code);

    if (matched) {
      const result = addToCart(matched);
      if (result.ok) {
        if (beepEnabled) playScannerBeep();
        showScanMessage(
          'success',
          `${matched.name} added — ${result.quantity ?? 1} in cart. Ready for next scan.`
        );
      } else {
        showScanMessage('error', result.message || 'Could not add this product to the cart.');
      }
    } else {
      showScanMessage(
        'error',
        `Barcode "${code}" is not registered in ${currentTenant.name}. Check the digits, or ask the shop owner to register the product.`
      );
    }

    // Clear the field and refocus: the till stays ready for continuous scanning.
    setBarcodeInput('');
    setSearchQuery('');
    focusScanInput();
  };

  // Add item to cart. Returns what happened so scan taps and grid taps can
  // report it inline instead of blocking the till with alert() dialogs.
  const addToCart = (
    product: Product
  ): { ok: boolean; message?: string; quantity?: number } => {
    if (product.stock_quantity <= 0) {
      return { ok: false, message: `${product.name} is out of stock!` };
    }

    // Look the line up in the CURRENT cart (functional updates below can run
    // later, so the reported quantity is read back from state after update).
    const existing = cart.find((item) => item.product.id === product.id);
    if (existing && existing.quantity >= product.stock_quantity) {
      return {
        ok: false,
        message: `Cannot add more ${product.name} — only ${product.stock_quantity} in stock.`,
      };
    }

    setCart((prev) => {
      const inCart = prev.find((item) => item.product.id === product.id);
      if (inCart) {
        if (inCart.quantity >= product.stock_quantity) return prev;
        return prev.map((item) =>
          item.product.id === product.id ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [...prev, { product, quantity: 1, discount_percent: 0 }];
    });

    return { ok: true, quantity: (existing?.quantity ?? 0) + 1 };
  };

  // Modify quantity
  const updateQuantity = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.product.id === productId) {
            const newQty = item.quantity + delta;
            if (newQty > item.product.stock_quantity) {
              alert(`Only ${item.product.stock_quantity} available in stock.`);
              return item;
            }
            return newQty > 0 ? { ...item, quantity: newQty } : null;
          }
          return item;
        })
        .filter(Boolean) as CartItem[]
    );
  };

  // Apply discount to specific line
  const handleApplyLineDiscount = (percent: number) => {
    if (!discountItem) return;
    setCart((prev) =>
      prev.map((c) =>
        c.product.id === discountItem.product.id
          ? { ...c, discount_percent: Math.min(100, Math.max(0, percent)) }
          : c
      )
    );
    setDiscountItem(null);
  };

  // Remove item
  const removeFromCart = (productId: string) => {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
  };

  // Clear cart
  const clearCart = () => {
    if (cart.length > 0 && confirm('Are you sure you want to clear current sale?')) {
      setCart([]);
    }
  };

  // Park current sale (hold cart)
  const handleParkCart = () => {
    if (cart.length === 0) return;
    db.parkCart(
      currentTenant.id,
      cart,
      totals.total,
      `Shopper Till #01`,
      parkNote || 'Parked by Cashier'
    );
    setCart([]);
    setParkNote('');
    alert('Sale successfully parked! You can resume it anytime.');
  };

  // Resume parked sale
  const handleResumeParkedCart = (parked: ParkedCart) => {
    if (cart.length > 0) {
      if (!confirm('Active cart has items. Replacing current cart with parked sale?')) {
        return;
      }
    }
    setCart(parked.items);
    db.deleteParkedCart(parked.id);
    setShowParkedModal(false);
    setActiveTab('pos');
  };

  // Finalize Sale
  const handleFinalizeSale = (
    method: Sale['payment_method'],
    details?: Sale['payment_details'],
    customerName?: string
  ) => {
    if (cart.length === 0) return;

    // No open shift → no sale. Rather than a dead button, route the operator
    // to the drawer screen and open the modal that starts a shift (and drop
    // any payment modal, which would otherwise overlay the drawer screen).
    if (!currentShift) {
      setActivePaymentModal(null);
      setActiveTab('shift');
      setShowOpenShiftModal(true);
      return;
    }

    try {
      const sale = onCompleteSale({
        ...(customerName ? { customer_name: customerName } : {}),
        payment_method: method,
        payment_details: details,
        items: cart.map((c) => ({
          productId: c.product.id,
          quantity: c.quantity,
          discountPercent: c.discount_percent,
        })),
      });

      // Play chime & confetti
      if (beepEnabled) playSaleChime();
      confetti({
        particleCount: 50,
        spread: 60,
        origin: { y: 0.8 },
      });

      // Clear cart & close modals
      setCart([]);
      setActivePaymentModal(null);
      setCashTendered(0);
      setMomoPhone('');
      setMomoNetworkOverride(null);
      setShowNetworkOverride(false);
      setMomoFlowState('entering');
      setMomoActiveTx(null);
      setMomoOtpCode('');
      setMomoError('');
      setSelectedMomoCustomer(null);
      setMomoCustomerSearch('');
      setShowManualFallback(false);
      setManualMomoRef('');
      onCustomerMomoStateChange?.(null);

      // Animated printing display: it prints and dismisses itself automatically,
      // so the cashier never has to click Done or Print Thermal.
      // Owner preference honoured: with auto-print off, the receipt preview is
      // shown instead so the cashier can decide to print or not — and for cash
      // sales we still pop the drawer immediately if the bridge is running.
      if (autoPrintEnabled) {
        setPrintingSale(sale);
      } else {
        if (shouldOpenDrawerForSale(sale, terminalSettings) && bridgeStatus.state === 'online') {
          void handlePopCashDrawer(true);
        }
        onPrintLastReceipt(sale);
      }
    } catch (err: unknown) {
      alert(`Checkout failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const resetMomoModal = () => {
    setMomoPhone('');
    setMomoNetworkOverride(null);
    setShowNetworkOverride(false);
    setMomoFlowState('entering');
    setMomoActiveTx(null);
    setMomoOtpCode('');
    setMomoError('');
    setSelectedMomoCustomer(null);
    setMomoCustomerSearch('');
    setShowManualFallback(false);
    setManualMomoRef('');
    completedMomoRef.current = null;
  };

  const autoDetectedNetwork = detectGhanaMomoNetwork(momoPhone);
  const effectiveMomoChannel: GhanaMomoChannel | null =
    momoNetworkOverride ?? autoDetectedNetwork?.channel ?? null;
  const effectiveMomoLabel = effectiveMomoChannel
    ? GHANA_MOMO_NETWORKS[effectiveMomoChannel].label
    : '';

  const shopCustomers = React.useMemo(
    () => db.getCustomers(currentTenant.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentTenant.id, activePaymentModal]
  );

  const filteredLoyaltyCustomers = React.useMemo(() => {
    const q = momoCustomerSearch.trim().toLowerCase();
    const list = shopCustomers.filter((c) => Boolean(c.phone && c.phone.trim()));
    if (!q) return list.slice(0, 5);
    return list
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.phone.replace(/\s+/g, '').includes(q.replace(/\s+/g, ''))
      )
      .slice(0, 5);
  }, [shopCustomers, momoCustomerSearch]);

  const handleSendMomoPrompt = async (phoneOverride?: string, otpOverride?: string) => {
    if (cart.length === 0) return;
    if (!currentShift) {
      setActivePaymentModal(null);
      setActiveTab('shift');
      setShowOpenShiftModal(true);
      return;
    }

    const rawPhone = phoneOverride ?? momoPhone;
    const phoneCheck = normalizeGhanaMomoPhone(rawPhone);
    if (!phoneCheck.ok) {
      setMomoError(phoneCheck.error);
      return;
    }

    const channel =
      momoNetworkOverride ??
      phoneCheck.detectedNetwork?.channel ??
      detectGhanaMomoNetwork(phoneCheck.local10)?.channel;

    if (!channel) {
      setMomoError('Select MTN, Telecel, or AT network for this phone number.');
      setShowNetworkOverride(true);
      return;
    }

    const amountPesewas = Math.round(totals.total * 100);
    if (amountPesewas <= 0) {
      setMomoError('Cart total must be greater than zero.');
      return;
    }

    setMomoError('');
    setMomoFlowState('submitting');
    completedMomoRef.current = null;

    try {
      const tx = await initiatePosMomoPrompt({
        tenantId: currentTenant.id,
        shiftId: currentShift.id,
        shopName: currentTenant.name,
        customerPhone: phoneCheck.local10,
        amountPesewas,
        channel,
        ...(momoActiveTx?.reference && otpOverride ? { reference: momoActiveTx.reference } : {}),
        ...(otpOverride ? { otpCode: otpOverride } : {}),
      });

      setMomoActiveTx(tx);
      if (tx.status === 'paid') {
        completedMomoRef.current = tx.reference;
        handleFinalizeSale(
          'mobile_money',
          {
            momo_network: tx.network_label,
            momo_number: tx.customer_phone,
            momo_reference: tx.provider_transaction_id || tx.reference,
          },
          selectedMomoCustomer?.name
        );
        return;
      }

      if (tx.status === 'otp_required') {
        setMomoFlowState('otp_required');
        return;
      }

      setMomoFlowState('awaiting_pin');
    } catch (err: unknown) {
      setMomoFlowState('failed');
      setMomoError(err instanceof Error ? err.message : 'Could not send MoMo prompt.');
    }
  };

  const handleCancelMomoPrompt = async (switchToCash = false) => {
    if (momoActiveTx?.reference) {
      await cancelPosMomoPrompt(currentTenant.id, momoActiveTx.reference);
    }
    onCustomerMomoStateChange?.(null);
    if (switchToCash) {
      setCashTendered(Math.ceil(totals.total));
      setMomoActiveTx(null);
      setMomoFlowState('entering');
      setMomoError('');
      setActivePaymentModal('cash');
    } else {
      resetMomoModal();
      setActivePaymentModal(null);
    }
  };

  // Handle price checker search. Barcode terms resolve against the LOCAL
  // product mirror (works offline); a code the till does not recognise falls
  // back to name matching so the checker still helps find products by word.
  const handleCheckerSearch = (term: string) => {
    setCheckerQuery(term);
    if (!term.trim()) {
      setCheckedProduct(null);
      return;
    }
    const match =
      findProductByBarcode(products, term, { tenantId: currentTenant.id, activeOnly: true }) ||
      products.find(
        (p) =>
          p.is_active !== false &&
          p.sku.toLowerCase() === term.trim().toLowerCase()
      ) ||
      products.find((p) => p.name.toLowerCase().includes(term.toLowerCase()));
    if (match) {
      setCheckedProduct(match);
      if (beepEnabled) playScannerBeep();
      // A scanned barcode resolved — clear the field so the next scan starts
      // clean (typed name searches keep their text for editing).
      if (
        match.barcode === term.trim() ||
        match.sku.toLowerCase() === term.trim().toLowerCase()
      ) {
        setCheckerQuery('');
      }
    } else {
      setCheckedProduct(null);
    }
  };

  // Handle cash drawer movement
  const handleRecordCashMovement = (e: React.FormEvent) => {
    e.preventDefault();
    if (!showCashMovementModal || !currentShift) return;
    const amount = parseFloat(movementAmount) || 0;
    if (amount <= 0) return;

    db.recordCashMovement(
      currentTenant.id,
      currentShift.id,
      showCashMovementModal,
      amount,
      movementReason
    );
    if (terminalSettings.cash_drawer_enabled && bridgeStatus.state === 'online') {
      void handlePopCashDrawer(true);
    }
    setShowCashMovementModal(null);
    setMovementAmount('50.00');
  };

  // Handle shift close
  const handleCloseShift = (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentShift) return;
    const count = parseFloat(countedCash) || 0;
    const expected = currentShift.expected_cash ?? 0;
    const closedShift = db.closeShift(currentShift.id, count, shiftCloseNotes);
    setShowCloseShiftModal(false);
    if (closedShift) {
      void triggerShiftClosingSmsNotification(currentTenant.id, closedShift.id);
    }
    alert(
      `Shift closed. Counted ${formatGHS(count)} against ${formatGHS(
        expected
      )} expected — variance ${formatGHS(count - expected)}.`
    );
  };

  // Handle shift open. Cash In, Cash Out and Close Shift all resolve against
  // `currentShift` and returned early when there was none — which is why the
  // drawer screen looked broken: the modal opened, the form submitted, and
  // nothing happened, not even the modal closing.
  const handleOpenShift = (e: React.FormEvent) => {
    e.preventDefault();
    if (currentShift) {
      setShowOpenShiftModal(false);
      return;
    }
    const float = parseFloat(openingFloat);
    if (!Number.isFinite(float) || float < 0) return;

    db.openShift(
      currentTenant.id,
      'branch-main',
      signedInCashier?.id || 'cashier',
      signedInCashier?.full_name || 'Cashier',
      float
    );
    if (terminalSettings.cash_drawer_enabled && bridgeStatus.state === 'online') {
      void handlePopCashDrawer(true);
    }
    setShowOpenShiftModal(false);
    setOpeningFloat('');
  };

  // A sign-out is being held by App until this shift closes: send the
  // operator straight to the drawer screen and open the Z-report, since that
  // is the one control that releases the sign-out. Closing it inside the
  // modal flips `currentShift` away, which lets App finish the sign-out;
  // Cancel drops the request instead (see the modal's buttons).
  useEffect(() => {
    if (!pendingSignOut || !currentShift) return;
    setActiveTab('shift');
    setShowCloseShiftModal(true);
  }, [pendingSignOut, currentShift]);

  // Keep the till ready to scan: the cursor lives in the scan box whenever
  // the POS checkout view is showing (mount, returning from another tab or
  // closing a modal). A USB/Bluetooth scanner types into whatever input has
  // focus, so continuous scanning works without ever touching the mouse.
  useEffect(() => {
    if (
      activeTab === 'pos' &&
      !activePaymentModal &&
      !showParkedModal &&
      !showCashMovementModal &&
      !showCloseShiftModal &&
      !showOpenShiftModal &&
      !discountItem &&
      !printingSale
    ) {
      focusScanInput();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeTab,
    activePaymentModal,
    showParkedModal,
    showCashMovementModal,
    showCloseShiftModal,
    showOpenShiftModal,
    discountItem,
    printingSale,
  ]);

  // Don't leak transient timers on unmount.
  useEffect(
    () => () => {
      if (scanMessageTimerRef.current !== null) {
        window.clearTimeout(scanMessageTimerRef.current);
      }
      if (drawerFeedbackTimerRef.current !== null) {
        window.clearTimeout(drawerFeedbackTimerRef.current);
      }
    },
    []
  );

  // Sync live MoMo prompt state onto the dual Customer Display (counter screen)
  useEffect(() => {
    if (!onCustomerMomoStateChange) return;
    if (activePaymentModal !== 'momo') {
      onCustomerMomoStateChange(null);
      return;
    }
    const phase: CustomerDisplayMomoPrompt['phase'] =
      momoFlowState === 'otp_required'
        ? 'awaiting_otp'
        : momoFlowState === 'awaiting_pin' || momoFlowState === 'submitting'
          ? 'awaiting_pin'
          : momoFlowState === 'failed'
            ? 'failed'
            : 'entering_phone';

    onCustomerMomoStateChange({
      active: true,
      phase,
      amount: totals.total,
      phoneInput: momoPhone,
      ...(effectiveMomoLabel ? { networkLabel: effectiveMomoLabel } : {}),
      ...(momoActiveTx?.reference ? { reference: momoActiveTx.reference } : {}),
      ...(momoError ? { message: momoError } : {}),
    });
  }, [
    activePaymentModal,
    momoFlowState,
    momoPhone,
    effectiveMomoLabel,
    totals.total,
    momoActiveTx?.reference,
    momoError,
    onCustomerMomoStateChange,
  ]);

  // Listen to Customer Display counter keypad input & submit events
  useEffect(() => {
    if (!registerMomoDisplayListeners) return;
    registerMomoDisplayListeners({
      onPhoneInput: (phone: string) => {
        if (activePaymentModal !== 'momo') return;
        setMomoPhone(toLocalGhanaDigits(phone));
        setMomoError('');
      },
      onPhoneSubmit: (phone: string) => {
        if (activePaymentModal !== 'momo') return;
        const normalized = toLocalGhanaDigits(phone);
        setMomoPhone(normalized);
        void handleSendMomoPrompt(normalized);
      },
    });
    return () => {
      registerMomoDisplayListeners({});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registerMomoDisplayListeners, activePaymentModal, momoNetworkOverride, totals.total, currentShift?.id]);

  // Real-time webhook + status watcher: completes sale & prints receipt immediately once customer enters PIN
  useEffect(() => {
    if (
      activePaymentModal !== 'momo' ||
      momoFlowState !== 'awaiting_pin' ||
      !momoActiveTx?.reference
    ) {
      return;
    }

    const ref = momoActiveTx.reference;
    const stopWatching = watchPosMomoTransaction(currentTenant.id, ref, (tx) => {
      setMomoActiveTx(tx);
      if (tx.status === 'paid') {
        if (completedMomoRef.current === tx.reference) return;
        completedMomoRef.current = tx.reference;
        handleFinalizeSale(
          'mobile_money',
          {
            momo_network: tx.network_label,
            momo_number: tx.customer_phone,
            momo_reference: tx.provider_transaction_id || tx.reference,
          },
          selectedMomoCustomer?.name
        );
      } else if (tx.status === 'failed') {
        setMomoFlowState('failed');
        setMomoError(
          tx.provider_message || 'Customer declined or MoMo prompt timed out.'
        );
      } else if (tx.status === 'cancelled') {
        setMomoFlowState('entering');
      }
    });

    return () => stopWatching();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePaymentModal, momoFlowState, momoActiveTx?.reference, currentTenant.id]);

  // Compute cash change
  const cashChange = calculateCashChange(totals.total, cashTendered);

  return (
    <div className="flex flex-col md:flex-row h-[calc(100vh-4rem)] bg-[#F5F7FA] overflow-hidden font-['Montserrat',sans-serif] relative">
      {idleWarningSeconds !== null && idleWarningSeconds > 0 && (
        <div
          role="alert"
          className="fixed bottom-4 right-4 z-50 max-w-sm bg-[#102A4C] text-white border border-amber-400/60 rounded-2xl shadow-2xl px-4 py-3 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 text-xs">
            <Lock className="w-4 h-4 text-[#F28C28] flex-shrink-0" />
            <div>
              <p className="font-bold">Till locking in {idleWarningSeconds}s</p>
              <p className="text-[11px] text-slate-300">
                Inactivity auto-lock will require your 5-digit PIN.
              </p>
            </div>
          </div>
          {onDismissIdleWarning && (
            <button
              type="button"
              onClick={onDismissIdleWarning}
              className="px-3 py-1.5 rounded-xl bg-[#F28C28] hover:bg-orange-600 text-white text-xs font-bold whitespace-nowrap transition cursor-pointer"
            >
              Stay Signed In
            </button>
          )}
        </div>
      )}
      {/* Mobile Navigation Header Tabs */}
      <div className="md:hidden bg-[#102A4C] text-white p-2 flex items-center justify-between overflow-x-auto gap-2 border-b border-slate-700">
        {[
          { id: 'pos', label: 'Till POS', icon: ShoppingBag },
          { id: 'history', label: 'Sales History', icon: Clock, count: sales.length },
          { id: 'checker', label: 'Price Checker', icon: Barcode },
          { id: 'shift', label: 'Cash Drawer', icon: DollarSign },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as typeof activeTab)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition ${
                isActive ? 'bg-[#F28C28] text-white' : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-slate-900 text-slate-300">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Left Navigation Sidebar (responsive: drawer on mobile, column on desktop) */}
      <aside className="w-60 bg-[#102A4C] text-slate-300 flex-col justify-between border-r border-slate-800 flex-shrink-0 hidden md:flex">
        <div>
          <div className="p-4 border-b border-slate-800">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></span>
              </div>
              <span className="text-[10px] font-bold text-orange-400 bg-orange-500/10 px-2 py-0.5 rounded border border-orange-500/20">
                Live
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1 truncate">{currentTenant.name}</p>
          </div>

          <nav className="p-3 space-y-1.5">
            {[
              { id: 'pos', label: 'POS Checkout', icon: ShoppingBag, desc: 'Barcode Till' },
              {
                id: 'history',
                label: 'Sales History',
                icon: Clock,
                desc: 'Invoices & Reprints',
                badge: sales.length,
              },
              { id: 'checker', label: 'Price Checker', icon: Barcode, desc: 'Barcode Scan' },
              { id: 'shift', label: 'Shift & Cash Drawer', icon: DollarSign, desc: 'Float & Totals' },
            ].map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as typeof activeTab)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-bold transition ${
                    isActive
                      ? 'bg-[#F28C28] text-white shadow-md shadow-orange-500/25'
                      : 'hover:bg-slate-800/80 hover:text-white text-slate-300'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <Icon className="w-4 h-4" />
                    <div className="text-left">
                      <p className="leading-none">{tab.label}</p>
                      <p
                        className={`text-[10px] mt-0.5 font-normal ${
                          isActive ? 'text-orange-100' : 'text-slate-400'
                        }`}
                      >
                        {tab.desc}
                      </p>
                    </div>
                  </div>
                  {tab.badge !== undefined && (
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        isActive ? 'bg-white/20 text-white' : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Current Cashier info footer & Customer Display shortcut */}
        <div className="p-3 border-t border-slate-800 bg-slate-900/60 space-y-2.5">
          {onLockTillNow && (
            <button
              type="button"
              onClick={onLockTillNow}
              title="Log out and require 5-digit cashier PIN to resume"
              className="w-full flex items-center justify-between gap-2 py-2 px-3 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold transition cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 text-[#F28C28]" />
                <span>Lock Till</span>
              </span>
              <span className="text-[10px] font-semibold text-slate-400">
                {formatAutoLockDuration(terminalSettings.auto_lock_minutes)}
              </span>
            </button>
          )}

          <button
            onClick={onOpenCustomerDisplay}
            title={
              displayConnection === 'connected'
                ? 'Customer display is live — click to focus it'
                : 'Open / reconnect the customer display window'
            }
            className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold transition"
          >
            <Monitor className="w-3.5 h-3.5 text-[#F28C28]" />
            <span>Dual Customer Screen</span>
          </button>

          {/* Connection status: the display heartbeats every few seconds, so
              this reflects reality — and clicking it reopens a window the
              cashier (or Windows) closed. Checkout never depends on it. */}
          <p
            className={`flex items-center gap-1.5 text-[10px] font-bold ${
              displayConnection === 'connected'
                ? 'text-emerald-400'
                : displayConnection === 'blocked'
                  ? 'text-amber-400'
                  : 'text-slate-400'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                displayConnection === 'connected'
                  ? 'bg-emerald-400 animate-pulse'
                  : displayConnection === 'connecting'
                    ? 'bg-amber-400 animate-pulse'
                    : displayConnection === 'blocked'
                      ? 'bg-amber-500'
                      : 'bg-slate-500'
              }`}
            />
            {displayConnection === 'connected'
              ? 'Customer screen live'
              : displayConnection === 'connecting'
                ? 'Customer screen opening…'
                : displayConnection === 'blocked'
                  ? 'Blocked — click to allow'
                  : displayConnection === 'off'
                    ? 'Dual screen off (opens on click)'
                    : 'Customer screen not open'}
          </p>

          {/* Real-time thermal printer & cash drawer bridge status */}
          <div className="pt-1 border-t border-slate-800/80 space-y-1.5">
            <p
              className={`flex items-center gap-1.5 text-[10px] font-bold ${
                bridgeStatus.state === 'online'
                  ? 'text-emerald-400'
                  : bridgeStatus.state === 'unknown'
                    ? 'text-slate-400'
                    : 'text-amber-400'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  bridgeStatus.state === 'online'
                    ? 'bg-emerald-400 animate-pulse'
                    : bridgeStatus.state === 'unknown'
                      ? 'bg-slate-500 animate-pulse'
                      : 'bg-amber-500'
                }`}
              />
              {bridgeStatus.state === 'online'
                ? `${isDesktopApp() ? 'Desktop Hardware Live' : 'Printer & Drawer live'} (${bridgeStatus.transport})`
                : bridgeStatus.state === 'unknown'
                  ? 'Checking printer hardware…'
                  : 'Browser print fallback'}
            </p>
            {bridgeStatus.state === 'online' && terminalSettings.cash_drawer_enabled && (
              <button
                type="button"
                onClick={() => void handlePopCashDrawer(false)}
                disabled={drawerBusy}
                className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-bold transition disabled:opacity-50"
              >
                <DollarSign className="w-3.5 h-3.5 text-[#F28C28]" />
                <span>{drawerBusy ? 'Opening Drawer…' : 'Open Cash Drawer'}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2.5 pt-1">
            <div className="w-8 h-8 rounded-full bg-orange-500/20 text-[#F28C28] font-black text-xs flex items-center justify-center">
              {cashierInitials}
            </div>
            <div className="overflow-hidden">
              <p className="text-xs font-bold text-white truncate">
                {signedInCashier?.full_name || 'Cashier'}
              </p>
              <p
                className={`text-[10px] flex items-center gap-1 font-semibold ${
                  currentShift ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full animate-pulse ${
                    currentShift ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                ></span>
                {currentShift ? 'Shift Open • Ready' : 'No Open Shift'}
              </p>
            </div>
          </div>

          {/* Printer & audio are configured by the shop owner only */}
          <div className="flex items-center gap-2 pt-1.5 border-t border-slate-800 text-[10px] text-slate-400">
            <Printer className="w-3.5 h-3.5 text-slate-500" />
            <span>Printer &amp; audio set by the store owner</span>
          </div>
        </div>
      </aside>

      {/* ========================================================================= */}
      {/* 1. POS CHECKOUT VIEW */}
      {/* ========================================================================= */}
      {activeTab === 'pos' && (
        <>
          {/* Center Product Catalog Area */}
          <section className="flex-1 flex flex-col min-w-0 bg-[#F5F7FA] overflow-hidden">
            {/* Top Bar with Barcode Scanner & Search */}
            <div className="p-3 sm:p-4 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shadow-sm">
              <div className="flex-1 max-w-xl space-y-1.5">
                <form onSubmit={handleBarcodeSubmit} className="relative flex items-center">
                  <Search className="w-4 h-4 absolute left-3.5 text-slate-400" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    autoComplete="off"
                    placeholder="Scan barcode (e.g. 8998866200234) or search product..."
                    value={barcodeInput || searchQuery}
                    onChange={(e) => {
                      setBarcodeInput(e.target.value);
                      setSearchQuery(e.target.value);
                    }}
                    className="w-full pl-10 pr-20 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs sm:text-sm font-medium focus:outline-none focus:ring-2 focus:ring-[#F28C28] focus:bg-white transition"
                  />
                  <button
                    type="submit"
                    className="absolute right-1.5 top-1.5 bottom-1.5 px-3 bg-[#F28C28] hover:bg-orange-600 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition"
                  >
                    <Barcode className="w-4 h-4" />
                    <span className="hidden sm:inline">Scan</span>
                  </button>
                </form>

                {/* Scan result strip: added to cart / barcode not registered.
                    Shown inline (never a blocking alert) so the scanner can
                    keep firing straight through. */}
                {scanMessage && (
                  <div
                    role="status"
                    aria-live="polite"
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold border ${
                      scanMessage.kind === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : 'bg-rose-50 border-rose-200 text-rose-700'
                    }`}
                  >
                    {scanMessage.kind === 'success' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                    )}
                    <span className="truncate">{scanMessage.text}</span>
                  </div>
                )}
              </div>

              {/* Parked Carts and Shortcuts */}
              <div className="flex items-center gap-2">
                {parkedCarts.length > 0 && (
                  <button
                    onClick={() => setShowParkedModal(true)}
                    className="flex items-center gap-1.5 px-3 py-2 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 border border-amber-300 rounded-xl text-xs font-bold transition"
                  >
                    <PauseCircle className="w-4 h-4 text-amber-600" />
                    <span>Parked Sales ({parkedCarts.length})</span>
                  </button>
                )}

                <button
                  onClick={onOpenCustomerDisplay}
                  className="hidden xl:flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition"
                >
                  <Monitor className="w-3.5 h-3.5 text-slate-500" />
                  <span>Customer View</span>
                </button>
              </div>
            </div>

            {/* Category Filter Pills */}
            <div className="px-4 py-2 bg-white/70 border-b border-slate-200/80 overflow-x-auto flex items-center gap-2">
              {categories.map((cat) => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition ${
                    selectedCategory === cat
                      ? 'bg-[#102A4C] text-white shadow-sm'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {/* Products Grid matching the 9 items in screenshot */}
            <div className="flex-1 p-3 sm:p-4 overflow-y-auto">
              {filteredProducts.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-8">
                  <ShoppingBag className="w-12 h-12 text-slate-300 mb-3" />
                  <h3 className="font-bold text-slate-700 text-sm">No products found</h3>
                  <p className="text-xs text-slate-400 mt-1 max-w-sm">
                    Try scanning another barcode or clearing your search filter.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3.5">
                  {filteredProducts.map((product) => {
                    const isInCart = cart.find((c) => c.product.id === product.id);
                    return (
                      <div
                        key={product.id}
                        onClick={() => {
                          const result = addToCart(product);
                          if (result.ok) {
                            if (beepEnabled) playScannerBeep();
                            showScanMessage(
                              'success',
                              `${product.name} added — ${result.quantity ?? 1} in cart.`
                            );
                          } else {
                            showScanMessage(
                              'error',
                              result.message || 'Could not add this product to the cart.'
                            );
                          }
                        }}
                        className="group bg-white rounded-2xl border border-slate-200/90 hover:border-orange-500 hover:shadow-md p-3 flex flex-col justify-between cursor-pointer transition transform active:scale-[0.98]"
                      >
                        <div className="relative aspect-square w-full rounded-xl overflow-hidden bg-slate-50 mb-2.5">
                          <img
                            src={product.image_url}
                            alt={product.name}
                            className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                            loading="lazy"
                          />
                          <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-md bg-white/90 backdrop-blur-sm text-[10px] font-bold text-slate-700 border border-slate-200">
                            {product.stock_quantity} left
                          </span>
                          {isInCart && (
                            <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded-md bg-[#F28C28] text-white text-[11px] font-extrabold shadow">
                              {isInCart.quantity} in cart
                            </span>
                          )}
                        </div>

                        <div>
                          <h4 className="font-bold text-xs text-slate-900 line-clamp-1 group-hover:text-[#F28C28] transition">
                            {product.name}
                          </h4>
                          <div className="flex items-center justify-between mt-1">
                            <span className="text-xs font-black text-slate-900">
                              {formatGHS(product.selling_price)}
                            </span>
                            <span className="text-[10px] text-slate-400">{product.unit}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Right Cart & Payment Panel */}
          <aside className="w-full md:w-80 lg:w-96 bg-white border-t md:border-t-0 md:border-l border-slate-200 flex flex-col justify-between shadow-xl z-20">
            {/* Cart Header */}
            <div className="p-3.5 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h2 className="font-extrabold text-sm text-slate-900">
                  Current Sale ({cart.reduce((acc, c) => acc + c.quantity, 0)})
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {cart.length > 0 && (
                  <>
                    <button
                      onClick={handleParkCart}
                      title="Park / Hold Sale"
                      className="text-xs font-bold text-amber-600 hover:text-amber-700 flex items-center gap-1 bg-amber-50 px-2 py-1 rounded-lg border border-amber-200"
                    >
                      <PauseCircle className="w-3.5 h-3.5" />
                      <span>Park</span>
                    </button>

                    <button
                      onClick={clearCart}
                      title="Clear cart"
                      className="text-xs font-bold text-rose-500 hover:text-rose-600 flex items-center gap-1"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Clear</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Cart Items List */}
            <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 max-h-[35vh] md:max-h-none">
              {cart.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-400">
                  <ShoppingBag className="w-12 h-12 stroke-[1.5] mb-2 opacity-40 text-[#F28C28]" />
                  <p className="text-xs font-bold text-slate-600">Cart is empty</p>
                  <p className="text-[11px] mt-0.5">Scan a barcode or tap items to ring up sale</p>
                </div>
              ) : (
                cart.map((item) => (
                  <div
                    key={item.product.id}
                    className="flex items-center justify-between gap-2.5 p-2 rounded-xl border border-slate-100 hover:border-slate-200 bg-slate-50/60"
                  >
                    <img
                      src={item.product.image_url}
                      alt={item.product.name}
                      className="w-10 h-10 rounded-lg object-cover border border-slate-200 flex-shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <h4 className="text-xs font-bold text-slate-900 truncate">
                        {item.product.name}
                      </h4>
                      <p className="text-[11px] text-slate-500 font-medium">
                        {formatGHS(item.product.selling_price)}
                        {item.discount_percent > 0 && (
                          <span className="ml-1 text-emerald-600 font-bold">
                            (-{item.discount_percent}%)
                          </span>
                        )}
                      </p>
                    </div>

                    {/* Qty +/- Controls */}
                    <div className="flex items-center gap-0.5 bg-white border border-slate-200 rounded-lg p-0.5">
                      <button
                        onClick={() => updateQuantity(item.product.id, -1)}
                        className="w-6 h-6 rounded flex items-center justify-center hover:bg-slate-100 text-slate-600"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-6 text-center text-xs font-extrabold text-slate-900">
                        {item.quantity}
                      </span>
                      <button
                        onClick={() => updateQuantity(item.product.id, 1)}
                        className="w-6 h-6 rounded flex items-center justify-center hover:bg-slate-100 text-slate-600"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>

                    <div className="text-right flex flex-col items-end">
                      <p className="text-xs font-extrabold text-slate-900">
                        {formatGHS(
                          item.product.selling_price *
                            item.quantity *
                            (1 - item.discount_percent / 100)
                        )}
                      </p>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <button
                          onClick={() => {
                            setDiscountItem(item);
                            setDiscountPercentInput(item.discount_percent || 5);
                          }}
                          className="text-[10px] font-bold text-slate-400 hover:text-emerald-600"
                          title="Apply discount"
                        >
                          %
                        </button>
                        <button
                          onClick={() => removeFromCart(item.product.id)}
                          className="text-slate-400 hover:text-rose-500 transition"
                        >
                          <Trash2 className="w-3.5 h-3.5 inline" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Totals & Payment Actions Area */}
            <div className="p-3.5 border-t border-slate-200 bg-slate-50/90">
              <div className="space-y-1 text-xs text-slate-600 mb-3">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span className="font-semibold text-slate-900">{formatGHS(totals.subtotal)}</span>
                </div>
                {totals.discountTotal > 0 && (
                  <div className="flex justify-between text-emerald-600 font-semibold">
                    <span>Discounts</span>
                    <span>-{formatGHS(totals.discountTotal)}</span>
                  </div>
                )}
                <div className="flex justify-between text-base font-black text-slate-900 pt-1.5 border-t border-slate-200">
                  <span>Total Due</span>
                  <span className="text-[#F28C28]">{formatGHS(totals.total)}</span>
                </div>
              </div>

              {/* No open shift: this till cannot ring up sales until the drawer is opened */}
              {!currentShift && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-amber-800">
                    <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                    <span>Open a shift to start selling &mdash; checkout is locked until the drawer is opened.</span>
                  </div>
                  <button
                    onClick={() => setShowOpenShiftModal(true)}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-black transition"
                  >
                    Open Shift
                  </button>
                </div>
              )}

              {/* Payment Method Action Buttons matching screenshot */}
              <div className="grid grid-cols-3 gap-2 mb-2.5">
                <button
                  disabled={cart.length === 0 || !currentShift}
                  onClick={() => {
                    setCashTendered(Math.ceil(totals.total));
                    setActivePaymentModal('cash');
                  }}
                  className="py-2 px-1.5 rounded-xl bg-[#F28C28] hover:bg-orange-600 disabled:opacity-40 text-white font-bold text-xs flex flex-col items-center justify-center gap-1 shadow-sm transition"
                >
                  <Banknote className="w-4 h-4" />
                  <span>Cash</span>
                </button>

                <button
                  disabled={cart.length === 0 || !currentShift}
                  onClick={() => {
                    resetMomoModal();
                    setActivePaymentModal('momo');
                  }}
                  className="py-2 px-1.5 rounded-xl bg-[#102A4C] hover:bg-slate-800 disabled:opacity-40 text-white font-bold text-xs flex flex-col items-center justify-center gap-1 shadow-sm transition"
                >
                  <Phone className="w-4 h-4" />
                  <span>MoMo</span>
                </button>

                <button
                  disabled={cart.length === 0 || !currentShift}
                  onClick={() => setActivePaymentModal('card')}
                  className="py-2 px-1.5 rounded-xl bg-[#102A4C] hover:bg-slate-800 disabled:opacity-40 text-white font-bold text-xs flex flex-col items-center justify-center gap-1 shadow-sm transition"
                >
                  <CreditCard className="w-4 h-4" />
                  <span>Card</span>
                </button>
              </div>

              {/* Big Orange "Print Receipt" Checkout Action */}
              <button
                disabled={cart.length === 0 || !currentShift}
                onClick={() =>
                  handleFinalizeSale('cash', { cash_tendered: totals.total, change_due: 0 })
                }
                className="w-full py-2.5 rounded-xl bg-[#F28C28] hover:bg-orange-600 disabled:opacity-40 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-orange-500/30 transition transform active:scale-[0.99]"
              >
                <Printer className="w-4 h-4" />
                <span>Instant Checkout & Print</span>
              </button>
            </div>
          </aside>
        </>
      )}

      {/* ========================================================================= */}
      {/* 2. SALES HISTORY VIEW */}
      {/* ========================================================================= */}
      {activeTab === 'history' && (
        <section className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto bg-white">
          <div className="max-w-5xl mx-auto space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-xl font-black text-slate-900">Cashier Sales Ledger & Receipts</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  View recent orders at Till #01, reprint receipts, and process customer refunds
                </p>
              </div>
              <span className="text-xs font-bold text-slate-600 bg-slate-100 px-3 py-1 rounded-full border border-slate-200">
                {sales.length} Total Store Invoices
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-400 font-semibold">
                    <th className="pb-3">Invoice #</th>
                    <th className="pb-3">Time</th>
                    <th className="pb-3">Customer</th>
                    <th className="pb-3">Items</th>
                    <th className="pb-3">Payment</th>
                    <th className="pb-3">Total Amount</th>
                    <th className="pb-3">Status</th>
                    <th className="pb-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sales.map((sale) => (
                    <tr key={sale.id} className="hover:bg-slate-50/70">
                      <td className="py-3 font-bold text-slate-900">{sale.invoice_number}</td>
                      <td className="py-3 text-slate-500">
                        {new Date(sale.created_at).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="py-3 text-slate-700 font-medium">
                        {sale.customer_name || 'Walk-in Shopper'}
                      </td>
                      <td className="py-3 text-slate-600">
                        {sale.items?.reduce((acc, i) => acc + i.quantity, 0) || 1} items
                      </td>
                      <td className="py-3">
                        <span className="px-2 py-0.5 rounded font-bold text-[10px] uppercase bg-slate-100 text-slate-700">
                          {sale.payment_method.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3 font-black text-slate-900">
                        {formatGHS(sale.total_amount)}
                      </td>
                      <td className="py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold capitalize ${
                            sale.status === 'refunded'
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-emerald-100 text-emerald-700'
                          }`}
                        >
                          {sale.status}
                        </span>
                      </td>
                      <td className="py-3 text-right space-x-2">
                        <button
                          onClick={() => onPrintLastReceipt(sale)}
                          className="px-2.5 py-1 rounded bg-[#102A4C] hover:bg-slate-800 text-white font-bold text-[10px] transition"
                        >
                          Reprint
                        </button>
                        {sale.status !== 'refunded' && (
                          <button
                            onClick={() => {
                              if (confirm(`Process customer refund for ${sale.invoice_number}?`)) {
                                db.refundSale(sale.id, 'Cashier return approved');
                              }
                            }}
                            className="px-2.5 py-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-600 font-bold text-[10px] transition"
                          >
                            Refund
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* ========================================================================= */}
      {/* 3. PRICE & BARCODE CHECKER VIEW */}
      {/* ========================================================================= */}
      {activeTab === 'checker' && (
        <section className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto bg-slate-50">
          <div className="max-w-2xl mx-auto space-y-6">
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm text-center">
              <div className="w-12 h-12 rounded-2xl bg-orange-500/10 text-[#F28C28] flex items-center justify-center mx-auto mb-3">
                <Barcode className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-black text-slate-900">Retail Price & Stock Checker</h2>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                Scan any barcode or type a product name to verify shelf pricing, unit packaging, and
                current stock levels without altering the customer's cart.
              </p>

              <div className="mt-6 relative max-w-lg mx-auto">
                <Search className="w-4 h-4 absolute left-3.5 top-3.5 text-slate-400" />
                <input
                  ref={checkerInputRef}
                  type="text"
                  autoFocus
                  placeholder="Scan or enter barcode (e.g. 8998866200234)..."
                  value={checkerQuery}
                  onChange={(e) => handleCheckerSearch(e.target.value)}
                  className="w-full pl-10 pr-4 py-3 bg-slate-50 border border-slate-300 rounded-xl text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#F28C28] focus:bg-white transition"
                />
              </div>
            </div>

            {/* Checked Product Card */}
            {checkedProduct ? (
              <div className="bg-white p-6 rounded-2xl border-2 border-orange-500/40 shadow-md">
                <div className="flex flex-col sm:flex-row gap-5 items-center sm:items-start">
                  <img
                    src={checkedProduct.image_url}
                    alt={checkedProduct.name}
                    className="w-32 h-32 rounded-xl object-cover border border-slate-200"
                  />
                  <div className="flex-1 space-y-2 text-center sm:text-left">
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-orange-100 text-[#F28C28]">
                      {checkedProduct.category_name}
                    </span>
                    <h3 className="text-xl font-black text-slate-900">{checkedProduct.name}</h3>
                    <p className="text-xs font-mono text-slate-500">
                      Barcode: <strong>{checkedProduct.barcode}</strong> | SKU: {checkedProduct.sku}
                    </p>

                    <div className="pt-2 flex flex-wrap items-baseline gap-4">
                      <div>
                        <span className="text-[10px] font-bold text-slate-400 uppercase">
                          Selling Price
                        </span>
                        <h4 className="text-2xl font-black text-slate-900">
                          {formatGHS(checkedProduct.selling_price)}
                        </h4>
                      </div>

                      <div>
                        <span className="text-[10px] font-bold text-slate-400 uppercase">
                          Stock Available
                        </span>
                        <p
                          className={`text-sm font-black ${
                            checkedProduct.stock_quantity <= checkedProduct.min_stock_threshold
                              ? 'text-rose-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          {checkedProduct.stock_quantity} {checkedProduct.unit}s
                        </p>
                      </div>
                    </div>

                    <div className="pt-3">
                      <button
                        onClick={() => {
                          const result = addToCart(checkedProduct);
                          if (result.ok) {
                            if (beepEnabled) playScannerBeep();
                            showScanMessage(
                              'success',
                              `${checkedProduct.name} added — ${result.quantity ?? 1} in cart.`
                            );
                          } else {
                            showScanMessage(
                              'error',
                              result.message || 'Could not add this product to the cart.'
                            );
                          }
                          setActiveTab('pos');
                        }}
                        className="flex items-center gap-2 px-4 py-2 bg-[#F28C28] hover:bg-orange-600 text-white rounded-xl text-xs font-bold shadow-md transition"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Add To Current Sale</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : checkerQuery.trim() ? (
              <div className="bg-white p-6 rounded-2xl border border-slate-200 text-center text-slate-500">
                <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
                <p className="text-xs font-bold text-slate-700">No match for "{checkerQuery}"</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Check the barcode digits and try again.
                </p>
              </div>
            ) : null}
          </div>
        </section>
      )}

      {/* ========================================================================= */}
      {/* 4. SHIFT & CASH DRAWER VIEW */}
      {/* ========================================================================= */}
      {activeTab === 'shift' && (
        <section className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto bg-slate-50">
          <div className="max-w-4xl mx-auto space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-black text-slate-900">Shift & Cash Drawer Management</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Track cash float, cash drop movements, mobile money reconciliations, and close
                  shift
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {terminalSettings.cash_drawer_enabled && (
                  <button
                    type="button"
                    onClick={() => void handlePopCashDrawer(false)}
                    disabled={drawerBusy}
                    className="flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 rounded-xl text-xs font-bold transition shadow-sm disabled:opacity-50"
                  >
                    <Printer className="w-4 h-4 text-[#F28C28]" />
                    <span>{drawerBusy ? 'Opening…' : 'Open Cash Drawer'}</span>
                  </button>
                )}

                {currentShift ? (
                  <>
                    <button
                      onClick={() => setShowCashMovementModal('cash_in')}
                      className="flex items-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-sm"
                    >
                      <ArrowDownLeft className="w-4 h-4" />
                      <span>Cash In (Float)</span>
                    </button>

                    <button
                      onClick={() => setShowCashMovementModal('cash_out')}
                      className="flex items-center gap-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold transition shadow-sm"
                    >
                      <ArrowUpRight className="w-4 h-4" />
                      <span>Cash Out (Drop)</span>
                    </button>

                    <button
                      onClick={() => setShowCloseShiftModal(true)}
                      className="flex items-center gap-1.5 px-3.5 py-2 bg-[#F28C28] hover:bg-orange-600 text-white rounded-xl text-xs font-bold transition shadow-sm"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Close Shift</span>
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => setShowOpenShiftModal(true)}
                    className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-sm"
                  >
                    <PlayCircle className="w-4 h-4" />
                    <span>Open Shift</span>
                  </button>
                )}
              </div>
            </div>

            {drawerFeedback && (
              <div
                role="status"
                className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-semibold ${
                  drawerFeedback.kind === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-amber-50 border-amber-200 text-amber-800'
                }`}
              >
                <span>{drawerFeedback.text}</span>
                <span className="text-[11px] opacity-75">
                  {bridgeStatus.state === 'online'
                    ? `Bridge: ${bridgeStatus.transport}`
                    : 'Bridge offline'}
                </span>
              </div>
            )}

            {!currentShift && (
              <div className="flex items-start gap-3 p-4 rounded-2xl bg-amber-50 border border-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-500 mt-0.5 flex-shrink-0" />
                <p className="text-xs text-amber-800 leading-relaxed">
                  <span className="font-black">No shift open on this till.</span> Open one to
                  record cash float, cash drops and the closing count — until then there is no
                  drawer to reconcile.
                </p>
              </div>
            )}

            {/* Shift Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-xs font-semibold text-slate-500">Opening Float</span>
                <h3 className="text-2xl font-black text-slate-900 mt-1">
                  {formatGHS(currentShift?.opening_cash ?? 0)}
                </h3>
                <p className="text-[11px] text-slate-400 mt-1">Started at till opening</p>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-xs font-semibold text-slate-500">Cash Sales (Shift)</span>
                <h3 className="text-2xl font-black text-emerald-600 mt-1">
                  {formatGHS(currentShift?.cash_sales ?? 0)}
                </h3>
                <p className="text-[11px] text-emerald-600 mt-1">Direct cash tendered</p>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-xs font-semibold text-slate-500">Mobile Money Sales</span>
                <h3 className="text-2xl font-black text-blue-600 mt-1">
                  {formatGHS(
                    salesSinceShift
                      .filter((s) => s.payment_method === 'mobile_money')
                      .reduce((acc, curr) => acc + curr.total_amount, 0)
                  )}
                </h3>
                <p className="text-[11px] text-blue-600 mt-1">MTN &amp; Telecel Cash this shift</p>
              </div>

              <div className="bg-gradient-to-br from-[#102A4C] to-slate-800 text-white p-5 rounded-2xl shadow-sm">
                <span className="text-xs font-semibold text-slate-300">Expected Cash In Till</span>
                <h3 className="text-2xl font-black text-white mt-1">
                  {formatGHS(currentShift?.expected_cash ?? 0)}
                </h3>
                <p className="text-[11px] text-orange-300 mt-1">Float + Cash Sales</p>
              </div>
            </div>

            {/* Cash Drawer Movements Ledger */}
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
              <h3 className="text-sm font-bold text-slate-900 mb-3">
                Cash In / Cash Out Movements Ledger
              </h3>
              {cashMovements.length === 0 ? (
                <p className="text-xs text-slate-400 py-4 text-center">
                  No cash drawer movements recorded in this shift.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                        <th className="pb-2">Time</th>
                        <th className="pb-2">Movement Type</th>
                        <th className="pb-2">Reason</th>
                        <th className="pb-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {cashMovements.map((m) => (
                        <tr key={m.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 text-slate-500">
                            {new Date(m.created_at).toLocaleTimeString()}
                          </td>
                          <td className="py-2.5">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                m.type === 'cash_in'
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : 'bg-rose-100 text-rose-700'
                              }`}
                            >
                              {m.type === 'cash_in' ? 'Cash In (Float)' : 'Cash Out (Drop)'}
                            </span>
                          </td>
                          <td className="py-2.5 text-slate-700">{m.reason}</td>
                          <td className="py-2.5 text-right font-black text-slate-900">
                            {formatGHS(m.amount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Terminal & hardware settings now live in the Shop Owner dashboard — cashiers cannot change them. */}

      {/* Animated receipt printing display — automatic: prints, then self-dismisses */}
      {printingSale && (
        <ReceiptPrinterModal
          sale={printingSale}
          tenant={currentTenant}
          paperSize={terminalSettings.printer_paper_size}
          onPrint={() => onPrintLastReceipt(printingSale, { autoPrint: true })}
          onClose={() => setPrintingSale(null)}
        />
      )}

      {/* ========================================================================= */}
      {/* MODALS: CASH, MOMO, CARD, PARKED CARTS, CASH MOVEMENTS, CLOSE SHIFT */}
      {/* ========================================================================= */}

      {/* 1. Cash Payment Modal */}
      {activePaymentModal === 'cash' && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100">
            <h3 className="text-lg font-black text-slate-900 flex items-center gap-2 mb-1">
              <Banknote className="w-5 h-5 text-[#F28C28]" />
              <span>Cash Payment & Change</span>
            </h3>
            <p className="text-xs text-slate-500 mb-4">
              Total Due: <strong className="text-slate-900 text-sm">{formatGHS(totals.total)}</strong>
            </p>

            {/* Quick GHS Bill selection buttons */}
            <div className="mb-4">
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Quick Ghanaian Cedi Bills:
              </label>
              <div className="grid grid-cols-5 gap-2">
                {[10, 20, 50, 100, 200].map((bill) => (
                  <button
                    key={bill}
                    type="button"
                    onClick={() => setCashTendered(bill)}
                    className="py-1.5 rounded-lg border border-slate-300 font-bold text-xs text-slate-800 hover:bg-orange-50 hover:border-orange-500 hover:text-[#F28C28] transition"
                  >
                    GH₵ {bill}
                  </button>
                ))}
              </div>
            </div>

            {/* Manual Tendered input */}
            <div className="mb-4">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Amount Tendered (GH₵):
              </label>
              <input
                type="number"
                step="0.5"
                value={cashTendered || ''}
                onChange={(e) => setCashTendered(parseFloat(e.target.value) || 0)}
                className="w-full p-3 bg-slate-50 border border-slate-300 rounded-xl font-black text-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28]"
                placeholder="0.00"
              />
            </div>

            {/* Change Calculation Box */}
            <div
              className={`p-4 rounded-xl mb-5 flex items-center justify-between border ${
                cashChange.isSufficient
                  ? 'bg-emerald-50 border-emerald-200'
                  : 'bg-rose-50 border-rose-200'
              }`}
            >
              <div>
                <p className="text-xs font-semibold text-slate-600">Change Due to Customer</p>
                <h4
                  className={`text-2xl font-black mt-0.5 ${
                    cashChange.isSufficient ? 'text-emerald-700' : 'text-rose-600'
                  }`}
                >
                  {formatGHS(cashChange.changeDue)}
                </h4>
              </div>
              {cashChange.isSufficient ? (
                <CheckCircle2 className="w-8 h-8 text-emerald-500" />
              ) : (
                <span className="text-xs font-bold text-rose-600">Insufficient</span>
              )}
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setActivePaymentModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 font-bold text-xs text-slate-700 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!cashChange.isSufficient || !currentShift}
                onClick={() =>
                  handleFinalizeSale('cash', {
                    cash_tendered: cashTendered,
                    change_due: cashChange.changeDue,
                  })
                }
                className="flex-1 py-2.5 rounded-xl bg-[#F28C28] hover:bg-orange-600 disabled:opacity-40 text-white font-extrabold text-xs shadow-md transition"
              >
                Confirm Cash & Print
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Mobile Money Instant STK Push Modal */}
      {activePaymentModal === 'momo' && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
                  <Phone className="w-5 h-5 text-amber-500" />
                  <span>Instant MoMo Prompt</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Total Due: <strong className="text-slate-900 text-sm">{formatGHS(totals.total)}</strong>
                </p>
              </div>
              {effectiveMomoLabel && (
                <span className="px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-extrabold">
                  {effectiveMomoLabel}
                </span>
              )}
            </div>

            {momoFlowState === 'awaiting_pin' ? (
              <div className="space-y-4">
                <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 text-center space-y-2">
                  <Loader2 className="w-10 h-10 text-emerald-600 animate-spin mx-auto" />
                  <p className="text-sm font-black text-slate-900">
                    Waiting for Customer MoMo PIN
                  </p>
                  <p className="text-xs text-slate-600">
                    Prompt sent to{' '}
                    <strong className="font-mono text-slate-900">
                      {formatGhanaMomoDisplay(momoPhone)}
                    </strong>{' '}
                    ({effectiveMomoLabel}). Receipt prints automatically as soon as they approve.
                  </p>
                  {momoActiveTx?.reference && (
                    <p className="text-[11px] font-mono text-slate-500">
                      Session Ref: {momoActiveTx.reference}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleCancelMomoPrompt(false)}
                    className="py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 font-bold text-xs text-slate-700 transition"
                  >
                    Cancel / Edit Number
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCancelMomoPrompt(true)}
                    className="py-2.5 rounded-xl bg-[#F28C28] hover:bg-orange-600 text-white font-bold text-xs transition"
                  >
                    Switch to Cash
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void handleSendMomoPrompt()}
                  className="w-full py-2 rounded-xl text-[11px] font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-100 inline-flex items-center justify-center gap-1.5 transition"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Resend PIN Prompt</span>
                </button>
              </div>
            ) : momoFlowState === 'otp_required' ? (
              <div className="space-y-4 text-xs">
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-1">
                  <div className="flex items-center gap-2 font-black text-amber-900">
                    <ShieldCheck className="w-4 h-4" />
                    <span>First-Time Number Verification (OTP)</span>
                  </div>
                  <p className="text-amber-800">
                    Moolre sent a 6-digit verification code to{' '}
                    <strong className="font-mono">{formatGhanaMomoDisplay(momoPhone)}</strong>. Ask
                    the customer for the code to trigger their PIN prompt.
                  </p>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    SMS Verification Code (OTP):
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={8}
                    autoFocus
                    value={momoOtpCode}
                    onChange={(e) => setMomoOtpCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="Enter 6-digit code"
                    className="w-full p-3 bg-slate-50 border border-slate-300 rounded-xl font-mono text-lg font-black text-center tracking-widest text-slate-900"
                  />
                </div>

                {momoError && (
                  <p className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-bold">
                    {momoError}
                  </p>
                )}

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handleCancelMomoPrompt(false)}
                    className="flex-1 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 font-bold text-xs text-slate-700 transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={momoOtpCode.trim().length < 4}
                    onClick={() => void handleSendMomoPrompt(momoPhone, momoOtpCode.trim())}
                    className="flex-1 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-40 text-white font-extrabold text-xs shadow-md transition"
                  >
                    Verify &amp; Send PIN Prompt
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4 text-xs font-semibold text-slate-700">
                {/* Loyalty Customer Quick-Pick */}
                {shopCustomers.some((c) => Boolean(c.phone)) && (
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600">
                        <Users className="w-3.5 h-3.5 text-[#F28C28]" />
                        <span>Loyalty Customer Quick-Pick</span>
                      </span>
                      {selectedMomoCustomer && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedMomoCustomer(null);
                            setMomoPhone('');
                          }}
                          className="text-[10px] font-bold text-rose-600 hover:underline"
                        >
                          Clear ({selectedMomoCustomer.name})
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      value={momoCustomerSearch}
                      onChange={(e) => setMomoCustomerSearch(e.target.value)}
                      placeholder="Search loyalty name or phone..."
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-[11px] text-slate-900"
                    />
                    {filteredLoyaltyCustomers.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {filteredLoyaltyCustomers.map((cust) => {
                          const isSelected = selectedMomoCustomer?.id === cust.id;
                          return (
                            <button
                              key={cust.id}
                              type="button"
                              onClick={() => {
                                setSelectedMomoCustomer(cust);
                                setMomoPhone(toLocalGhanaDigits(cust.phone));
                                setMomoNetworkOverride(null);
                                setMomoError('');
                              }}
                              className={`px-2 py-1 rounded-lg border text-[11px] font-bold transition ${
                                isSelected
                                  ? 'bg-[#102A4C] text-white border-[#102A4C]'
                                  : 'bg-white text-slate-700 border-slate-200 hover:border-amber-400'
                              }`}
                            >
                              {cust.name} ({toLocalGhanaDigits(cust.phone)})
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Customer Phone Number + Auto Network Detection */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-bold text-slate-800">
                      Customer MoMo Number (or Customer Display Keypad):
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowNetworkOverride((v) => !v)}
                      className="text-[11px] font-bold text-slate-500 hover:text-slate-900 underline"
                    >
                      {showNetworkOverride ? 'Hide network' : 'Ported number?'}
                    </button>
                  </div>
                  <input
                    type="tel"
                    inputMode="numeric"
                    autoFocus
                    value={momoPhone}
                    onChange={(e) => {
                      setMomoPhone(toLocalGhanaDigits(e.target.value));
                      setMomoError('');
                      if (momoFlowState === 'failed') setMomoFlowState('entering');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleSendMomoPrompt();
                      }
                    }}
                    className="w-full p-3 bg-slate-50 border border-slate-300 rounded-xl font-mono text-lg font-black text-slate-900 tracking-wider focus:outline-none focus:ring-2 focus:ring-amber-500"
                    placeholder="024 123 4567"
                  />
                  <div className="flex items-center justify-between mt-1.5 text-[11px]">
                    <span className="text-slate-500">
                      {displayConnection === 'connected'
                        ? 'Synced live with Customer Display keypad'
                        : 'Auto-detects MTN, Telecel, or AT from first 3 digits'}
                    </span>
                    {autoDetectedNetwork && !momoNetworkOverride && (
                      <span className="font-extrabold text-emerald-700">
                        ✓ {autoDetectedNetwork.shortLabel}
                      </span>
                    )}
                  </div>
                </div>

                {/* Optional MNP Carrier Override */}
                {showNetworkOverride && (
                  <div className="grid grid-cols-3 gap-2">
                    {(['MTN', 'TELECEL', 'AT'] as GhanaMomoChannel[]).map((ch) => {
                      const info = GHANA_MOMO_NETWORKS[ch];
                      const active = effectiveMomoChannel === ch;
                      return (
                        <button
                          key={ch}
                          type="button"
                          onClick={() => setMomoNetworkOverride(ch)}
                          className={`py-2 px-2 rounded-xl border text-center text-[11px] font-bold transition ${
                            active
                              ? 'border-amber-500 bg-amber-50 text-amber-800'
                              : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {info.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                )}

                {momoError && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-start gap-2">
                    <XCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                    <span>{momoError}</span>
                  </div>
                )}

                <div className="flex items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleCancelMomoPrompt(false)}
                    className="flex-1 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 font-bold text-xs text-slate-700 transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={momoFlowState === 'submitting' || toLocalGhanaDigits(momoPhone).length < 10}
                    onClick={() => void handleSendMomoPrompt()}
                    className="flex-[1.5] py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-40 text-white font-extrabold text-xs shadow-md transition inline-flex items-center justify-center gap-2"
                  >
                    {momoFlowState === 'submitting' ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Sending Prompt…</span>
                      </>
                    ) : (
                      <span>Send MoMo PIN Prompt →</span>
                    )}
                  </button>
                </div>

                {/* Emergency Offline / Network-Down Manual Fallback */}
                <div className="pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowManualFallback((v) => !v)}
                    className="text-[11px] font-bold text-slate-500 hover:text-slate-800 inline-flex items-center gap-1"
                  >
                    <KeyRound className="w-3 h-3" />
                    <span>
                      {showManualFallback
                        ? 'Hide offline fallback'
                        : 'Telco / gateway offline? Record manual SMS confirmation'}
                    </span>
                  </button>

                  {showManualFallback && (
                    <div className="mt-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                      <p className="text-[11px] text-slate-600">
                        Use only when internet or Moolre is unreachable. Enter the exact SMS Transaction ID shown on the shop MoMo confirmation.
                      </p>
                      <input
                        type="text"
                        value={manualMomoRef}
                        onChange={(e) => setManualMomoRef(e.target.value)}
                        placeholder="SMS Transaction ID (e.g. 38492019482)"
                        className="w-full p-2 bg-white border border-slate-300 rounded-lg font-mono text-xs text-slate-900"
                      />
                      <button
                        type="button"
                        disabled={manualMomoRef.trim().length < 4}
                        onClick={() =>
                          handleFinalizeSale(
                            'mobile_money',
                            {
                              momo_network: effectiveMomoLabel || 'Mobile Money',
                              momo_number: formatGhanaMomoDisplay(momoPhone) || undefined,
                              momo_reference: `MANUAL-${manualMomoRef.trim()}`,
                            },
                            selectedMomoCustomer?.name
                          )
                        }
                        className="w-full py-2 rounded-lg bg-[#102A4C] hover:bg-slate-800 disabled:opacity-40 text-white font-bold text-[11px]"
                      >
                        Record Offline MoMo &amp; Print Receipt
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. Card Payment Modal */}
      {activePaymentModal === 'card' && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100">
            <h3 className="text-lg font-black text-slate-900 flex items-center gap-2 mb-1">
              <CreditCard className="w-5 h-5 text-blue-600" />
              <span>POS Card Terminal</span>
            </h3>
            <p className="text-xs text-slate-500 mb-4">
              Swipe/insert card for <strong className="text-slate-900">{formatGHS(totals.total)}</strong>
            </p>

            <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-200 text-center mb-6">
              <p className="text-xs font-bold text-blue-900">Waiting for PIN / contactless tap...</p>
              <p className="text-[11px] text-blue-700 mt-1">Visa, Mastercard, & Gh-Link accepted</p>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setActivePaymentModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-100 font-bold text-xs text-slate-700 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() =>
                  handleFinalizeSale('card', {
                    card_reference: `CARD-${Math.floor(100000 + Math.random() * 900000)}`,
                  })
                }
                className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs shadow-md transition"
              >
                Confirm Card Approved
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. Parked Carts Modal */}
      {showParkedModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-100 max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                <PauseCircle className="w-5 h-5 text-amber-500" />
                <span>Held & Parked Sales ({parkedCarts.length})</span>
              </h3>
              <button
                onClick={() => setShowParkedModal(false)}
                className="text-slate-400 hover:text-slate-600 text-lg font-bold"
              >
                ✕
              </button>
            </div>

            <div className="flex-1 overflow-y-auto py-4 space-y-3">
              {parkedCarts.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">No held sales currently.</p>
              ) : (
                parkedCarts.map((p) => (
                  <div
                    key={p.id}
                    className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between"
                  >
                    <div>
                      <p className="text-xs font-bold text-slate-900">{p.customer_name}</p>
                      <p className="text-[11px] text-slate-500">
                        {p.items.length} items • {formatGHS(p.total_amount)}
                      </p>
                      {p.notes && <p className="text-[10px] text-amber-600 mt-0.5">{p.notes}</p>}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleResumeParkedCart(p)}
                        className="px-3 py-1.5 bg-[#F28C28] hover:bg-orange-600 text-white text-xs font-bold rounded-lg transition"
                      >
                        Resume Till
                      </button>
                      <button
                        onClick={() => db.deleteParkedCart(p.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* 5. Line Item Discount Modal */}
      {discountItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-2xl border border-slate-100">
            <h3 className="text-base font-black text-slate-900 flex items-center gap-2 mb-1">
              <Percent className="w-4 h-4 text-emerald-600" />
              <span>Apply Discount</span>
            </h3>
            <p className="text-xs text-slate-500 mb-4">{discountItem.product.name}</p>

            <div className="grid grid-cols-4 gap-2 mb-4">
              {[5, 10, 15, 20].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setDiscountPercentInput(pct)}
                  className={`py-2 rounded-lg border text-xs font-bold transition ${
                    discountPercentInput === pct
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {pct}%
                </button>
              ))}
            </div>

            <div className="mb-5">
              <label className="block text-xs font-bold text-slate-700 mb-1">Custom Percent:</label>
              <input
                type="number"
                min="0"
                max="100"
                value={discountPercentInput}
                onChange={(e) => setDiscountPercentInput(parseInt(e.target.value, 10) || 0)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDiscountItem(null)}
                className="flex-1 py-2 rounded-xl border border-slate-200 font-bold text-xs text-slate-600"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleApplyLineDiscount(discountPercentInput)}
                className="flex-1 py-2 rounded-xl bg-emerald-600 text-white font-bold text-xs"
              >
                Apply
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. Cash In / Cash Out Modal */}
      {showCashMovementModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleRecordCashMovement}
            className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100"
          >
            <h3 className="text-base font-black text-slate-900 mb-1">
              {showCashMovementModal === 'cash_in' ? 'Cash In (Float Entry)' : 'Cash Out (Drop / Expense)'}
            </h3>
            <p className="text-xs text-slate-500 mb-4">Record cash moving in or out of Till #01</p>

            <div className="space-y-3 text-xs font-semibold text-slate-700 mb-5">
              <div>
                <label className="block mb-1">Amount (GH₵):</label>
                <input
                  type="number"
                  step="1"
                  required
                  value={movementAmount}
                  onChange={(e) => setMovementAmount(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-black text-lg text-slate-900"
                />
              </div>

              <div>
                <label className="block mb-1">Reason / Description:</label>
                <input
                  type="text"
                  required
                  value={movementReason}
                  onChange={(e) => setMovementReason(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-medium"
                  placeholder="e.g. Change float from supervisor"
                />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowCashMovementModal(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 font-bold text-xs text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2.5 rounded-xl bg-[#102A4C] hover:bg-slate-800 text-white font-bold text-xs"
              >
                Save Movement
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 7. Close Shift Modal */}
      {showCloseShiftModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCloseShift}
            className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100"
          >
            <h3 className="text-base font-black text-slate-900 mb-1">Close Till Shift & Z-Report</h3>
            <p className="text-xs text-slate-500 mb-4">
              Enter physical cash count in drawer to calculate variance
            </p>

            {pendingSignOut && (
              <div className="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs font-bold text-amber-800">
                Your sign-out is waiting on this shift. Count the drawer and complete the
                closing to sign out.
              </div>
            )}

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1 text-xs text-slate-600 mb-4">
              <div className="flex justify-between">
                <span>Opening Cash:</span>
                <span className="font-bold">{formatGHS(currentShift?.opening_cash ?? 0)}</span>
              </div>
              <div className="flex justify-between">
                <span>Cash Sales Recorded:</span>
                <span className="font-bold">{formatGHS(currentShift?.cash_sales ?? 0)}</span>
              </div>
              <div className="flex justify-between text-slate-900 font-black pt-1 border-t border-slate-200">
                <span>Expected Total:</span>
                <span className="text-[#F28C28]">
                  {formatGHS(currentShift?.expected_cash ?? 0)}
                </span>
              </div>
            </div>

            <div className="space-y-3 text-xs font-semibold text-slate-700 mb-5">
              <div>
                <label className="block mb-1">Physical Cash Count (GH₵):</label>
                <input
                  type="number"
                  step="0.5"
                  required
                  value={countedCash}
                  onChange={(e) => setCountedCash(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-black text-lg text-slate-900"
                  placeholder={String(currentShift?.expected_cash ?? 0)}
                />
              </div>

              <div>
                <label className="block mb-1">Closing Notes / Discrepancy explanation:</label>
                <input
                  type="text"
                  value={shiftCloseNotes}
                  onChange={(e) => setShiftCloseNotes(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-medium"
                  placeholder="e.g. End of morning shift balanced"
                />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowCloseShiftModal(false);
                  // Dismissing the prompt means "stay signed in" — drop the
                  // held request so App does not sign them out later.
                  if (pendingSignOut) onCancelSignOut?.();
                }}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 font-bold text-xs text-slate-600"
              >
                {pendingSignOut ? 'Keep Working' : 'Cancel'}
              </button>
              <button
                type="submit"
                className="flex-1 py-2.5 rounded-xl bg-[#F28C28] hover:bg-orange-600 text-white font-extrabold text-xs shadow-md"
              >
                {pendingSignOut ? 'Close Shift & Sign Out' : 'Complete Shift Closing'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 8. Open Shift Modal */}
      {showOpenShiftModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleOpenShift}
            className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100"
          >
            <h3 className="text-base font-black text-slate-900 mb-1">Open Till Shift</h3>
            <p className="text-xs text-slate-500 mb-4">
              Count the starting float in the drawer. Every cash movement on this till is
              reconciled against it when you close.
            </p>

            <div className="space-y-3 text-xs font-semibold text-slate-700 mb-4">
              <div>
                <label className="block mb-1">Opening Float (GH₵):</label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  required
                  value={openingFloat}
                  onChange={(e) => setOpeningFloat(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-black text-lg text-slate-900"
                  placeholder="0.00"
                  autoFocus
                />
              </div>
            </div>

            <p className="text-[11px] text-slate-400 mb-5">
              Opening for{' '}
              <span className="font-bold text-slate-600">
                {signedInCashier?.full_name || 'Cashier'}
              </span>{' '}
              at {currentTenant.name}
            </p>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowOpenShiftModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-200 font-bold text-xs text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
              >
                Start Shift
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
