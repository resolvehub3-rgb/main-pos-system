import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  ShoppingCart,
  Boxes,
  Package,
  Users,
  UserCheck,
  Receipt,
  BarChart3,
  Settings,
  TrendingUp,
  AlertTriangle,
  Plus,
  FileSpreadsheet,
  ArrowUpRight,
  ShieldAlert,
  Search,
  Phone,
  Mail,
  DollarSign,
  RotateCcw,
  Trash2,
  Edit2,
  CheckCircle2,
  Eye,
  EyeOff,
  SlidersHorizontal,
  Printer,
  Volume2,
  Calendar,
  Usb,
  RefreshCw,
  BookOpen,
  Tags,
  Upload,
  Store,
  KeyRound,
  Copy,
  Check,
  Lock,
  Camera,
  X,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { formatGHS } from '../lib/money';
import {
  loadSalesViewFilters,
  saveSalesViewFilters,
  type SalesViewFilters,
} from '../lib/salesViewFilters';
import { db } from '../lib/supabaseClient';
import { sectionForShopOwnerPath, shopOwnerPathForSection } from '../lib/roleRoute';
import { playScannerBeep } from '../lib/sound';
import { useTerminalSettings, updateTerminalSettings } from '../lib/terminalSettings';
import { DEFAULT_RECEIPT_FOOTER, receiptFooterText } from '../lib/receiptFooter';
import { DualScreenSetup } from './DualScreenSetup';
import { SmsReportingSettings } from './SmsReportingSettings';
import { PosMomoSettings } from './PosMomoSettings';
import { assertImageFile, compressImage, readFileAsDataUrl } from '../lib/image';
import {
  bridgeUrl,
  checkBridge,
  isDesktopApp,
  listBridgePrinters,
  openCashDrawer,
  sendTestPage,
  useBridgeStatus,
} from '../lib/printBridge';
import { Product, Sale, Tenant, Customer, Expense, UserAccount, InventoryMovementType } from '../types';
import { CategoryManager } from './CategoryManager';
import { StockBookView } from './StockBookView';
import { EditProductModal } from './EditProductModal';
import { estimateStockDays, effectiveUnitCost, MOVEMENT_TYPE_LABELS, movementDelta } from '../lib/stockBook';
import { canAdjustStock } from '../lib/permissions';
import {
  generateCashierPin,
  generateInternalStaffPassword,
  isValidCashierPin,
} from '../lib/pinAuth';
import { AUTO_LOCK_PRESETS, normalizeAutoLockMinutes } from '../lib/autoLock';

interface ShopOwnerDashboardProps {
  currentTenant: Tenant;
  /**
   * The signed-in owner from App state. Passed down so the product editor's
   * permission check reads the same session the screen was gated on — the db
   * copy can be cleared independently by a refused session restore.
   */
  currentUser: UserAccount;
  sales: Sale[];
  products: Product[];
  onOpenAddProduct: () => void;
  onOpenPOS: () => void;
  /** Open / reopen the customer display window from Dual-Screen Setup. */
  onOpenCustomerDisplay: () => void;
}

/** Draft of the **Supermarket Store Settings** form, seeded from the tenant. */
const storeProfileFrom = (tenant: Tenant) => ({
  name: tenant.name,
  address: tenant.address,
  phone: tenant.phone,
  receipt_footer: receiptFooterText(tenant),
  /** Compressed data-URL; `''` = no photo (the screen shows its placeholder). */
  logo_url: tenant.logo_url ?? '',
});

type StoreProfileDraft = ReturnType<typeof storeProfileFrom>;

export const ShopOwnerDashboard: React.FC<ShopOwnerDashboardProps> = ({
  currentTenant,
  currentUser,
  sales,
  products,
  onOpenAddProduct,
  onOpenPOS,
  onOpenCustomerDisplay,
}) => {
  const [activeMenu, setActiveMenuState] = useState<
    | 'overview'
    | 'sales'
    | 'inventory'
    | 'products'
    | 'stockbook'
    | 'categories'
    | 'customers'
    | 'staff'
    | 'expenses'
    | 'reports'
    | 'settings'
  >(() =>
    typeof window !== 'undefined'
      ? sectionForShopOwnerPath(window.location.pathname).section
      : 'overview',
  );

  const setActiveMenu = (
    section:
      | 'overview'
      | 'sales'
      | 'inventory'
      | 'products'
      | 'stockbook'
      | 'categories'
      | 'customers'
      | 'staff'
      | 'expenses'
      | 'reports'
      | 'settings',
  ) => {
    setActiveMenuState(section);
    if (typeof window !== 'undefined' && window.history?.replaceState) {
      window.history.replaceState({}, '', shopOwnerPathForSection(section, false));
    }
  };

  const [searchQuery, setSearchQuery] = useState('');

  // Modals for Shop Owner
  const [selectedSaleDetail, setSelectedSaleDetail] = useState<Sale | null>(null);
  const [showStockAdjustModal, setShowStockAdjustModal] = useState<Product | null>(null);
  // Product being edited (prices, category, unit AND its real barcode — the
  // owner can re-scan a manufacturer barcode or fix a mistyped one here).
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [stockAdjustQty, setStockAdjustQty] = useState('');
  const [stockAdjustQtyTouched, setStockAdjustQtyTouched] = useState(false);
  const [stockAdjustReason, setStockAdjustReason] = useState('Restock shipment from supplier');
  const [stockAdjustType, setStockAdjustType] = useState<InventoryMovementType>('restock');
  const [stockAdjustUnitCost, setStockAdjustUnitCost] = useState('');
  const [stockAdjustError, setStockAdjustError] = useState('');

  // Terminal hardware settings (printer & audio) — owned here, applied live on cashier tills
  const terminalSettings = useTerminalSettings();

  // Store profile (Supermarket Store Settings) — a draft of the four fields
  // that get printed on every receipt. It re-seeds from `currentTenant`
  // whenever that tenant's profile changes, so a save made on another device
  // lands in this form live instead of being overwritten by the next keystroke
  // here; while the owner is typing nothing changes remotely, so the draft is
  // not disturbed.
  const [storeProfile, setStoreProfile] = useState<StoreProfileDraft>(() =>
    storeProfileFrom(currentTenant)
  );
  const [storeProfileMsg, setStoreProfileMsg] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  // Photo picking has its own transient state: the file is validated and
  // compressed the moment it is chosen, but only written to the tenant when
  // Save Store Profile is pressed — same as every other field in this form.
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoError, setLogoError] = useState('');

  useEffect(() => {
    setStoreProfile(storeProfileFrom(currentTenant));
  }, [
    currentTenant.id,
    currentTenant.name,
    currentTenant.address,
    currentTenant.phone,
    currentTenant.receipt_footer,
    currentTenant.logo_url,
  ]);

  const setStoreField = (field: keyof StoreProfileDraft, value: string) => {
    setStoreProfile((prev) => ({ ...prev, [field]: value }));
    setStoreProfileMsg(null);
  };

  const handleSaveStoreProfile = () => {
    const result = db.updateStoreProfile(currentTenant.id, storeProfile);
    setStoreProfileMsg({ ok: result.ok, text: result.message });
  };

  /**
   * Validate, read and downscale a picked photo into the draft.
   *
   * The compressed JPEG is what gets saved, so the value mirrored to `tenants`
   * — and therefore broadcast to every till and to the customer display — stays
   * a few tens of kilobytes instead of a multi-megabyte camera file.
   */
  const handleLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset so re-selecting the same file fires this handler again.
    e.target.value = '';
    if (!file) return;

    setLogoError('');
    const problem = assertImageFile(file);
    if (problem) {
      setLogoError(problem);
      return;
    }

    setLogoBusy(true);
    try {
      const raw = await readFileAsDataUrl(file);
      const compressed = await compressImage(raw, { maxDimension: 512, quality: 0.8 }).catch(
        () => raw
      );
      setStoreField('logo_url', compressed);
    } catch (err) {
      setLogoError(
        err instanceof Error ? err.message : 'Photo upload failed. Please try another file.'
      );
    } finally {
      setLogoBusy(false);
    }
  };

  // Local print bridge (direct USB/thermal output & cash drawer). Owner-only —
  // cashiers never see this panel, and settings apply live to every open till.
  const bridgeStatus = useBridgeStatus();
  const [bridgePrinters, setBridgePrinters] = useState<
    Array<{ name: string; port: string; isDefault: boolean; isUsb: boolean }>
  >([]);
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [testPrintMsg, setTestPrintMsg] = useState<string | null>(null);

  const refreshBridge = React.useCallback(async () => {
    const status = await checkBridge();
    if (status.state === 'online') {
      try {
        setBridgePrinters(await listBridgePrinters());
      } catch {
        setBridgePrinters([]);
      }
    } else {
      setBridgePrinters([]);
    }
  }, []);

  // Automatically load printer list whenever the SSE bridge connection comes online.
  useEffect(() => {
    if (bridgeStatus.state === 'online') {
      void listBridgePrinters()
        .then(setBridgePrinters)
        .catch(() => setBridgePrinters([]));
    } else if (bridgeStatus.state === 'offline') {
      setBridgePrinters([]);
    }
  }, [bridgeStatus.state]);

  const handleTestPrint = async () => {
    setBridgeBusy(true);
    setTestPrintMsg(null);
    try {
      const result = await sendTestPage();
      if (result.ok) {
        setTestPrintMsg(`Test page sent via ${result.transport} → ${result.target ?? 'printer'}`);
      } else {
        setTestPrintMsg(result.error ?? 'Test print failed');
      }
    } finally {
      setBridgeBusy(false);
    }
  };

  const handleTestDrawer = async () => {
    setBridgeBusy(true);
    setTestPrintMsg(null);
    try {
      const result = await openCashDrawer();
      if (result.ok) {
        setTestPrintMsg(`Cash drawer kick sent via ${result.transport} → ${result.target ?? 'printer'}`);
      } else {
        setTestPrintMsg(result.error ?? 'Cash drawer kick failed');
      }
    } finally {
      setBridgeBusy(false);
    }
  };

  // Customer modal
  const [showAddCustomerModal, setShowAddCustomerModal] = useState(false);
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('024 ');
  const [custEmail, setCustEmail] = useState('');

  // Expense modal & receipt preview lightbox
  const [showAddExpenseModal, setShowAddExpenseModal] = useState(false);
  const [selectedExpenseReceipt, setSelectedExpenseReceipt] = useState<Expense | null>(null);
  const [expCategory, setExpCategory] = useState('Utilities');
  const [expPaymentMethod, setExpPaymentMethod] = useState<'cash' | 'mobile_money' | 'bank_transfer'>('cash');
  const [expAmount, setExpAmount] = useState('150.00');
  const [expDesc, setExpDesc] = useState('');

  // Staff modal
  const [showAddStaffModal, setShowAddStaffModal] = useState(false);
  const [staffName, setStaffName] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffPhone, setStaffPhone] = useState('+233 ');
  const [staffRole, setStaffRole] = useState<'shop_owner' | 'cashier'>('cashier');
  const [staffPassword, setStaffPassword] = useState('');
  const [showStaffPassword, setShowStaffPassword] = useState(false);
  const [staffPin, setStaffPin] = useState<string>(() => generateCashierPin());
  const [pinCopied, setPinCopied] = useState(false);
  const [staffError, setStaffError] = useState('');
  const [staffSaving, setStaffSaving] = useState(false);
  const [staffCreatedMsg, setStaffCreatedMsg] = useState('');
  const [issuedCashierCreds, setIssuedCashierCreds] = useState<{
    name: string;
    pin: string;
    note?: string;
  } | null>(null);
  const [copiedBannerPin, setCopiedBannerPin] = useState(false);
  const [resettingPinId, setResettingPinId] = useState<string | null>(null);
  const [staffRemovedMsg, setStaffRemovedMsg] = useState('');

  // Sales page filters — re-derived live as sales land.
  // Remembered per shop so a round-trip to the till doesn't lose them; see
  // salesViewFilters for why they are stored rather than held in component state.
  const [salesView, setSalesView] = useState<SalesViewFilters>(() =>
    loadSalesViewFilters(currentTenant.id)
  );

  // Re-read when the shop changes. Returning the previous object when nothing
  // differs lets React bail out instead of re-rendering on every mount.
  useEffect(() => {
    setSalesView((prev) => {
      const next = loadSalesViewFilters(currentTenant.id);
      return prev.month === next.month && prev.cashier === next.cashier ? prev : next;
    });
  }, [currentTenant.id]);

  // Keep mobile-submitted cashier expenses & receipt photos in sync alongside
  // Supabase Realtime Broadcast + postgres_changes subscriptions.
  useEffect(() => {
    void db.refreshExpenses(currentTenant.id);
    if (activeMenu !== 'expenses') return;
    const timer = window.setInterval(() => {
      void db.refreshExpenses(currentTenant.id);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [currentTenant.id, activeMenu]);

  const applySalesView = (patch: Partial<SalesViewFilters>) => {
    const next = { ...salesView, ...patch };
    setSalesView(next);
    saveSalesViewFilters(currentTenant.id, next);
  };

  const salesMonth = salesView.month;
  const salesCashier = salesView.cashier;
  const setSalesMonth = (month: string) => applySalesView({ month });
  const setSalesCashier = (cashier: string) => applySalesView({ cashier });

  // 1. Authoritative Dynamic Calculations for this shop
  const tenantSales = sales.filter((s) => s.tenant_id === currentTenant.id);
  const tenantProducts = products.filter((p) => p.tenant_id === currentTenant.id && p.is_active);
  const customers = db.getCustomers(currentTenant.id);
  const expenses = db.getExpenses(currentTenant.id);
  // The shop owner manages their own shop's staff. A super admin is platform
  // infrastructure, not store staff, so it is excluded here — a super-admin
  // row can otherwise surface through the shared local store (this is a
  // local-first app) and would show the platform administrator's name and a
  // Deactivate control to someone with no business seeing either. The service
  // also refuses the toggle/delete, so this is display-only defence in depth.
  const staffMembers = db.getUsers(currentTenant.id).filter((u) => u.role !== 'super_admin');
  const movements = db.getInventoryMovements(currentTenant.id);
  const shopCategories = db.getCategories(currentTenant.id);
  const activeAdjustProduct = showStockAdjustModal
    ? tenantProducts.find((p) => p.id === showStockAdjustModal.id) ?? showStockAdjustModal
    : null;

  useEffect(() => {
    if (!activeAdjustProduct || stockAdjustQtyTouched) return;
    setStockAdjustQty(String(activeAdjustProduct.stock_quantity));
  }, [activeAdjustProduct?.id, activeAdjustProduct?.stock_quantity, stockAdjustQtyTouched]);

  const totalSalesToday = tenantSales.reduce((acc, curr) => acc + curr.total_amount, 0);
  const totalOrdersCount = tenantSales.length;
  const totalCostToday = tenantSales.reduce((acc, curr) => acc + curr.cost_amount, 0);
  const grossProfitToday = Math.max(0, totalSalesToday - totalCostToday);
  const totalProductsInStock = tenantProducts.filter((p) => p.stock_quantity > 0).length;
  const lowStockProducts = tenantProducts.filter(
    (p) => p.stock_quantity <= p.min_stock_threshold
  );
  const totalExpensesAmount = expenses.reduce((acc, curr) => acc + curr.amount, 0);

  // Month filter for the Sales & Invoices page.
  // Offers the last 12 months (so a quiet month can still be inspected and shows an
  // empty state) plus any older month that actually has sales. Always live.
  const monthKeyOf = (sale: Sale) => {
    const d = new Date(sale.created_at);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };

  const availableSalesMonths = (() => {
    const now = new Date();
    const keys = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      keys.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    tenantSales.forEach((s) => keys.add(monthKeyOf(s)));
    return Array.from(keys).sort().reverse();
  })();

  const formatMonthLabel = (key: string) => {
    const [year, month] = key.split('-').map(Number);
    return new Date(year, month - 1, 1).toLocaleDateString('en-GH', {
      month: 'long',
      year: 'numeric',
    });
  };

  // Cashier filter for the Sales & Invoices page.
  // Names come from this shop's own sales, so the list stays in step with who actually
  // works the till. The currently selected cashier is always kept in the list so a
  // filter never silently resets itself.
  const availableSalesCashiers = (() => {
    const names = new Set<string>();
    tenantSales.forEach((s) => {
      if (s.cashier_name) names.add(s.cashier_name);
    });
    if (salesCashier !== 'all') names.add(salesCashier);
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  })();

  // Both filters compose: month first, then cashier.
  const filteredTenantSales = tenantSales.filter(
    (s) =>
      (salesMonth === 'all' || monthKeyOf(s) === salesMonth) &&
      (salesCashier === 'all' || s.cashier_name === salesCashier)
  );
  const filteredSalesTotal = filteredTenantSales.reduce(
    (acc, curr) => acc + curr.total_amount,
    0
  );
  const filteredRefundTotal = filteredTenantSales
    .filter((s) => s.status === 'refunded')
    .reduce((acc, curr) => acc + curr.total_amount, 0);

  // Group real sales dynamically by hour
  const hourlySalesMap: Record<string, number> = {
    '8am': 0,
    '10am': 0,
    '12pm': 0,
    '2pm': 0,
    '4pm': 0,
    '6pm': 0,
    '8pm': 0,
  };

  tenantSales.forEach((s) => {
    const d = new Date(s.created_at);
    const hr = d.getHours();
    if (hr < 9) hourlySalesMap['8am'] += s.total_amount;
    else if (hr < 11) hourlySalesMap['10am'] += s.total_amount;
    else if (hr < 13) hourlySalesMap['12pm'] += s.total_amount;
    else if (hr < 15) hourlySalesMap['2pm'] += s.total_amount;
    else if (hr < 17) hourlySalesMap['4pm'] += s.total_amount;
    else if (hr < 19) hourlySalesMap['6pm'] += s.total_amount;
    else hourlySalesMap['8pm'] += s.total_amount;
  });

  const salesTrendData = Object.entries(hourlySalesMap).map(([hour, sales]) => ({
    hour,
    sales,
  }));

  // Top Selling Products calculated purely from real sales
  const topSellingMap = new Map<string, { product: Product; qtySold: number }>();
  tenantSales.forEach((sale) => {
    sale.items?.forEach((item) => {
      const existing = topSellingMap.get(item.product_name) || {
        product: products.find((p) => p.id === item.product_id) || {
          id: item.product_id,
          name: item.product_name,
          image_url: '',
        } as Product,
        qtySold: 0,
      };
      existing.qtySold += item.quantity;
      topSellingMap.set(item.product_name, existing);
    });
  });

  const topSellingList = Array.from(topSellingMap.values())
    .sort((a, b) => b.qtySold - a.qtySold)
    .slice(0, 5);

  // CSV Export for Shop Owner
  const exportSalesCSV = () => {
    const headers = ['Invoice Number', 'Time', 'Customer', 'Payment Method', 'Amount GHS'];
    const rows = tenantSales.map((s) => [
      s.invoice_number,
      new Date(s.created_at).toLocaleString(),
      s.customer_name || 'Walk-in',
      s.payment_method,
      s.total_amount.toFixed(2),
    ]);
    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${currentTenant.slug}-sales-${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Stock adjustment handler — records a typed, audited movement in the ledger
  const handleConfirmStockAdjust = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAdjustProduct) return;
    setStockAdjustError('');

    if (!canAdjustStock(db.getCurrentUser(), currentTenant.id)) {
      setStockAdjustError('Only the shop owner or authorized stock manager can adjust stock.');
      return;
    }

    const rawQty = parseInt(stockAdjustQty, 10);
    if (!Number.isFinite(rawQty) || rawQty === 0) {
      setStockAdjustError('Enter a non-zero quantity.');
      return;
    }

    const signedTypes: InventoryMovementType[] = ['adjustment'];
    const quantity = signedTypes.includes(stockAdjustType) ? rawQty : Math.abs(rawQty);

    const result = db.recordStockMovement({
      tenant_id: currentTenant.id,
      product_id: activeAdjustProduct.id,
      type: stockAdjustType,
      quantity,
      unit_cost:
        stockAdjustType === 'restock' && stockAdjustUnitCost.trim() !== ''
          ? parseFloat(stockAdjustUnitCost)
          : undefined,
      reason: stockAdjustReason,
      reference_type: stockAdjustType === 'restock' ? 'receipt' : 'adjustment',
    });

    if (!result.success) {
      setStockAdjustError(result.message || 'Could not record the movement.');
      return;
    }
    setShowStockAdjustModal(null);
  };

  // Save product edits (name, prices, unit, category AND barcode). The Edit
  // modal validates the barcode (format + duplicate) before this runs; the
  // service refuses a duplicate as a last line of defence, so its message is
  // surfaced rather than swallowed.
  const handleSaveProductEdit = (productId: string, updates: Partial<Product>) => {
    let ok = false;
    let failure = '';
    try {
      ok = db.updateProduct(productId, updates);
      if (!ok) failure = 'Could not save — the product no longer exists.';
    } catch (err) {
      failure = err instanceof Error ? err.message : 'Could not save the product.';
    }
    if (!ok) {
      alert(failure);
      return;
    }
    setEditingProduct(null);
  };

  // Create customer
  const handleCreateCustomer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!custName.trim()) return;
    db.addCustomer({
      tenant_id: currentTenant.id,
      name: custName.trim(),
      phone: custPhone.trim(),
      email: custEmail.trim() || undefined,
    });
    setCustName('');
    setShowAddCustomerModal(false);
  };

  // Create expense
  const handleCreateExpense = (e: React.FormEvent) => {
    e.preventDefault();
    if (!expAmount) return;
    db.addExpense({
      tenant_id: currentTenant.id,
      branch_id: 'branch-accra-main',
      payment_method: expPaymentMethod,
      category: expCategory,
      amount: parseFloat(expAmount) || 0,
      description: expDesc || 'Operational store expense',
      expense_date: new Date().toISOString().slice(0, 10),
    });
    setExpAmount('');
    setExpDesc('');
    setExpPaymentMethod('cash');
    setShowAddExpenseModal(false);
  };

  const openAddStaffModal = () => {
    setStaffError('');
    setStaffName('');
    setStaffEmail('');
    setStaffPhone('+233 ');
    setStaffRole('cashier');
    setStaffPassword('');
    setShowStaffPassword(false);
    setStaffPin(generateCashierPin());
    setPinCopied(false);
    setShowAddStaffModal(true);
    void db.generateUniqueCashierPin(currentTenant.id).then((uniquePin) => {
      setStaffPin(uniquePin);
    });
  };

  const handleCopyPin = async (pin: string, target: 'modal' | 'banner') => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(pin);
      if (target === 'modal') {
        setPinCopied(true);
        window.setTimeout(() => setPinCopied(false), 2000);
      } else {
        setCopiedBannerPin(true);
        window.setTimeout(() => setCopiedBannerPin(false), 2000);
      }
    } catch {
      // Clipboard blocked — owner can still read the visible 5-digit PIN.
    }
  };

  // Provision the online Auth identity before showing a successful local save.
  // Cashiers authenticate exclusively with an owner-generated 5-digit PIN;
  // store managers / owners keep email + password login.
  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setStaffError('');

    const name = staffName.trim();
    if (!name) {
      setStaffError('Enter the staff member’s full name.');
      return;
    }

    const isCashier = staffRole === 'cashier';
    const cleanPin = staffPin.trim();
    if (isCashier) {
      if (!isValidCashierPin(cleanPin)) {
        setStaffError('Cashier PIN must be exactly 5 digits (0–9).');
        return;
      }
    } else if (staffPassword.length < 6) {
      setStaffError('Create a password with at least 6 characters.');
      return;
    }

    const existingUsers = db.getUsers();
    const safeTenantSlug =
      currentTenant.slug.toLowerCase().replace(/[^a-z0-9-]+/g, '').replace(/^-|-$/g, '') ||
      'samtill-shop';
    const baseLocal = name.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'cashier';

    let email = staffEmail.trim().toLowerCase();
    if (!email) {
      email = `${baseLocal}@${safeTenantSlug}.com`;
      if (existingUsers.some((u) => u.email.toLowerCase() === email)) {
        email = `${baseLocal}.${Date.now().toString(36).slice(-4)}@${safeTenantSlug}.com`;
      }
    } else if (existingUsers.some((u) => u.email.toLowerCase() === email)) {
      setStaffError('That login email is already in use. Please use a different one.');
      return;
    }

    const internalPassword = isCashier ? generateInternalStaffPassword() : staffPassword;

    setStaffSaving(true);
    try {
      const provisioned = await db.provisionStaffLogin({
        tenantId: currentTenant.id,
        fullName: name,
        email,
        phone: staffPhone.trim(),
        password: internalPassword,
        role: staffRole,
      });
      if (!provisioned.ok) {
        setStaffError(provisioned.message);
        return;
      }

      const created = db.addUser({
        ...(provisioned.userId
          ? { id: provisioned.userId }
          : isCashier
            ? {}
            : { password: staffPassword }),
        tenant_id: currentTenant.id,
        shop_name: currentTenant.name,
        full_name: name,
        email,
        phone: staffPhone.trim(),
        role: staffRole,
        is_active: true,
      });

      if (isCashier) {
        const pinResult = await db.setCashierPin(created.id, cleanPin);
        if (!pinResult.ok) {
          setStaffError(pinResult.message || 'Could not assign the 5-digit cashier PIN.');
          return;
        }
        setStaffCreatedMsg('');
        setIssuedCashierCreds({
          name: created.full_name,
          pin: cleanPin,
          note:
            pinResult.syncedRemote === false && db.getConfig().url
              ? 'Saved on this till (will verify locally while offline).'
              : undefined,
        });
      } else {
        setIssuedCashierCreds(null);
        setStaffCreatedMsg(`${created.full_name} can now sign in with ${created.email}`);
      }

      setStaffName('');
      setStaffEmail('');
      setStaffPhone('+233 ');
      setStaffRole('cashier');
      setStaffPassword('');
      setShowStaffPassword(false);
      setStaffPin(generateCashierPin());
      setShowAddStaffModal(false);
    } finally {
      setStaffSaving(false);
    }
  };

  const handleResetCashierPin = async (staff: UserAccount) => {
    if (staff.role !== 'cashier' || resettingPinId) return;
    setResettingPinId(staff.id);
    try {
      const nextPin = await db.generateUniqueCashierPin(currentTenant.id, staff.id);
      const res = await db.setCashierPin(staff.id, nextPin);
      if (res.ok) {
        setStaffCreatedMsg('');
        setIssuedCashierCreds({
          name: staff.full_name,
          pin: nextPin,
          note: 'Previous PIN replaced immediately.',
        });
      }
    } finally {
      setResettingPinId(null);
    }
  };

  /**
   * Remove a staff member outright.
   *
   * The confirm dialog names the person because the row vanishes from the
   * table the instant the call returns — there is no undo. The service refuses
   * the two accounts that would strand the shop (you, and a super admin), so a
   * denied delete simply shows nothing rather than a false confirmation.
   */
  const handleDeleteStaff = (staffId: string, name: string) => {
    const question = `Delete ${name}? Their login stops working straight away and this cannot be undone.`;
    if (!confirm(question)) return;
    if (db.deleteUser(staffId)) {
      setStaffRemovedMsg(`${name} has been removed from this shop`);
    }
  };

  // Handle refund
  const handleRefund = (saleId: string) => {
    if (confirm('Are you sure you want to issue a full refund and restock items?')) {
      db.refundSale(saleId, 'Customer return requested at till');
      alert('Sale refunded and inventory items restocked to ledger.');
    }
  };

  return (
    <div className="flex flex-col md:flex-row min-h-[calc(100vh-4rem)] bg-[#F5F7FA]">
      {/* Mobile Horizontal Navigation Header */}
      <div className="md:hidden sticky top-16 z-20 bg-[#102A4C] text-white p-2 flex items-center overflow-x-auto gap-1.5 border-b border-slate-700 w-full flex-shrink-0">
        {[
          { id: 'overview', label: 'Dashboard', icon: LayoutDashboard },
          { id: 'sales', label: 'Sales', icon: ShoppingCart, count: tenantSales.length },
          { id: 'inventory', label: 'Inventory', icon: Boxes, badge: lowStockProducts.length > 0 ? `${lowStockProducts.length} low` : undefined },
          { id: 'products', label: 'Products', icon: Package, count: tenantProducts.length },
          { id: 'stockbook', label: 'Stock Book', icon: BookOpen },
          { id: 'categories', label: 'Categories', icon: Tags, count: db.getCategories(currentTenant.id).length },
          { id: 'customers', label: 'Customers', icon: Users, count: customers.length },
          { id: 'staff', label: 'Staff', icon: UserCheck, count: staffMembers.length },
          { id: 'expenses', label: 'Expenses', icon: Receipt, count: expenses.length },
          { id: 'reports', label: 'Reports', icon: BarChart3 },
          { id: 'settings', label: 'Settings', icon: Settings },
        ].map((item) => {
          const Icon = item.icon;
          const isActive = activeMenu === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setActiveMenu(item.id as typeof activeMenu)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition ${
                isActive ? 'bg-[#F28C28] text-white shadow' : 'text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
              {item.count !== undefined && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-slate-900 text-slate-300">
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Sidebar matching bottom-left screenshot */}
      <aside className="w-60 bg-[#102A4C] text-slate-300 flex-shrink-0 hidden md:flex flex-col border-r border-slate-800 sticky top-16 self-start h-[calc(100vh-4rem)] overflow-y-auto">
        <div className="p-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-orange-500/20 text-[#F28C28] flex items-center justify-center font-bold text-xs uppercase">
              {currentTenant.name.slice(0, 2)}
            </div>
            <div>
              <p className="text-xs font-bold text-white leading-none truncate max-w-[140px]">
                {currentTenant.name}
              </p>
              <p className="text-[10px] text-slate-400 mt-0.5">Shop Owner View</p>
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {[
            { id: 'overview', label: 'Dashboard', icon: LayoutDashboard },
            { id: 'sales', label: 'Sales', icon: ShoppingCart, count: tenantSales.length },
            { id: 'inventory', label: 'Inventory', icon: Boxes, badge: lowStockProducts.length > 0 ? `${lowStockProducts.length} low` : undefined },
            { id: 'products', label: 'Products', icon: Package, count: tenantProducts.length },
            { id: 'stockbook', label: 'Stock Book', icon: BookOpen },
            { id: 'categories', label: 'Categories', icon: Tags, count: db.getCategories(currentTenant.id).length },
            { id: 'customers', label: 'Customers', icon: Users, count: customers.length },
            { id: 'staff', label: 'Staff', icon: UserCheck, count: staffMembers.length },
            { id: 'expenses', label: 'Expenses', icon: Receipt, count: expenses.length },
            { id: 'reports', label: 'Reports', icon: BarChart3 },
            { id: 'settings', label: 'Settings', icon: Settings },
          ].map((item) => {
            const Icon = item.icon;
            const isActive = activeMenu === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveMenu(item.id as typeof activeMenu)}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-sm font-semibold transition ${
                  isActive
                    ? 'bg-[#F28C28] text-white shadow'
                    : 'hover:bg-slate-800 hover:text-white'
                }`}
              >
                <div className="flex items-center gap-3">
                  <Icon className="w-4 h-4" />
                  <span>{item.label}</span>
                </div>
                {item.count !== undefined && (
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                      isActive ? 'bg-white/20 text-white' : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
                {item.badge && (
                  <span className="bg-amber-500/20 text-amber-400 border border-amber-500/30 px-1.5 py-0.5 rounded text-[10px] font-bold">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Launch Cashier POS direct link */}
        <div className="p-3 border-t border-slate-800">
          <button
            onClick={onOpenPOS}
            className="w-full py-2.5 px-3 rounded-xl bg-orange-500/10 hover:bg-orange-500/20 text-[#F28C28] border border-orange-500/30 font-bold text-xs flex items-center justify-center gap-2 transition"
          >
            <ShoppingCart className="w-4 h-4" />
            <span>Launch Cashier Till</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto max-w-[1700px] mx-auto w-full">
        {/* Top Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-black text-slate-900 tracking-tight capitalize">
                {activeMenu === 'overview'
                  ? 'Shop Owner Dashboard'
                  : activeMenu === 'stockbook'
                  ? 'Stock Book'
                  : activeMenu === 'categories'
                  ? 'Product Categories'
                  : activeMenu}
              </h1>
              <span className="text-xs font-bold text-[#F28C28] bg-orange-50 border border-orange-200 px-2.5 py-0.5 rounded-full">
                {currentTenant.name}
              </span>
            </div>
            <p className="text-xs text-slate-500 font-medium mt-0.5">
              Live supermarket operations, inventory ledger, profit calculation, and POS controls
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={exportSalesCSV}
              className="flex items-center gap-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 px-3.5 py-2 rounded-xl text-xs font-bold shadow-sm transition"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              <span>Export CSV</span>
            </button>

            <button
              onClick={onOpenAddProduct}
              className="flex items-center gap-1.5 bg-[#F28C28] hover:bg-orange-600 text-white px-4 py-2 rounded-xl text-xs font-bold shadow-md shadow-orange-500/20 transition"
            >
              <Plus className="w-4 h-4" />
              <span>Add Product</span>
            </button>
          </div>
        </div>

        {/* Subscription expiry notice (shown only when real tenant subscription is expired) */}
        {(currentTenant.subscription_status === 'expired' ||
          (currentTenant.subscription_expires_at &&
            Date.parse(currentTenant.subscription_expires_at) <= Date.now())) && (
          <div className="mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-4 text-sm text-amber-950">
            <div>
              <p className="font-bold">Your 6-Month SamTill POS subscription has expired</p>
              <p className="text-xs text-amber-900 mt-0.5">
                Renew with a single upfront payment of GH₵500.00 to restore full 6-month access.
              </p>
            </div>
            <a
              href="/#/checkout?plan=samtill-6m"
              className="inline-flex items-center justify-center rounded-xl bg-[#F28C28] px-4 py-2 text-xs font-bold text-white hover:bg-orange-600 transition shrink-0"
            >
              Renew Subscription (GH₵500.00) →
            </a>
          </div>
        )}

        {/* 1. OVERVIEW VIEW */}
        {activeMenu === 'overview' && (
          <>
            {/* 4 KPI Cards - Pure Dynamic Calculation from Real Database Records */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-6">
              <div className="bg-gradient-to-br from-[#F28C28] to-orange-600 p-5 rounded-2xl text-white shadow-lg shadow-orange-500/25 flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-orange-100">Total Sales (Today)</p>
                  <h3 className="text-2xl font-black mt-1 tracking-tight">
                    {formatGHS(totalSalesToday)}
                  </h3>
                  <p className="text-[11px] font-semibold text-orange-100 flex items-center gap-1 mt-1">
                    <span>{totalOrdersCount} transaction{totalOrdersCount === 1 ? '' : 's'}</span>
                    <span className="opacity-80">today</span>
                  </p>
                </div>
                <div className="w-12 h-12 rounded-2xl bg-white/20 backdrop-blur-sm flex items-center justify-center">
                  <TrendingUp className="w-6 h-6 stroke-[2.2]" />
                </div>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-slate-500">Total Orders</p>
                  <h3 className="text-2xl font-black text-slate-900 mt-1 tracking-tight">
                    {totalOrdersCount}
                  </h3>
                  <p className="text-[11px] font-semibold text-emerald-600 flex items-center gap-1 mt-1">
                    <span>{totalOrdersCount > 0 ? 'Active transactions' : 'No sales yet'}</span>
                  </p>
                </div>
                <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center">
                  <ShoppingCart className="w-6 h-6 stroke-[2.2]" />
                </div>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-slate-500">Profit (Today)</p>
                  <h3 className="text-2xl font-black text-slate-900 mt-1 tracking-tight">
                    {formatGHS(grossProfitToday)}
                  </h3>
                  <p className="text-[11px] font-semibold text-emerald-600 flex items-center gap-1 mt-1">
                    <span>{totalSalesToday > 0 ? `${Math.round((grossProfitToday / totalSalesToday) * 100)}% margin` : 'Gross margin'}</span>
                  </p>
                </div>
                <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                  <Receipt className="w-6 h-6 stroke-[2.2]" />
                </div>
              </div>

              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-slate-500">Total Products</p>
                  <h3 className="text-2xl font-black text-slate-900 mt-1 tracking-tight">
                    {totalProductsInStock}
                  </h3>
                  <p className="text-[11px] font-semibold text-purple-600 flex items-center gap-1 mt-1">
                    <span>{totalProductsInStock > 0 ? 'In Stock' : 'Catalogue empty'}</span>
                    <span className="text-slate-400 font-normal">{totalProductsInStock > 0 ? 'Ready for sale' : 'Add products to start'}</span>
                  </p>
                </div>
                <div className="w-12 h-12 rounded-2xl bg-purple-50 text-purple-600 flex items-center justify-center">
                  <Boxes className="w-6 h-6 stroke-[2.2]" />
                </div>
              </div>
            </div>

            {/* Charts & Analytics Row */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
              <div className="lg:col-span-2 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-slate-900 text-sm">Sales Trend (Real-time)</h3>
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                      Live
                    </span>
                  </div>
                  <span className="text-xs text-slate-400">8am - 8pm Peak Hours</span>
                </div>

                {tenantSales.length === 0 ? (
                  <div className="h-64 flex flex-col items-center justify-center text-center p-6 border border-dashed border-slate-200 rounded-xl text-slate-400">
                    <BarChart3 className="w-10 h-10 text-slate-300 mb-2 stroke-[1.5]" />
                    <p className="font-bold text-slate-700 text-sm">No sales data recorded yet</p>
                    <p className="text-xs text-slate-400 mt-1 max-w-sm">
                      Completed sales from your POS terminals will generate live hourly sales trend charts.
                    </p>
                  </div>
                ) : (
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={salesTrendData} barSize={22}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F1F5F9" />
                        <XAxis dataKey="hour" stroke="#94A3B8" fontSize={11} tickLine={false} />
                        <YAxis
                          stroke="#94A3B8"
                          fontSize={11}
                          tickLine={false}
                          tickFormatter={(v) => `${v / 1000}k`}
                        />
                        <Tooltip
                          formatter={(val: unknown) => [formatGHS(Number(val) || 0), 'Sales']}
                          contentStyle={{
                            backgroundColor: '#102A4C',
                            color: '#fff',
                            borderRadius: '10px',
                            border: 'none',
                            fontSize: '12px',
                          }}
                        />
                        <Bar dataKey="sales" fill="#F28C28" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              {/* Top Selling Products List */}
              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="font-bold text-slate-900 text-sm">Top Selling Products</h3>
                    <span className="text-[11px] font-bold text-slate-400">Qty Sold</span>
                  </div>

                  {topSellingList.length === 0 ? (
                    <div className="py-8 text-center text-slate-400 border border-dashed border-slate-200 rounded-xl p-4">
                      <Package className="w-8 h-8 mx-auto text-slate-300 mb-2 stroke-[1.5]" />
                      <p className="text-xs font-semibold text-slate-600">No products sold yet</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">Top-ranking items will appear automatically as sales are rung up.</p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {topSellingList.map((item) => (
                        <div key={item.product.id} className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-lg bg-orange-100 text-[#F28C28] flex items-center justify-center font-bold text-xs border border-orange-200">
                              <Package className="w-4 h-4" />
                            </div>
                            <span className="text-xs font-bold text-slate-800 line-clamp-1">{item.product.name}</span>
                          </div>
                          <span className="text-xs font-extrabold text-[#F28C28]">{item.qtySold} sold</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mt-4 pt-4 border-t border-slate-100">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-slate-700">Inventory Alerts</span>
                    <span className="px-2 py-0.5 text-[10px] font-bold rounded-md bg-amber-100 text-amber-700">
                      Low Stock
                    </span>
                  </div>
                  {lowStockProducts.length === 0 ? (
                    <p className="text-xs text-slate-400 py-1">All inventory items sufficiently stocked.</p>
                  ) : (
                    <div className="space-y-1.5 text-xs text-slate-600">
                      {lowStockProducts.slice(0, 3).map((item) => (
                        <div key={item.id} className="flex justify-between items-center">
                          <span className="truncate max-w-[140px]">{item.name}</span>
                          <span className="font-bold text-rose-500">{item.stock_quantity} left</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Recent Sales Table & Quick Actions */}
            <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
              <div className="lg:col-span-3 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-bold text-slate-900 text-sm">Recent Sales</h3>
                  <button
                    onClick={() => setActiveMenu('sales')}
                    className="text-xs font-bold text-[#F28C28] hover:underline"
                  >
                    View All
                  </button>
                </div>

                {tenantSales.length === 0 ? (
                  <div className="py-10 text-center text-slate-400 border border-dashed border-slate-200 rounded-xl">
                    <ShoppingCart className="w-8 h-8 mx-auto text-slate-300 mb-2 stroke-[1.5]" />
                    <p className="text-xs font-semibold text-slate-600">No sales transactions recorded yet</p>
                    <p className="text-[11px] text-slate-400 mt-1">Open your Cashier POS workstation to process your first customer checkout.</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                          <th className="pb-2">Time</th>
                          <th className="pb-2">Invoice No.</th>
                          <th className="pb-2">Product(s)</th>
                          <th className="pb-2">Amount</th>
                          <th className="pb-2 text-right">Payment Method</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {tenantSales.slice(0, 6).map((sale) => (
                          <tr key={sale.id} className="hover:bg-slate-50/60">
                            <td className="py-2.5 text-slate-500 font-medium">
                              {new Date(sale.created_at).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </td>
                            <td className="py-2.5 font-bold text-slate-800">{sale.invoice_number}</td>
                            <td className="py-2.5 text-slate-600">
                              {sale.items && sale.items.length > 0
                                ? sale.items.map((i) => i.product_name).join(', ')
                                : '—'}
                            </td>
                            <td className="py-2.5 font-extrabold text-slate-900">
                              {formatGHS(sale.total_amount)}
                            </td>
                            <td className="py-2.5 text-right">
                              <span
                                className={`inline-block px-2 py-0.5 rounded-md font-bold text-[10px] capitalize ${
                                  sale.payment_method === 'mobile_money'
                                    ? 'bg-amber-100 text-amber-700'
                                    : sale.payment_method === 'card'
                                    ? 'bg-purple-100 text-purple-700'
                                    : 'bg-emerald-100 text-emerald-700'
                                }`}
                              >
                                {sale.payment_method.replace('_', ' ')}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Quick Actions Panel */}
              <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between">
                <div>
                  <h3 className="font-bold text-slate-900 text-sm mb-4">Quick Actions</h3>
                  <div className="space-y-2.5">
                    <button
                      onClick={onOpenAddProduct}
                      className="w-full flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 hover:border-orange-500 hover:bg-orange-50/50 text-xs font-bold text-slate-700 transition"
                    >
                      <Plus className="w-4 h-4 text-[#F28C28]" />
                      <span>Add Product</span>
                    </button>

                    <button
                      onClick={() => setActiveMenu('reports')}
                      className="w-full flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 hover:border-orange-500 hover:bg-orange-50/50 text-xs font-bold text-slate-700 transition"
                    >
                      <BarChart3 className="w-4 h-4 text-blue-600" />
                      <span>View Reports</span>
                    </button>

                    <button
                      onClick={() => setActiveMenu('staff')}
                      className="w-full flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 hover:border-orange-500 hover:bg-orange-50/50 text-xs font-bold text-slate-700 transition"
                    >
                      <UserCheck className="w-4 h-4 text-emerald-600" />
                      <span>Manage Staff</span>
                    </button>

                    <button
                      onClick={() => setActiveMenu('inventory')}
                      className="w-full flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 hover:border-orange-500 hover:bg-orange-50/50 text-xs font-bold text-slate-700 transition"
                    >
                      <Boxes className="w-4 h-4 text-purple-600" />
                      <span>Check Inventory</span>
                    </button>
                  </div>
                </div>

                <div className="mt-4 p-4 rounded-xl bg-orange-50/60 border border-orange-200 text-center">
                  <h4 className="font-extrabold text-xs text-slate-900">{currentTenant.name}</h4>
                  <p className="text-[11px] text-[#F28C28] font-bold mt-1">Keep up the great work!</p>
                  <p className="text-[10px] text-slate-500 mt-0.5">Your sales are growing!</p>
                </div>
              </div>
            </div>
          </>
        )}

        {/* 2. SALES PAGE */}
        {activeMenu === 'sales' && (
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="text-lg font-black text-slate-900">Store Sales & Invoices</h3>
                <p className="text-xs text-slate-500">
                  Detailed register transactions with item breakdowns and refund capability
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                  <Calendar className="w-4 h-4 text-slate-400" />
                  <span className="sr-only">Filter sales by month</span>
                  <select
                    aria-label="Filter sales by month"
                    value={salesMonth}
                    onChange={(e) => setSalesMonth(e.target.value)}
                    className="text-xs font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#F28C28]"
                  >
                    <option value="all">All Months</option>
                    {availableSalesMonths.map((key) => (
                      <option key={key} value={key}>
                        {formatMonthLabel(key)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                  <UserCheck className="w-4 h-4 text-slate-400" />
                  <span className="sr-only">Filter sales by cashier</span>
                  <select
                    aria-label="Filter sales by cashier"
                    value={salesCashier}
                    onChange={(e) => setSalesCashier(e.target.value)}
                    className="text-xs font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#F28C28]"
                  >
                    <option value="all">All Cashiers</option>
                    {availableSalesCashiers.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                {(salesMonth !== 'all' || salesCashier !== 'all') && (
                  <button
                    // One call, not one per filter: each setter closes over the
                    // same salesView, so two synchronous calls would let the
                    // second discard the first.
                    onClick={() => applySalesView({ month: 'all', cashier: 'all' })}
                    className="flex items-center gap-1 text-[11px] font-bold text-[#F28C28] hover:underline"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                )}
                <span className="text-xs font-bold text-slate-500">
                  {filteredTenantSales.length}{' '}
                  {salesMonth === 'all' && salesCashier === 'all'
                    ? 'total orders'
                    : `order${filteredTenantSales.length === 1 ? '' : 's'}`} (
                  {formatGHS(filteredSalesTotal)})
                </span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                    <th className="pb-3">Invoice #</th>
                    <th className="pb-3">Date & Time</th>
                    <th className="pb-3">Cashier</th>
                    <th className="pb-3">Customer</th>
                    <th className="pb-3">Payment</th>
                    <th className="pb-3">Total (GHS)</th>
                    <th className="pb-3">Status</th>
                    <th className="pb-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredTenantSales.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-12 text-center">
                        <Receipt className="w-7 h-7 text-slate-300 mx-auto mb-2" />
                        <p className="text-xs font-bold text-slate-500">
                          No sales recorded for {salesCashier !== 'all' ? salesCashier : 'this shop'}
                          {salesMonth !== 'all' ? ` in ${formatMonthLabel(salesMonth)}` : ''}
                        </p>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          New till sales appear here instantly.
                        </p>
                      </td>
                    </tr>
                  )}
                  {filteredTenantSales.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="py-3 font-bold text-slate-900">{s.invoice_number}</td>
                      <td className="py-3 text-slate-500">{new Date(s.created_at).toLocaleString('en-GH')}</td>
                      <td className="py-3 font-medium text-slate-700">{s.cashier_name}</td>
                      <td className="py-3 text-slate-600">{s.customer_name || 'Walk-in'}</td>
                      <td className="py-3">
                        <span className="px-2 py-0.5 rounded font-bold text-[10px] uppercase bg-slate-100 text-slate-700">
                          {s.payment_method.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3 font-black text-slate-900">{formatGHS(s.total_amount)}</td>
                      <td className="py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold capitalize ${
                            s.status === 'refunded'
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-emerald-100 text-emerald-700'
                          }`}
                        >
                          {s.status}
                        </span>
                      </td>
                      <td className="py-3 text-right space-x-2">
                        {s.status !== 'refunded' && (
                          <button
                            onClick={() => handleRefund(s.id)}
                            className="px-2.5 py-1 rounded bg-rose-50 text-rose-600 hover:bg-rose-100 font-bold text-[10px] transition"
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

            {/* Summary for the selected period (live) */}
            {filteredTenantSales.length > 0 && (
              <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">Orders</p>
                  <p className="text-sm font-black text-slate-900 mt-0.5">{filteredTenantSales.length}</p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wide">Gross Sales</p>
                  <p className="text-sm font-black text-slate-900 mt-0.5">{formatGHS(filteredSalesTotal)}</p>
                </div>
                <div className="p-3 rounded-xl bg-rose-50/60 border border-rose-200">
                  <p className="text-[10px] font-bold text-rose-400 uppercase tracking-wide">Refunds</p>
                  <p className="text-sm font-black text-rose-700 mt-0.5">{formatGHS(filteredRefundTotal)}</p>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50/60 border border-emerald-200">
                  <p className="text-[10px] font-bold text-emerald-500 uppercase tracking-wide">Net Sales</p>
                  <p className="text-sm font-black text-emerald-700 mt-0.5">
                    {formatGHS(Math.max(0, filteredSalesTotal - filteredRefundTotal))}
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 3. INVENTORY PAGE */}
        {activeMenu === 'inventory' && (
          <div className="space-y-6">
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h3 className="text-lg font-black text-slate-900">Stock Balances & Low-Stock Alerts</h3>
                  <p className="text-xs text-slate-500">
                    Live branch stock counts with manual adjustment triggers
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                      <th className="pb-3">Product</th>
                      <th className="pb-3">Barcode</th>
                      <th className="pb-3">Category</th>
                      <th className="pb-3">Available Stock</th>
                      <th className="pb-3">Min Threshold</th>
                      <th className="pb-3">Avg Cost (WAC)</th>
                      <th className="pb-3">Est. Stock Days</th>
                      <th className="pb-3">Stock Valuation (at cost)</th>
                      <th className="pb-3 text-right">Adjustment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {tenantProducts.map((p) => {
                      const isLow = p.stock_quantity <= p.min_stock_threshold;
                      const est = estimateStockDays(
                        p,
                        movements.filter((m) => m.product_id === p.id)
                      );
                      return (
                        <tr key={p.id} className="hover:bg-slate-50/70">
                          <td className="py-3 font-bold text-slate-900 flex items-center gap-2.5">
                            <img
                              src={p.image_url}
                              alt={p.name}
                              className="w-8 h-8 rounded-lg object-cover border border-slate-200"
                            />
                            <span>{p.name}</span>
                          </td>
                          <td className="py-3 font-mono text-slate-600">{p.barcode}</td>
                          <td className="py-3 text-slate-600">
                            {p.category_name || (
                              <span className="text-slate-400">Uncategorised</span>
                            )}
                          </td>
                          <td className="py-3 font-extrabold text-slate-900">
                            <span className={isLow ? 'text-rose-600' : 'text-emerald-700'}>
                              {p.stock_quantity} {p.unit}s
                            </span>
                            {isLow && (
                              <span className="ml-2 px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-bold text-[10px]">
                                Low
                              </span>
                            )}
                          </td>
                          <td className="py-3 text-slate-500">{p.min_stock_threshold} {p.unit}s</td>
                          <td className="py-3 font-semibold text-slate-800">
                            {formatGHS(effectiveUnitCost(p))}
                          </td>
                          <td className="py-3">
                            {est.available ? (
                              <span
                                className={
                                  est.days !== null && est.days < 7
                                    ? 'text-rose-600 font-bold'
                                    : 'text-slate-700 font-semibold'
                                }
                              >
                                {est.days} d
                                {est.preliminary && (
                                  <span className="ml-1 px-1 py-0.5 rounded bg-amber-100 text-amber-700 text-[9px] font-bold">
                                    prelim
                                  </span>
                                )}
                              </span>
                            ) : (
                              <span
                                className="text-slate-400"
                                title={est.message || 'No sales history'}
                              >
                                —
                              </span>
                            )}
                          </td>
                          <td className="py-3 font-semibold text-slate-800">
                            {formatGHS(effectiveUnitCost(p) * p.stock_quantity)}
                          </td>
                          <td className="py-3 text-right">
                            <button
                              onClick={() => {
                                setStockAdjustType('restock');
                                setStockAdjustQty(String(p.stock_quantity));
                                setStockAdjustQtyTouched(false);
                                setStockAdjustReason('Restock shipment from supplier');
                                setStockAdjustUnitCost(
                                  String(effectiveUnitCost(p))
                                );
                                setStockAdjustError('');
                                setShowStockAdjustModal(p);
                              }}
                              className="px-3 py-1 rounded-lg border border-slate-300 text-slate-700 hover:bg-orange-50 hover:border-orange-500 font-bold transition"
                            >
                              Adjust Stock
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Stock Movement Ledger History */}
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold text-slate-900">Audit Stock Movement Ledger</h3>
                <span className="text-[10px] text-slate-400 font-semibold">
                  Append-only history — corrections are recorded as reversals, never overwritten
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                      <th className="pb-2">Time</th>
                      <th className="pb-2">Product</th>
                      <th className="pb-2">Type</th>
                      <th className="pb-2 text-right">Qty Δ</th>
                      <th className="pb-2 text-right">Balance After</th>
                      <th className="pb-2 text-right">Unit Cost</th>
                      <th className="pb-2">Reason</th>
                      <th className="pb-2">By</th>
                      <th className="pb-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {movements.slice(0, 20).map((m) => {
                      const delta = movementDelta(m);
                      return (
                        <tr key={m.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 text-slate-500">{new Date(m.created_at).toLocaleString()}</td>
                          <td className="py-2.5 font-bold text-slate-800">{m.product_name}</td>
                          <td className="py-2.5 uppercase font-bold text-[10px]">
                            <span
                              className={`px-2 py-0.5 rounded ${
                                m.type === 'sale'
                                  ? 'bg-blue-100 text-blue-700'
                                  : m.type === 'refund' || m.type === 'customer_return'
                                  ? 'bg-amber-100 text-amber-700'
                                  : m.type === 'damage' || m.type === 'expired' || m.type === 'supplier_return'
                                  ? 'bg-rose-100 text-rose-700'
                                  : m.type === 'adjustment' || m.type === 'reversal'
                                  ? 'bg-slate-200 text-slate-700'
                                  : 'bg-emerald-100 text-emerald-700'
                              }`}
                            >
                              {MOVEMENT_TYPE_LABELS[m.type] || m.type}
                            </span>
                          </td>
                          <td
                            className={`py-2.5 text-right font-extrabold ${
                              delta >= 0 ? 'text-emerald-700' : 'text-rose-600'
                            }`}
                          >
                            {delta >= 0 ? `+${delta}` : delta}
                          </td>
                          <td className="py-2.5 text-right font-bold text-slate-900">
                            {m.balance_after ?? '—'}
                          </td>
                          <td className="py-2.5 text-right text-slate-600">
                            {m.unit_cost !== undefined ? formatGHS(m.unit_cost) : '—'}
                          </td>
                          <td className="py-2.5 text-slate-500">{m.reason || 'Inventory action'}</td>
                          <td className="py-2.5 text-slate-500">{m.created_by_name || '—'}</td>
                          <td className="py-2.5 text-right">
                            {m.type !== 'reversal' && !movements.some((r) => r.reversal_of === m.id) && (
                              <button
                                onClick={() => {
                                  if (
                                    confirm(
                                      `Reverse this ${MOVEMENT_TYPE_LABELS[m.type] || m.type} movement of ${m.quantity} for ${m.product_name}? A signed reversal entry will be appended — history is preserved.`
                                    )
                                  ) {
                                    const res = db.reverseStockMovement(m.id, 'Authorized correction via stock book');
                                    if (!res.success) alert(res.message || 'Could not reverse movement.');
                                  }
                                }}
                                className="px-2 py-0.5 rounded bg-slate-100 hover:bg-amber-100 text-amber-700 font-bold text-[10px] transition"
                              >
                                Reverse
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {movements.length === 0 && (
                      <tr>
                        <td colSpan={9} className="py-6 text-center text-slate-400">
                          No stock movements recorded yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* 4. PRODUCTS MANAGEMENT PAGE */}
        {activeMenu === 'products' && (
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-lg font-black text-slate-900">Products Catalog Management</h3>
                <p className="text-xs text-slate-500">Edit retail prices, cost of goods, and inventory records</p>
              </div>
              <button
                onClick={onOpenAddProduct}
                className="flex items-center gap-1.5 bg-[#F28C28] hover:bg-orange-600 text-white px-4 py-2 rounded-xl text-xs font-bold transition shadow-md shadow-orange-500/20"
              >
                <Plus className="w-4 h-4" />
                <span>Add Product</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                    <th className="pb-3">Product Name</th>
                    <th className="pb-3">Barcode</th>
                    <th className="pb-3">Category</th>
                    <th className="pb-3">Cost Price</th>
                    <th className="pb-3">Selling Price</th>
                    <th className="pb-3">In Stock</th>
                    <th className="pb-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tenantProducts.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3 font-bold text-slate-900 flex items-center gap-2.5">
                        <img
                          src={p.image_url}
                          alt={p.name}
                          className="w-9 h-9 rounded-lg object-cover border border-slate-200"
                        />
                        <div>
                          <p className="font-bold">{p.name}</p>
                          <p className="text-[10px] text-slate-400">{p.unit}</p>
                        </div>
                      </td>
                      <td className="py-3 font-mono text-slate-600">{p.barcode}</td>
                      <td className="py-3">
                        <select
                          value={p.category_id || ''}
                          onChange={(e) => {
                            const catId = e.target.value;
                            const ok = db.updateProduct(
                              p.id,
                              catId
                                ? {
                                    category_id: catId,
                                    category_name: shopCategories.find((c) => c.id === catId)?.name,
                                  }
                                : { category_id: undefined, category_name: undefined }
                            );
                            if (!ok) {
                              alert('Could not reassign — the category is inactive or not in this shop.');
                            }
                          }}
                          className="p-1.5 bg-slate-50 border border-slate-300 rounded-lg text-slate-700 font-medium text-[11px] focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                        >
                          <option value="">Uncategorised</option>
                          {shopCategories
                            .filter((c) => c.is_active)
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.parent_id ? `↳ ${c.name}` : c.name}
                              </option>
                            ))}
                        </select>
                      </td>
                      <td className="py-3 text-slate-500 font-medium">{formatGHS(p.cost_price)}</td>
                      <td className="py-3 font-black text-slate-900">{formatGHS(p.selling_price)}</td>
                      <td className="py-3 font-bold text-slate-800">{p.stock_quantity}</td>
                      <td className="py-3 text-right space-x-2">
                        <button
                          onClick={() => setEditingProduct(p)}
                          title="Edit prices, category and barcode"
                          className="px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-[10px] transition"
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => {
                            if (confirm(`Archive ${p.name}?`)) {
                              db.deleteProduct(p.id);
                            }
                          }}
                          className="px-2.5 py-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-600 font-bold text-[10px] transition"
                        >
                          Archive
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 4b. STOCK BOOK PAGE — daily opening/received/sales/closing from the live ledger */}
        {activeMenu === 'stockbook' && (
          <StockBookView currentTenant={currentTenant} products={tenantProducts} />
        )}

        {/* 4c. CATEGORY MANAGEMENT — shop-admin managed product categories */}
        {activeMenu === 'categories' && (
          <CategoryManager currentTenant={currentTenant} products={tenantProducts} />
        )}

        {/* 5. CUSTOMERS PAGE */}
        {activeMenu === 'customers' && (
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-lg font-black text-slate-900">Customer Directory & Loyalty</h3>
                <p className="text-xs text-slate-500">Track supermarket shoppers, points, and spend</p>
              </div>
              <button
                onClick={() => setShowAddCustomerModal(true)}
                className="flex items-center gap-1.5 bg-[#F28C28] hover:bg-orange-600 text-white px-4 py-2 rounded-xl text-xs font-bold transition shadow-md shadow-orange-500/20"
              >
                <Plus className="w-4 h-4" />
                <span>Add Customer</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                    <th className="pb-3">Customer Name</th>
                    <th className="pb-3">Phone</th>
                    <th className="pb-3">Email</th>
                    <th className="pb-3">Loyalty Points</th>
                    <th className="pb-3 text-right">Lifetime Spent</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {customers.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70">
                      <td className="py-3 font-bold text-slate-900">{c.name}</td>
                      <td className="py-3 text-slate-600">{c.phone}</td>
                      <td className="py-3 text-slate-400">{c.email || '—'}</td>
                      <td className="py-3 font-extrabold text-[#F28C28]">★ {c.loyalty_points} pts</td>
                      <td className="py-3 text-right font-black text-slate-900">
                        {formatGHS(c.total_spent)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 6. STAFF PAGE */}
        {activeMenu === 'staff' && (
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-lg font-black text-slate-900">Store Staff & Cashier Tills</h3>
                <p className="text-xs text-slate-500">Manage cashier credentials and shift permissions</p>
              </div>
              <button
                onClick={openAddStaffModal}
                className="flex items-center gap-1.5 bg-[#F28C28] hover:bg-orange-600 text-white px-4 py-2 rounded-xl text-xs font-bold transition shadow-md shadow-orange-500/20"
              >
                <Plus className="w-4 h-4" />
                <span>Add Cashier</span>
              </button>
            </div>

            {/* Newly generated 5-digit cashier PIN banner */}
            {issuedCashierCreds && (
              <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 text-xs">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <KeyRound className="w-4 h-4 text-emerald-700" />
                    <span className="font-bold">
                      5-Digit Cashier POS PIN for {issuedCashierCreds.name}:
                    </span>
                    <span className="px-3 py-1 bg-white border border-emerald-300 rounded-lg font-mono font-black text-base tracking-[0.3em] text-slate-900 select-all">
                      {issuedCashierCreds.pin}
                    </span>
                  </div>
                  <p className="text-[11px] text-emerald-700 font-medium">
                    Share this 5-digit PIN with {issuedCashierCreds.name}. Cashiers use only this PIN on the login screen to access the Cashier POS till.
                    {issuedCashierCreds.note ? ` ${issuedCashierCreds.note}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopyPin(issuedCashierCreds.pin, 'banner')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-emerald-300 hover:bg-emerald-100 text-emerald-800 rounded-lg font-bold transition"
                  >
                    {copiedBannerPin ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedBannerPin ? 'Copied' : 'Copy PIN'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIssuedCashierCreds(null)}
                    className="px-2.5 py-1.5 text-emerald-700 hover:text-emerald-950 font-bold"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {/* Real-time confirmation after a manager/owner is created */}
            {staffCreatedMsg && (
              <div className="mb-4 flex items-center justify-between gap-3 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-700 text-xs font-semibold">
                <span>{staffCreatedMsg} — password set, ready to sign in.</span>
                <button
                  onClick={() => setStaffCreatedMsg('')}
                  className="text-emerald-600 hover:text-emerald-900 font-bold"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Real-time confirmation after a cashier is deleted */}
            {staffRemovedMsg && (
              <div className="mb-4 flex items-center justify-between gap-3 p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs font-semibold">
                <span>{staffRemovedMsg} — their login no longer works.</span>
                <button
                  onClick={() => setStaffRemovedMsg('')}
                  className="text-rose-600 hover:text-rose-900 font-bold"
                >
                  Dismiss
                </button>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                    <th className="pb-3">Staff Name</th>
                    <th className="pb-3">Role</th>
                    <th className="pb-3">POS Access / Login</th>
                    <th className="pb-3">Phone</th>
                    <th className="pb-3">Status</th>
                    <th className="pb-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {staffMembers.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="py-3 font-bold text-slate-900">{s.full_name}</td>
                      <td className="py-3">
                        <span className="px-2 py-0.5 rounded-full font-bold text-[10px] uppercase bg-blue-50 text-blue-700">
                          {s.role.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="py-3 text-slate-500">
                        {s.role === 'cashier' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 font-bold text-[11px]">
                            <KeyRound className="w-3 h-3" />
                            5-Digit POS PIN Only
                          </span>
                        ) : (
                          s.email
                        )}
                      </td>
                      <td className="py-3 text-slate-500">{s.phone}</td>
                      <td className="py-3">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700">
                          {s.is_active ? 'Active' : 'Suspended'}
                        </span>
                      </td>
                      <td className="py-3 text-right">
                        <div className="flex items-center justify-end gap-3">
                          {s.role === 'cashier' && (
                            <button
                              type="button"
                              disabled={resettingPinId === s.id}
                              onClick={() => void handleResetCashierPin(s)}
                              className="text-[#102A4C] font-bold hover:underline disabled:opacity-50"
                            >
                              {resettingPinId === s.id ? 'Generating…' : 'New 5-Digit PIN'}
                            </button>
                          )}
                          {s.role !== 'shop_owner' &&
                            s.role !== 'super_admin' &&
                            s.id !== db.getCurrentUser()?.id && (
                              <button
                                onClick={() => db.toggleUserStatus(s.id)}
                                className="text-[#F28C28] font-bold hover:underline"
                              >
                                {s.is_active ? 'Disable' : 'Enable'}
                              </button>
                            )}
                          {/*
                            Deletable by anyone but yourself — the service also
                            refuses super admins. Both guards are hidden here so
                            the owner never sees a control that would do nothing.
                          */}
                          {s.id !== db.getCurrentUser()?.id &&
                            s.role !== 'super_admin' && (
                              <button
                                onClick={() => handleDeleteStaff(s.id, s.full_name)}
                                className="text-rose-600 font-bold hover:underline"
                              >
                                Delete
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 7. EXPENSES PAGE */}
        {activeMenu === 'expenses' && (
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="text-lg font-black text-slate-900">Store Operational Expenses</h3>
                <p className="text-xs text-slate-500">
                  Live feed of owner-recorded expenses and cashier mobile QR receipt submissions
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs font-bold text-slate-600">
                  Total Expenses: <strong className="text-rose-600">{formatGHS(totalExpensesAmount)}</strong>
                </span>
                <button
                  onClick={() => setShowAddExpenseModal(true)}
                  className="flex items-center gap-1.5 bg-[#F28C28] hover:bg-orange-600 text-white px-4 py-2 rounded-xl text-xs font-bold transition shadow-md shadow-orange-500/20"
                >
                  <Plus className="w-4 h-4" />
                  <span>Record Expense</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-400 font-semibold">
                    <th className="pb-3 pr-3">Date</th>
                    <th className="pb-3 pr-3">Submitted By</th>
                    <th className="pb-3 pr-3">Category</th>
                    <th className="pb-3 pr-3">Payment</th>
                    <th className="pb-3 pr-3">Description</th>
                    <th className="pb-3 pr-3">Receipt</th>
                    <th className="pb-3 text-right">Amount (GHS)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {expenses.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-400 font-medium">
                        No operational expenses recorded yet.
                      </td>
                    </tr>
                  ) : (
                    expenses.map((e) => {
                      const paymentLabel =
                        e.payment_method === 'mobile_money'
                          ? 'Mobile Money'
                          : e.payment_method === 'bank_transfer'
                            ? 'Bank Transfer'
                            : 'Cash';
                      return (
                        <tr key={e.id} className="hover:bg-slate-50/70">
                          <td className="py-3 pr-3 text-slate-500 whitespace-nowrap">{e.expense_date}</td>
                          <td className="py-3 pr-3 whitespace-nowrap">
                            {e.recorded_by_name ? (
                              <span className="font-semibold text-slate-800">{e.recorded_by_name}</span>
                            ) : (
                              <span className="text-slate-400">Owner</span>
                            )}
                          </td>
                          <td className="py-3 pr-3 font-bold text-slate-800 whitespace-nowrap">
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                              {e.category}
                            </span>
                          </td>
                          <td className="py-3 pr-3 text-slate-600 whitespace-nowrap">
                            <span className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 font-medium">
                              {paymentLabel}
                            </span>
                          </td>
                          <td className="py-3 pr-3 text-slate-700">{e.description}</td>
                          <td className="py-3 pr-3 whitespace-nowrap">
                            {e.receipt_image_url ? (
                              <button
                                type="button"
                                onClick={() => setSelectedExpenseReceipt(e)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold transition"
                              >
                                <Camera className="w-3.5 h-3.5" />
                                <span>View Receipt</span>
                              </button>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-3 text-right font-black text-rose-600 whitespace-nowrap">
                            {formatGHS(e.amount)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 8. REPORTS PAGE */}
        {activeMenu === 'reports' && (
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-black text-slate-900">Profit, Margin & Tax Financial Reports</h3>
                <p className="text-xs text-slate-500">
                  Calculated using authoritative inventory COGS and confirmed checkout sales
                </p>
              </div>
              <button
                onClick={exportSalesCSV}
                className="flex items-center gap-1.5 bg-[#102A4C] hover:bg-slate-800 text-white px-4 py-2 rounded-xl text-xs font-bold transition"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Export Audit CSV</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-xs font-bold text-slate-500">Gross Sales</span>
                <p className="text-2xl font-black text-slate-900 mt-1">{formatGHS(totalSalesToday)}</p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-xs font-bold text-slate-500">Cost of Goods Sold (COGS)</span>
                <p className="text-2xl font-black text-slate-900 mt-1">{formatGHS(totalCostToday)}</p>
              </div>
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200">
                <span className="text-xs font-bold text-emerald-800">Gross Profit</span>
                <p className="text-2xl font-black text-emerald-700 mt-1">{formatGHS(grossProfitToday)}</p>
              </div>
              <div className="p-4 rounded-xl bg-rose-50 border border-rose-200">
                <span className="text-xs font-bold text-rose-800">Total Expenses</span>
                <p className="text-2xl font-black text-rose-600 mt-1">{formatGHS(totalExpensesAmount)}</p>
              </div>
            </div>
          </div>
        )}

        {/* 9. SETTINGS PAGE */}
        {activeMenu === 'settings' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 max-w-5xl">
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
            <h3 className="text-lg font-black text-slate-900 mb-1">Supermarket Store Settings</h3>
            <p className="text-xs text-slate-500 mb-6">Manage branch profile, receipt copy, and terminal printer &amp; audio settings</p>

            <div className="space-y-4 text-xs font-medium text-slate-700">
              <div>
                <label className="block font-bold mb-1">Shop Profile Photo</label>
                <div className="flex items-center gap-3">
                  <div className="w-16 h-16 rounded-2xl bg-slate-100 border border-slate-300 overflow-hidden flex items-center justify-center flex-shrink-0">
                    {storeProfile.logo_url ? (
                      <img
                        src={storeProfile.logo_url}
                        alt="Shop profile"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Store className="w-7 h-7 text-slate-400" />
                    )}
                  </div>
                  <div>
                    <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 cursor-pointer text-[11px] font-bold text-slate-700 transition">
                      <Upload className="w-3.5 h-3.5" />
                      <span>{storeProfile.logo_url ? 'Change photo' : 'Upload photo'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="sr-only"
                        onChange={handleLogoFile}
                      />
                    </label>
                    {storeProfile.logo_url && (
                      <button
                        type="button"
                        onClick={() => setStoreField('logo_url', '')}
                        className="block mt-1.5 text-[11px] font-bold text-rose-600 hover:text-rose-700"
                      >
                        Remove photo
                      </button>
                    )}
                  </div>
                </div>
                {logoBusy && <p className="text-[11px] text-slate-500 mt-1.5">Preparing photo…</p>}
                {logoError && (
                  <p className="text-[11px] font-bold text-rose-600 mt-1.5">{logoError}</p>
                )}
                <p className="text-[11px] text-slate-500 mt-1.5">
                  Shows on the customer display screen. Press <b>Save Store Profile</b> to apply
                  it everywhere.
                </p>
              </div>

              <div>
                <label className="block font-bold mb-1">Store Legal Name</label>
                <input
                  type="text"
                  value={storeProfile.name}
                  onChange={(e) => setStoreField('name', e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-800"
                />
              </div>

              <div>
                <label className="block font-bold mb-1">Physical Address on Receipts</label>
                <input
                  type="text"
                  value={storeProfile.address}
                  onChange={(e) => setStoreField('address', e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-800"
                />
              </div>

              <div>
                <label className="block font-bold mb-1">Store Phone Contact</label>
                <input
                  type="text"
                  value={storeProfile.phone}
                  onChange={(e) => setStoreField('phone', e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-800"
                />
              </div>

              <div>
                <label className="block font-bold mb-1">Receipt Footer Note</label>
                <textarea
                  value={storeProfile.receipt_footer}
                  onChange={(e) => setStoreField('receipt_footer', e.target.value)}
                  placeholder={DEFAULT_RECEIPT_FOOTER}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-slate-800"
                  rows={2}
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Printed at the foot of every receipt. Leave blank for no footer note.
                </p>
              </div>

              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
                {storeProfileMsg && (
                  <span
                    role="status"
                    className={`text-[11px] font-bold ${storeProfileMsg.ok ? 'text-emerald-600' : 'text-rose-600'}`}
                  >
                    {storeProfileMsg.text}
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleSaveStoreProfile}
                  className="px-5 py-2.5 bg-[#F28C28] hover:bg-orange-600 text-white rounded-xl font-extrabold transition"
                >
                  Save Store Profile
                </button>
              </div>
            </div>
          </div>

          {/* Terminal Settings — Printer & Audio (owner-only, live on cashier tills) */}
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex items-center gap-2 mb-1">
              <Printer className="w-5 h-5 text-[#F28C28]" />
              <h3 className="text-lg font-black text-slate-900">Terminal Settings — Printer &amp; Audio</h3>
            </div>
            <p className="text-xs text-slate-500 mb-6">
              Applies to every open cashier till instantly. Cashiers cannot change these settings.
            </p>

            <div className="space-y-5 text-xs font-medium text-slate-700">
              {/* Thermal paper width */}
              <div>
                <label className="block font-bold text-slate-800 mb-1.5">Thermal Receipt Paper Width</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => updateTerminalSettings({ printer_paper_size: '80mm' })}
                    className={`p-3 rounded-xl border text-left transition ${
                      terminalSettings.printer_paper_size === '80mm'
                        ? 'border-orange-500 bg-orange-50/50 text-[#F28C28]'
                        : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <p className="font-extrabold text-sm">80mm Wide (Standard Supermarket)</p>
                    <p className="text-[11px] text-slate-500 mt-0.5">High-speed thermal roll</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => updateTerminalSettings({ printer_paper_size: '58mm' })}
                    className={`p-3 rounded-xl border text-left transition ${
                      terminalSettings.printer_paper_size === '58mm'
                        ? 'border-orange-500 bg-orange-50/50 text-[#F28C28]'
                        : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <p className="font-extrabold text-sm">58mm Compact</p>
                    <p className="text-[11px] text-slate-500 mt-0.5">Portable Bluetooth till</p>
                  </button>
                </div>
              </div>

              {/* Scanner beep */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-4">
                <div className="flex items-start gap-2.5">
                  <Volume2 className="w-4 h-4 mt-0.5 text-[#F28C28] flex-shrink-0" />
                  <div>
                    <h4 className="font-bold text-slate-800">Barcode Scanner Beep</h4>
                    <p className="text-[11px] text-slate-500">
                      Audio chime synthesized on each valid item scan
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => playScannerBeep()}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-[11px] font-bold text-slate-600 hover:bg-slate-50 transition"
                  >
                    Test
                  </button>
                  <input
                    type="checkbox"
                    checked={terminalSettings.beep_enabled}
                    onChange={(e) => updateTerminalSettings({ beep_enabled: e.target.checked })}
                    className="w-5 h-5 accent-[#F28C28] rounded cursor-pointer"
                  />
                </div>
              </div>

              {/* Auto print receipts */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-4">
                <div>
                  <h4 className="font-bold text-slate-800">Auto-Open Receipt on Checkout</h4>
                  <p className="text-[11px] text-slate-500">
                    Instantly launches printable thermal receipt after sale confirmation
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={terminalSettings.auto_print_receipt}
                  onChange={(e) => updateTerminalSettings({ auto_print_receipt: e.target.checked })}
                  className="w-5 h-5 accent-[#F28C28] rounded cursor-pointer flex-shrink-0"
                />
              </div>

              {/* Cashier POS Auto-Lock on inactivity */}
              <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Lock className="w-4 h-4 mt-0.5 text-[#F28C28] flex-shrink-0" />
                  <div>
                    <h4 className="font-bold text-slate-800">Cashier POS Auto-Lock</h4>
                    <p className="text-[11px] text-slate-500">
                      Automatically logs out inactive cashiers on the till and requires their 5-digit PIN to resume.
                    </p>
                  </div>
                </div>
                <select
                  aria-label="Cashier POS Auto-Lock timeout"
                  value={String(normalizeAutoLockMinutes(terminalSettings.auto_lock_minutes))}
                  onChange={(e) =>
                    updateTerminalSettings({
                      auto_lock_minutes: normalizeAutoLockMinutes(Number(e.target.value)),
                    })
                  }
                  className="sm:w-52 p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-800 text-xs flex-shrink-0"
                >
                  {AUTO_LOCK_PRESETS.map((preset) => (
                    <option key={preset.value} value={String(preset.value)}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Receipt output path — browser dialog vs. direct thermal printer */}
              <div className="pt-3 border-t border-slate-100">
                <label className="block font-bold text-slate-800 mb-1.5">Receipt Output</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        value: 'auto' as const,
                        title: 'Automatic',
                        note: 'Thermal printer if the bridge is running, otherwise the print dialog',
                      },
                      {
                        value: 'bridge' as const,
                        title: 'Thermal Printer Only',
                        note: 'Always prints to hardware; never falls back to the browser',
                      },
                      {
                        value: 'browser' as const,
                        title: 'Browser Print Dialog',
                        note: 'Always opens the browser print window',
                      },
                    ]
                  ).map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => updateTerminalSettings({ print_method: option.value })}
                      className={`p-3 rounded-xl border text-left transition ${
                        terminalSettings.print_method === option.value
                          ? 'border-orange-500 bg-orange-50/50 text-[#F28C28]'
                          : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <p className="font-extrabold text-sm">{option.title}</p>
                      <p className="text-[11px] text-slate-500 mt-0.5">{option.note}</p>
                    </button>
                  ))}
                </div>

                {/* Print bridge connection */}
                <div className="mt-4 rounded-xl border border-slate-200 p-3 space-y-3">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-start gap-2.5">
                      <Usb className="w-4 h-4 mt-0.5 text-[#F28C28] flex-shrink-0" />
                      <div>
                        <h4 className="font-bold text-slate-800">
                          {isDesktopApp()
                            ? 'SamTill Desktop Hardware Engine'
                            : 'Thermal Printer & Cash Drawer'}
                        </h4>
                        <p className="text-[11px] text-slate-500">
                          {isDesktopApp()
                            ? 'Built directly into this Windows Desktop app — no external print-bridge setup required.'
                            : (
                              <>
                                Direct hardware printing is built into the{' '}
                                <span className="font-semibold">SamTill POS Windows (.exe)</span>{' '}
                                installer (or local bridge at{' '}
                                <span className="font-mono">{bridgeUrl()}</span>). Owners &amp;
                                admins on mobile PWA manage inventory &amp; live sales normally.
                              </>
                            )}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void refreshBridge()}
                      disabled={bridgeBusy}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-[11px] font-bold text-slate-600 hover:bg-slate-50 transition flex items-center gap-1.5 flex-shrink-0 disabled:opacity-60"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Refresh
                    </button>
                  </div>

                  <div className="flex items-center gap-2 text-[11px] font-bold flex-wrap">
                    {bridgeStatus.state === 'online' ? (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        <span className="text-emerald-700">
                          {isDesktopApp() ? 'Desktop Hardware Active' : 'Connected'}
                        </span>
                        <span className="text-slate-500 font-medium">
                          {bridgeStatus.printer
                            ? `→ ${bridgeStatus.printer}`
                            : '→ printer auto-selected'}
                        </span>
                      </>
                    ) : bridgeStatus.state === 'offline' ? (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                        <span className="text-amber-700">
                          {isDesktopApp() ? 'Hardware unavailable' : 'Browser print mode'}
                        </span>
                        <span className="text-slate-500 font-medium">
                          {isDesktopApp()
                            ? 'Connect your USB/LAN receipt printer in Windows Printers & Scanners.'
                            : 'Use the SamTill Windows (.exe) app on the cashier PC for silent ESC/POS printing & drawer kick.'}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-400 animate-pulse" />
                        <span className="text-slate-500 font-medium">Checking…</span>
                      </>
                    )}
                  </div>

                  {/* Printer picker — only meaningful once the bridge is up */}
                  {bridgePrinters.length > 0 && (
                    <div>
                      <label className="block font-bold text-slate-800 mb-1.5">
                        Thermal Printer
                      </label>
                      <select
                        aria-label="Thermal Printer"
                        value={terminalSettings.bridge_printer}
                        onChange={(e) =>
                          updateTerminalSettings({ bridge_printer: e.target.value })
                        }
                        className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-800 text-xs"
                      >
                        <option value="">Auto-select (USB printer if found, else default)</option>
                        {bridgePrinters.map((printer) => (
                          <option key={printer.name} value={printer.name}>
                            {printer.name}
                            {printer.isUsb ? ' (USB)' : ''}
                            {printer.isDefault ? ' — default' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void handleTestPrint()}
                      disabled={bridgeBusy || bridgeStatus.state !== 'online'}
                      className="px-3 py-1.5 rounded-lg bg-[#F28C28] hover:bg-orange-600 text-white text-[11px] font-black transition disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {bridgeBusy ? 'Sending…' : 'Test Print'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleTestDrawer()}
                      disabled={bridgeBusy || bridgeStatus.state !== 'online' || !terminalSettings.cash_drawer_enabled}
                      className="px-3 py-1.5 rounded-lg bg-[#102A4C] hover:bg-slate-800 text-white text-[11px] font-black transition disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Test Cash Drawer
                    </button>
                    {testPrintMsg && (
                      <span className="text-[11px] text-slate-600 font-medium">{testPrintMsg}</span>
                    )}
                  </div>

                  {/* Cash drawer kick settings (RJ11 via thermal printer DK port) */}
                  <div className="pt-3 border-t border-slate-100 space-y-2.5">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <h4 className="font-bold text-slate-800 text-xs">
                          Cash Drawer Kick (RJ11 via Printer)
                        </h4>
                        <p className="text-[11px] text-slate-500">
                          Sends ESC/POS drawer kick pulse through the printer&apos;s DK port
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        aria-label="Enable cash drawer kick"
                        checked={terminalSettings.cash_drawer_enabled}
                        onChange={(e) =>
                          updateTerminalSettings({ cash_drawer_enabled: e.target.checked })
                        }
                        className="w-5 h-5 accent-[#F28C28] rounded cursor-pointer flex-shrink-0"
                      />
                    </div>

                    {terminalSettings.cash_drawer_enabled && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 cursor-pointer">
                          <span className="text-[11px] font-bold text-slate-700">
                            Auto-open on cash sales
                          </span>
                          <input
                            type="checkbox"
                            checked={terminalSettings.cash_drawer_on_cash_sale}
                            onChange={(e) =>
                              updateTerminalSettings({
                                cash_drawer_on_cash_sale: e.target.checked,
                              })
                            }
                            className="w-4 h-4 accent-[#F28C28] rounded cursor-pointer"
                          />
                        </label>

                        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                          <span className="text-[11px] font-bold text-slate-700">RJ11 Kick Pin</span>
                          <select
                            aria-label="RJ11 Kick Pin"
                            value={String(terminalSettings.cash_drawer_pin)}
                            onChange={(e) =>
                              updateTerminalSettings({
                                cash_drawer_pin: e.target.value === '1' ? 1 : 0,
                              })
                            }
                            className="bg-white border border-slate-300 rounded-md px-2 py-1 text-[11px] font-bold text-slate-800"
                          >
                            <option value="0">Pin 2 (Standard)</option>
                            <option value="1">Pin 5 (Alternate)</option>
                          </select>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Live status + till metadata */}
              <div className="pt-4 border-t border-slate-100 space-y-2 text-slate-600">
                <div className="flex justify-between">
                  <span className="font-semibold">Sync Status:</span>
                  <span className="font-bold text-emerald-600 flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                    Live on all open tills
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="font-semibold">Till Device ID:</span>
                  <span className="font-mono text-slate-800">{terminalSettings.till_id}</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-semibold">Assigned Supermarket:</span>
                  <span className="font-bold text-slate-900">{currentTenant.name}</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-semibold">Local Currency:</span>
                  <span className="font-bold text-slate-900">{currentTenant.currency} (GH₵)</span>
                </div>
              </div>
            </div>
          </div>

          {/* Dual-Screen Setup — customer display on a second monitor */}
          <DualScreenSetup onOpenCustomerDisplay={onOpenCustomerDisplay} />

          {/* Automated SMS Financial Reporting — strictly shop-owner accessible */}
          {currentUser.role === 'shop_owner' && (
            <>
              <PosMomoSettings
                tenantId={currentTenant.id}
                businessName={currentTenant.name}
              />
              <SmsReportingSettings
                tenantId={currentTenant.id}
                businessName={currentTenant.name}
                initialTimezone={currentTenant.timezone}
                ownerPhone={currentUser.phone || currentTenant.phone}
              />
            </>
          )}
          </div>
        )}

        {/* Stock Adjustment Modal */}
        {activeAdjustProduct && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100">
              <h3 className="text-base font-black text-slate-900 mb-1">Adjust Inventory Stock</h3>
              <p className="text-xs text-slate-500 mb-4">
                Updating stock for <strong className="text-slate-900">{activeAdjustProduct.name}</strong>
                {' '}— recorded permanently in the stock movement ledger
              </p>

              <form onSubmit={handleConfirmStockAdjust} className="space-y-3 text-xs font-medium text-slate-700">
                <div>
                  <label className="block font-bold mb-1">Current Stock in Till</label>
                  <input
                    type="text"
                    disabled
                    value={`${activeAdjustProduct.stock_quantity} ${activeAdjustProduct.unit}s (avg cost ${formatGHS(
                      effectiveUnitCost(activeAdjustProduct)
                    )})`}
                    className="w-full p-2.5 bg-slate-100 border border-slate-300 rounded-xl font-bold text-slate-800 tabular-nums"
                  />
                </div>

                <div>
                  <label className="block font-bold mb-1">Movement Type *</label>
                  <select
                    value={stockAdjustType}
                    onChange={(e) => {
                      const t = e.target.value as InventoryMovementType;
                      setStockAdjustType(t);
                      setStockAdjustError('');
                      if (t === 'restock') setStockAdjustReason('Supplier receipt / restock');
                      else if (t === 'customer_return' || t === 'refund') setStockAdjustReason('Customer return to sellable stock');
                      else if (t === 'damage') setStockAdjustReason('Damaged stock write-off');
                      else if (t === 'expired') setStockAdjustReason('Expired stock write-off');
                      else if (t === 'supplier_return') setStockAdjustReason('Returned to supplier');
                      else if (t === 'transfer_in') setStockAdjustReason('Transfer received from another branch');
                      else if (t === 'transfer_out') setStockAdjustReason('Transfer sent to another branch');
                      else setStockAdjustReason('Physical stock count correction');
                    }}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  >
                    <option value="restock">Supplier Receipt (stock in)</option>
                    <option value="customer_return">Customer Return (stock in)</option>
                    <option value="damage">Damaged (stock out)</option>
                    <option value="expired">Expired (stock out)</option>
                    <option value="supplier_return">Supplier Return (stock out)</option>
                    <option value="transfer_in">Transfer In (stock in)</option>
                    <option value="transfer_out">Transfer Out (stock out)</option>
                    <option value="adjustment">Stock-count Adjustment (signed)</option>
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block font-bold">
                      {stockAdjustType === 'adjustment'
                        ? 'Quantity Change (+ add / − remove) *'
                        : 'Quantity *'}
                    </label>
                    {stockAdjustQtyTouched &&
                      stockAdjustQty !== String(activeAdjustProduct.stock_quantity) && (
                        <button
                          type="button"
                          onClick={() => {
                            setStockAdjustQty(String(activeAdjustProduct.stock_quantity));
                            setStockAdjustQtyTouched(false);
                          }}
                          className="text-[11px] font-bold text-[#F28C28] hover:underline tabular-nums cursor-pointer"
                        >
                          Use current ({activeAdjustProduct.stock_quantity})
                        </button>
                      )}
                  </div>
                  <input
                    type="number"
                    required
                    step="1"
                    value={stockAdjustQty}
                    onChange={(e) => {
                      setStockAdjustQtyTouched(true);
                      setStockAdjustQty(e.target.value);
                    }}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-black text-slate-900 tabular-nums focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  />
                  {(() => {
                    const parsed = parseInt(stockAdjustQty, 10);
                    const inTypes: InventoryMovementType[] = [
                      'opening_stock',
                      'restock',
                      'customer_return',
                      'transfer_in',
                      'refund',
                    ];
                    const outTypes: InventoryMovementType[] = [
                      'sale',
                      'supplier_return',
                      'damage',
                      'expired',
                      'transfer_out',
                    ];
                    const delta = !Number.isFinite(parsed)
                      ? null
                      : inTypes.includes(stockAdjustType)
                      ? Math.abs(parsed)
                      : outTypes.includes(stockAdjustType)
                      ? -Math.abs(parsed)
                      : parsed;
                    const resulting =
                      delta !== null ? activeAdjustProduct.stock_quantity + delta : null;
                    return (
                      <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                        Available Stock: <strong className="text-slate-700">{activeAdjustProduct.stock_quantity}</strong>
                        {resulting !== null && (
                          <>
                            {' · '}Resulting Stock:{' '}
                            <strong className={resulting < 0 ? 'text-rose-600' : 'text-slate-800'}>
                              {resulting} {activeAdjustProduct.unit}s
                            </strong>
                          </>
                        )}
                      </p>
                    );
                  })()}
                </div>

                {stockAdjustType === 'restock' && (
                  <div>
                    <label className="block font-bold mb-1">
                      Purchase Unit Cost (GH₵ — updates weighted-average cost)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={stockAdjustUnitCost}
                      onChange={(e) => setStockAdjustUnitCost(e.target.value)}
                      className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                    />
                  </div>
                )}

                <div>
                  <label className="block font-bold mb-1">Reason</label>
                  <input
                    type="text"
                    value={stockAdjustReason}
                    onChange={(e) => setStockAdjustReason(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-semibold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  />
                </div>

                {stockAdjustError && (
                  <p className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-rose-600 text-[11px] font-bold">
                    {stockAdjustError}
                  </p>
                )}

                <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setShowStockAdjustModal(null)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-bold hover:bg-slate-100 rounded-xl transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 bg-[#F28C28] hover:bg-orange-600 text-white font-extrabold rounded-xl shadow-md transition"
                  >
                    Commit Adjustment
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Add Customer Modal */}
        {showAddCustomerModal && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100">
              <h3 className="text-base font-black text-slate-900 mb-1">Register Customer</h3>
              <p className="text-xs text-slate-500 mb-4">Enroll shopper in {currentTenant.name} loyalty program</p>

              <form onSubmit={handleCreateCustomer} className="space-y-3 text-xs font-medium text-slate-700">
                <div>
                  <label className="block font-bold mb-1">Customer Full Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Ama Serwaa"
                    value={custName}
                    onChange={(e) => setCustName(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-semibold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-bold mb-1">Phone Number (Ghana MoMo / SMS) *</label>
                  <input
                    type="text"
                    required
                    value={custPhone}
                    onChange={(e) => setCustPhone(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-medium text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-bold mb-1">Email (Optional)</label>
                  <input
                    type="email"
                    value={custEmail}
                    onChange={(e) => setCustEmail(e.target.value)}
                    placeholder="ama@gmail.com"
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-medium text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setShowAddCustomerModal(false)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-bold hover:bg-slate-100 rounded-xl transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 bg-[#F28C28] hover:bg-orange-600 text-white font-extrabold rounded-xl shadow-md transition"
                  >
                    Save Customer
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Edit Product Modal (prices, category, unit AND real barcode capture) */}
        {editingProduct && (
          <EditProductModal
            tenantId={currentTenant.id}
            currentUser={currentUser}
            product={editingProduct}
            onEditProduct={handleSaveProductEdit}
            onClose={() => setEditingProduct(null)}
          />
        )}

        {/* Add Expense Modal */}
        {showAddExpenseModal && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100">
              <h3 className="text-base font-black text-slate-900 mb-1">Record Store Expense</h3>
              <p className="text-xs text-slate-500 mb-4">Track daily shop operating costs</p>

              <form onSubmit={handleCreateExpense} className="space-y-3 text-xs font-medium text-slate-700">
                <div>
                  <label className="block font-bold mb-1">Category</label>
                  <select
                    value={expCategory}
                    onChange={(e) => setExpCategory(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  >
                    <option value="Utilities">Utilities (ECG / Water)</option>
                    <option value="Packaging">Packaging (Shopping Bags)</option>
                    <option value="Supplies">Supplies (Thermal Paper)</option>
                    <option value="Maintenance">Maintenance & Cleaning</option>
                    <option value="Staff Meals">Staff Meals & Transport</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold mb-1">Amount (GH₵) *</label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-black text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-bold mb-1">Payment Source</label>
                  <select
                    value={expPaymentMethod}
                    onChange={(e) =>
                      setExpPaymentMethod(
                        e.target.value as 'cash' | 'mobile_money' | 'bank_transfer',
                      )
                    }
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  >
                    <option value="cash">Cash Drawer (Deducts from cash reconciliation)</option>
                    <option value="mobile_money">Mobile Money</option>
                    <option value="bank_transfer">Bank Transfer</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold mb-1">Description</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. ECG electricity prepaid commercial token"
                    value={expDesc}
                    onChange={(e) => setExpDesc(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-medium text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setShowAddExpenseModal(false)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-bold hover:bg-slate-100 rounded-xl transition"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 bg-[#F28C28] hover:bg-orange-600 text-white font-extrabold rounded-xl shadow-md transition"
                  >
                    Record Expense
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Expense Receipt Preview Modal */}
        {selectedExpenseReceipt && (
          <div
            className="fixed inset-0 z-50 bg-slate-900/75 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => setSelectedExpenseReceipt(null)}
          >
            <div
              className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-200"
              onClick={(evt) => evt.stopPropagation()}
            >
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100">
                <div>
                  <h3 className="text-sm font-black text-slate-900">Captured Expense Receipt</h3>
                  <p className="text-xs text-slate-500">
                    {selectedExpenseReceipt.recorded_by_name
                      ? `Submitted by ${selectedExpenseReceipt.recorded_by_name}`
                      : 'Submitted by Owner'}{' '}
                    • {selectedExpenseReceipt.expense_date}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedExpenseReceipt(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                  aria-label="Close receipt preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="bg-slate-950 flex items-center justify-center p-3">
                {selectedExpenseReceipt.receipt_image_url && (
                  <img
                    src={selectedExpenseReceipt.receipt_image_url}
                    alt={`Receipt for ${selectedExpenseReceipt.description}`}
                    className="max-h-[60vh] w-auto rounded-lg object-contain"
                  />
                )}
              </div>

              <div className="p-4 bg-slate-50 border-t border-slate-100 grid grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-slate-400 font-semibold block">Category</span>
                  <span className="font-bold text-slate-800">{selectedExpenseReceipt.category}</span>
                </div>
                <div className="text-right">
                  <span className="text-slate-400 font-semibold block">Amount</span>
                  <span className="font-black text-rose-600">{formatGHS(selectedExpenseReceipt.amount)}</span>
                </div>
                <div className="col-span-2">
                  <span className="text-slate-400 font-semibold block">Description</span>
                  <span className="font-medium text-slate-800">{selectedExpenseReceipt.description}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Add Staff Modal */}
        {showAddStaffModal && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100">
              <h3 className="text-base font-black text-slate-900 mb-1">Add Cashier / Staff</h3>
              <p className="text-xs text-slate-500 mb-4">
                {staffRole === 'cashier'
                  ? `Generate a 5-digit POS PIN for ${currentTenant.name} cashier till access only`
                  : `Grant store manager login access for ${currentTenant.name}`}
              </p>

              <form onSubmit={handleCreateStaff} className="space-y-3 text-xs font-medium text-slate-700">
                <div>
                  <label className="block font-bold mb-1">Role</label>
                  <select
                    value={staffRole}
                    onChange={(e) => {
                      const nextRole = e.target.value as typeof staffRole;
                      setStaffRole(nextRole);
                      setStaffError('');
                      if (nextRole === 'cashier') {
                        void db.generateUniqueCashierPin(currentTenant.id).then((uniquePin) => {
                          setStaffPin(uniquePin);
                        });
                      }
                    }}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  >
                    <option value="cashier">Cashier (5-Digit PIN POS Access Only)</option>
                    <option value="shop_owner">Store Manager / Owner (Email & Password)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold mb-1">Staff Full Name *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Samuel Okyere"
                    value={staffName}
                    onChange={(e) => setStaffName(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-semibold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-bold mb-1">Phone</label>
                  <input
                    type="text"
                    value={staffPhone}
                    onChange={(e) => setStaffPhone(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-medium text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  />
                </div>

                {staffRole === 'cashier' ? (
                  <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-xl space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="font-bold text-amber-950 flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-amber-700" />
                        <span>Generated 5-Digit Cashier PIN *</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setPinCopied(false);
                          setStaffError('');
                          void db.generateUniqueCashierPin(currentTenant.id).then((uniquePin) => {
                            setStaffPin(uniquePin);
                          });
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800 hover:text-amber-950 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Generate New PIN</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={5}
                        required
                        value={staffPin}
                        onChange={(e) => {
                          const digits = e.target.value.replace(/\D/g, '').slice(0, 5);
                          setStaffPin(digits);
                          if (staffError) setStaffError('');
                        }}
                        className="w-full py-2.5 px-3 bg-white border border-amber-300 rounded-xl font-mono font-black text-lg tracking-[0.4em] text-center text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void handleCopyPin(staffPin, 'modal')}
                        className="shrink-0 inline-flex items-center gap-1 px-3 py-2.5 bg-white border border-amber-300 hover:bg-amber-100 rounded-xl font-bold text-amber-900 transition"
                      >
                        {pinCopied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                        <span>{pinCopied ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <p className="text-[11px] text-amber-900/80 leading-relaxed">
                      Cashiers sign in with this 5-digit PIN only to open the Cashier POS checkout screen.
                    </p>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="block font-bold mb-1">Login Email</label>
                      <input
                        type="email"
                        placeholder={`auto: ${staffName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '') || 'manager'}@${currentTenant.slug}.com`}
                        value={staffEmail}
                        onChange={(e) => {
                          setStaffEmail(e.target.value);
                          if (staffError) setStaffError('');
                        }}
                        className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-medium text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                      />
                      <p className="text-[10px] text-slate-400 mt-1">
                        Leave blank to generate one from the staff name.
                      </p>
                    </div>

                    <div>
                      <label className="block font-bold mb-1">Create Password *</label>
                      <div className="relative">
                        <input
                          type={showStaffPassword ? 'text' : 'password'}
                          required
                          minLength={6}
                          placeholder="Minimum 6 characters"
                          value={staffPassword}
                          onChange={(e) => {
                            setStaffPassword(e.target.value);
                            if (staffError) setStaffError('');
                          }}
                          className="w-full p-2.5 pr-10 bg-slate-50 border border-slate-300 rounded-xl font-semibold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowStaffPassword((v) => !v)}
                          aria-label={showStaffPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 transition"
                        >
                          {showStaffPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                      <p className="text-[10px] text-slate-400 mt-1">
                        Store managers sign in with this email and password.
                      </p>
                    </div>
                  </>
                )}

                {/* Inline validation error — no alerts, no thrown errors */}
                {staffError && (
                  <p className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-rose-600 text-[11px] font-bold">
                    {staffError}
                  </p>
                )}

                <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
                  <button
                    type="button"
                    disabled={staffSaving}
                    onClick={() => {
                      setStaffError('');
                      setShowAddStaffModal(false);
                    }}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-bold hover:bg-slate-100 rounded-xl transition disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={staffSaving}
                    className="px-5 py-2 bg-[#F28C28] hover:bg-orange-600 text-white font-extrabold rounded-xl shadow-md transition disabled:opacity-50"
                  >
                    {staffSaving
                      ? 'Creating…'
                      : staffRole === 'cashier'
                        ? 'Save Cashier & 5-Digit PIN'
                        : 'Save Manager'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
