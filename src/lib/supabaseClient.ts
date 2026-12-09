import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type {
  Product,
  Sale,
  SaleItem,
  Tenant,
  Branch,
  CashRegisterShift,
  InventoryMovement,
  InventoryMovementType,
  MovementReferenceType,
  ProductCategory,
  Customer,
  Expense,
  SubscriptionPlan,
  ParkedCart,
  CashMovement,
  CartItem,
  UserRole,
  UserAccount,
  PaymentMethod,
} from '../types/index.ts';
import { canManageCategories, canViewStockBook, canAdjustStock, canManageStoreProfile } from './permissions.ts';
import { findBarcodeConflict, sanitizeBarcodeInput } from './barcode.ts';
import { normalizeGhanaPhone } from './smsReporting.ts';
import {
  weightedAverageOnReceipt,
  effectiveUnitCost,
  buildStockBook,
  type StockBookData,
} from './stockBook.ts';
import {
  syncTenant,
  syncTenantStatus,
  syncBranch,
  syncUser,
  syncUserStatus,
  syncUserDelete,
  syncProduct,
  syncProductDelete,
  syncCustomer,
  syncExpense,
  syncSale,
  syncCategory,
  syncMovement,
  syncShift,
  syncCashMovement,
  syncAudit,
  setTenantLookup,
  toUuid,
  fromUuid,
  bindMirrorId,
  hydrateIdentities,
} from './sync.ts';
import {
  adoptBranch,
  adoptCashMovement,
  adoptCategory,
  adoptCustomer,
  adoptExpense,
  adoptProduct,
  adoptSale,
  adoptShift,
  adoptTenant,
  adoptUser,
} from './mirrorRows.ts';
import { applyRealtimeRow } from './realtimeRows.ts';
import {
  REMOTE_USER_COLUMNS,
  signInWithSupabase,
  signOutSupabase,
  resolveAuthUser,
  signUpAndProvisionShop,
  ensureOwnerShop,
  provisionStaffWithSupabase,
  setCashierPinWithSupabase,
  verifyCashierPinWithSupabase,
  verifyCashierPinByCodeWithSupabase,
  type SupabaseAuthClient,
  type StaffProvisionResult,
} from './authProvider.ts';
import {
  attemptsLeftMessage,
  generateCashierPin,
  hashPin,
  isValidCashierPin,
  lockoutMessage,
  lockoutState,
  PIN_LOCKOUT_MS,
  PIN_MAX_ATTEMPTS,
  verifyPin,
} from './pinAuth.ts';

// Environment variables for real Supabase deployment.
//
// IMPORTANT: these use STATIC `import.meta.env.VITE_X` member access on
// purpose. The previous helper read `import.meta.env[key]` (dynamic access),
// which forces Vite to inline the ENTIRE env object — every `VITE_*` var
// present in `.env`, including ones this code never references. That is how
// the super-admin credential stayed in the bundle even after its last code
// reference was deleted. Static access lets Vite's build-time replacement
// inline ONLY the vars written here, so an unrelated secret in `.env` can
// never be shipped. Keep every env read in this app statically referenced.
// The `?.` is required as well: under `tsx`/Node (the test runner) and in any
// non-Vite context `import.meta.env` is undefined, so a bare
// `import.meta.env.VITE_X` would throw at module load. Optional chaining is
// still a STATIC member access, so Vite replaces only this var at build time —
// it does not re-inline the whole env object.
const ENV_SUPABASE_URL: string = (import.meta.env?.VITE_SUPABASE_URL ?? '').trim();
const ENV_SUPABASE_ANON_KEY: string = (import.meta.env?.VITE_SUPABASE_ANON_KEY ?? '').trim();

// NOTE: There is intentionally NO VITE_SUPER_ADMIN_EMAIL / VITE_SUPER_ADMIN_
// PASSWORD here. VITE_ variables are compile-time inlined into the public web
// bundle, so any secret in one is shipped to every visitor. The first super
// admin is provisioned once via the Supabase Admin
// API (server-side, service-role key) — never from client build config.

// Storage keys for real persistent data and user auth session
const STORAGE_KEY_CONFIG = 'samtech_supabase_config';
const STORAGE_KEY_DATA = 'samtech_pos_database_realtime_v1';
const STORAGE_KEY_SESSION = 'samtech_auth_session';

/**
 * How much sales history a second till adopts at sign-in.
 *
 * Categories, products and customers are the shop's master data and come down
 * whole. Sales are the one unbounded table, so only the most recent receipts
 * follow — enough to reprint what customers still ask for, without streaming
 * years of invoices just to open a register.
 */
const SIGNIN_SALES_LIMIT = 500;

/**
 * How much sales history a super-admin session adopts at once.
 *
 * A super admin has no tenant to scope a sign-in pull to, and the dashboard
 * aggregates every shop, so the pull is platform-wide. Sales are the one
 * unbounded table, so it is capped at the most recent rows — the session then
 * stays current through realtime inserts instead of re-reading history.
 */
const PLATFORM_SALES_LIMIT = 2000;

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  isConnected: boolean;
  statusMessage: string;
}

// Persistent Realtime Database Layer with Direct Supabase Mirroring
// NO MOCK DATA - Starts completely clean and empty as requested
class DatabaseService {
  private products: Product[] = [];
  private sales: Sale[] = [];
  private tenants: Tenant[] = [];
  private branches: Branch[] = [];
  private shifts: CashRegisterShift[] = [];
  private movements: InventoryMovement[] = [];
  private categories: ProductCategory[] = [];
  private users: UserAccount[] = [];
  private customers: Customer[] = [];
  private expenses: Expense[] = [];
  private plans: SubscriptionPlan[] = [];
  private parkedCarts: ParkedCart[] = [];
  private cashMovements: CashMovement[] = [];
  private currentUser: UserAccount | null = null;
  private listeners: Array<() => void> = [];
  private supabaseClient: SupabaseClient | null = null;
  private realtimeChannel: any = null;
  private expenseBroadcastChannel: any = null;
  private expenseBroadcastTenantId: string | null = null;
  private authSubscription: { unsubscribe: () => void } | null = null;
  /** In-flight platform adoption, so concurrent triggers join instead of racing. */
  private platformAdopt: Promise<void> | null = null;
  private runtimeConfigPromise: Promise<boolean> | null = null;
  private runtimeConfigLoaded = false;
  private runtimeConfigConfigured: boolean | null = null;
  private lastRuntimeConfigError: string | null = null;
  private pinLookupFailedCount = 0;
  private pinLookupLockedUntil?: string;
  private tillSessionToken: string | null = null;
  private tillSessionPromise: Promise<string | null> | null = null;
  private config: SupabaseConfig = {
    url: ENV_SUPABASE_URL,
    anonKey: ENV_SUPABASE_ANON_KEY,
    isConnected: false,
    statusMessage: 'Realtime Database Ready (Connect your Supabase project in the header)',
  };

  constructor() {
    this.loadState();
    void this.initSupabaseClient();
    if (!this.supabaseClient && typeof window !== 'undefined' && typeof fetch === 'function') {
      void this.ensureRuntimeConfig();
    }
    // Cross-tab realtime: every mutation already broadcasts to subscribers in
    // *this* tab (notify), but a second window of the app only learns about it
    // through the shared localStorage blob. The `storage` event fires in every
    // other tab that made the write, so re-hydrating there makes a shift (or
    // any other row) opened on one till appear on the rest immediately.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', this.handleStorageEvent);
    }
    // Let the sync layer resolve a row's tenant when it queues a child write,
    // so the tenant is always acknowledged before the row that references it.
    setTenantLookup((id) => this.tenants.find((t) => t.id === id));
    // NOTE: no super-admin bootstrap here. It used to create/promote a
    // super_admin account from credentials baked into the client bundle on
    // every start — which both leaked the credential to every install and let
    // the client mint a privileged role. The first super admin is now
    // provisioned once via the Supabase Admin API (see docs/SECURITY.md).
  }

  private loadState() {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
        return;
      }

      // Restore active user authentication session
      const storedSession = localStorage.getItem(STORAGE_KEY_SESSION);
      if (storedSession) {
        try {
          this.currentUser = JSON.parse(storedSession);
        } catch {
          this.currentUser = null;
        }
      }

      if (typeof sessionStorage !== 'undefined') {
        const storedTillToken = sessionStorage.getItem('samtill_till_session_token');
        if (storedTillToken && storedTillToken.startsWith('sttill.')) {
          this.tillSessionToken = storedTillToken;
        }
      }

      // Restore custom Supabase credentials only if non-empty
      const storedConfig = localStorage.getItem(STORAGE_KEY_CONFIG);
      if (storedConfig) {
        const parsedCfg = JSON.parse(storedConfig) as Partial<SupabaseConfig>;
        const cleanUrl = typeof parsedCfg?.url === 'string' ? parsedCfg.url.trim() : '';
        const cleanKey = typeof parsedCfg?.anonKey === 'string' ? parsedCfg.anonKey.trim() : '';
        if (cleanUrl && cleanKey) {
          this.config = { ...this.config, ...parsedCfg, url: cleanUrl, anonKey: cleanKey };
        }
      }

      // Load persistent records (starts completely empty if new)
      const storedData = localStorage.getItem(STORAGE_KEY_DATA);
      if (storedData) {
        this.applyStoredData(storedData);
      } else {
        this.applyStoredData(null);
        this.saveState();
      }
    } catch (e) {
      this.applyStoredData(null);
    }
  }

  /**
   * Hydrate every record collection from a persisted data blob.
   *
   * `null` (first run) or an unreadable blob resets to the clean baseline —
   * the same behaviour `loadState` has always had on a fresh start.
   *
   * Every collection passes through {@link hydrateIdentities}: the blob may
   * carry a row under both its app id and its sync UUID (a second tab adopted
   * an echo it could not resolve — see the helper's doc), and hydration is
   * also where each surviving row's id binding gets registered for THIS
   * session, so a later realtime echo resolves instead of duplicating.
   */
  private applyStoredData(raw: string | null): void {
    try {
      const parsed = raw ? JSON.parse(raw) : null;
      if (!parsed) throw new Error('no stored data');
      this.products = hydrateIdentities(parsed.products || []);
      this.sales = hydrateIdentities(parsed.sales || []);
      this.tenants = hydrateIdentities(parsed.tenants || []);
      this.branches = hydrateIdentities(parsed.branches || []);
      this.shifts = hydrateIdentities(parsed.shifts || []);
      this.movements = hydrateIdentities(parsed.movements || []);
      this.users = hydrateIdentities(parsed.users || []);
      this.customers = hydrateIdentities(parsed.customers || []);
      this.expenses = hydrateIdentities(parsed.expenses || []);
      this.plans = hydrateIdentities(parsed.plans || []);
      this.parkedCarts = hydrateIdentities(parsed.parkedCarts || []);
      this.cashMovements = hydrateIdentities(parsed.cashMovements || []);
      this.categories = hydrateIdentities(parsed.categories || []);
    } catch (e) {
      this.products = [];
      this.sales = [];
      this.tenants = [];
      this.branches = [];
      this.shifts = [];
      this.movements = [];
      this.categories = [];
      this.users = [];
      this.customers = [];
      this.expenses = [];
      this.plans = [];
      this.parkedCarts = [];
      this.cashMovements = [];
    }
  }

  /**
   * Re-hydrate from a write another tab made to the shared data blob and
   * re-render subscribers. Browsers deliver `storage` only to the windows
   * that did NOT make the write, so this can never loop — and it deliberately
   * skips `notify()`, which would re-save the blob it just read.
   *
   * This is the realtime path for shift state: the cashier's "No Open Shift"
   * indicator, the checkout gate and the sign-out gate all follow it without
   * a refresh. `newValue === null` means the blob was cleared elsewhere, so
   * fall back to the clean baseline.
   */
  private handleStorageEvent = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== STORAGE_KEY_DATA) return;
    this.applyStoredData(event.newValue);
    this.listeners.forEach((listener) => {
      try {
        listener();
      } catch (err) {
        console.error('Error in database subscriber:', err);
      }
    });
  };

  private saveState() {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
      localStorage.setItem(
        STORAGE_KEY_DATA,
        JSON.stringify({
          products: this.products,
          sales: this.sales,
          tenants: this.tenants,
          branches: this.branches,
          shifts: this.shifts,
          movements: this.movements,
          users: this.users,
          customers: this.customers,
          expenses: this.expenses,
          plans: this.plans,
          parkedCarts: this.parkedCarts,
          cashMovements: this.cashMovements,
          categories: this.categories,
        })
      );
    } catch (e) {
      console.warn('Failed to save state to localStorage:', e);
    }
  }

  private notify() {
    this.saveState();
    this.listeners.forEach((listener) => {
      try {
        listener();
      } catch (err) {
        console.error('Error in database subscriber:', err);
      }
    });
  }

  public subscribe(cb: () => void) {
    this.listeners.push(cb);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== cb);
    };
  }

  public getConfig(): SupabaseConfig {
    return { ...this.config };
  }

  /** Expose the underlying Supabase client (read-only realtime subscriptions). */
  public getSupabaseClient(): any {
    return this.supabaseClient;
  }

  /** Return the current Supabase Auth JWT or Till Session token for server API calls. */
  public async getAuthAccessToken(): Promise<string | null> {
    if (this.supabaseClient) {
      try {
        const { data } = await this.supabaseClient.auth.getSession();
        if (data?.session?.access_token) {
          return data.session.access_token;
        }
      } catch {
        // Fall through to till session token
      }
    }
    if (!this.tillSessionToken && this.tillSessionPromise) {
      await this.tillSessionPromise.catch(() => null);
    }
    return this.tillSessionToken;
  }

  private setTillSessionToken(token: string | null): void {
    this.tillSessionToken = token;
    if (typeof sessionStorage !== 'undefined') {
      try {
        if (token) {
          sessionStorage.setItem('samtill_till_session_token', token);
        } else {
          sessionStorage.removeItem('samtill_till_session_token');
        }
      } catch {
        // Ignore storage quota / privacy mode errors
      }
    }
  }

  public async mintCashierTillSession(
    tenantId: string | undefined,
    pin: string
  ): Promise<{ ok: boolean; message?: string }> {
    if (!tenantId || typeof fetch !== 'function') {
      return { ok: false, message: 'No active shop session found.' };
    }
    try {
      const res = await fetch('/api/pos/momo/till-session', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SamTill-POS',
        },
        body: JSON.stringify({ tenantId: toUuid(tenantId), pin: pin.trim() }),
      });
      const body = (await res.json().catch(() => null)) as { token?: string; message?: string } | null;
      if (!res.ok || typeof body?.token !== 'string' || !body.token) {
        return {
          ok: false,
          message: body?.message || 'Could not verify your 5-digit cashier PIN.',
        };
      }
      this.setTillSessionToken(body.token);
      return { ok: true };
    } catch {
      return { ok: false, message: 'Could not reach the sign-in service. Check your connection.' };
    }
  }

  private mintTillSessionInBackground(tenantId: string | undefined, pin: string): Promise<string | null> {
    if (!tenantId || typeof fetch !== 'function') return Promise.resolve(null);
    const pending = this.mintCashierTillSession(tenantId, pin)
      .then((res) => (res.ok ? this.tillSessionToken : null))
      .catch(() => null)
      .finally(() => {
        if (this.tillSessionPromise === pending) {
          this.tillSessionPromise = null;
        }
      });
    this.tillSessionPromise = pending;
    return pending;
  }

  /** Reload a tenant's server-authoritative subscription fields after Moolre verification. */
  public async refreshTenantBilling(tenantId: string): Promise<boolean> {
    if (!this.supabaseClient || !tenantId) return false;
    try {
      const targetUuid = toUuid(tenantId);
      const { data, error } = await this.supabaseClient
        .from('tenants')
        .select('*')
        .eq('id', targetUuid)
        .limit(1);
      if (error || !data?.length) return false;
      const adopted = adoptTenant(data[0] as Record<string, unknown>);
      bindMirrorId(adopted.id);
      const existing = this.tenants.find(
        (t) => t.id === tenantId || toUuid(t.id) === targetUuid
      );
      if (existing) {
        Object.assign(existing, adopted, { id: existing.id });
      } else {
        this.tenants.push(adopted);
      }
      this.notify();
      return true;
    } catch (err) {
      console.warn('refreshTenantBilling failed:', err);
      return false;
    }
  }

  public async updateSupabaseConfig(url: string, anonKey: string): Promise<boolean> {
    this.config.url = url.trim();
    this.config.anonKey = anonKey.trim();
    this.runtimeConfigLoaded = false;
    this.runtimeConfigConfigured = null;
    this.lastRuntimeConfigError = null;
    localStorage.setItem(
      STORAGE_KEY_CONFIG,
      JSON.stringify({ url: this.config.url, anonKey: this.config.anonKey })
    );
    return this.initSupabaseClient();
  }

  /**
   * Ensure runtime public Supabase configuration from `/api/public-config` has
   * been loaded when static `VITE_SUPABASE_*` env vars were not baked at build time.
   * Safe no-op in Node/SSR unit tests (`typeof window === 'undefined'`).
   */
  public async ensureRuntimeConfig(
    timeoutMs = 4000,
    forceRetry = false,
    overrideExisting = false
  ): Promise<boolean> {
    if (this.supabaseClient && !overrideExisting) return true;
    if (typeof window === 'undefined' || typeof fetch !== 'function') {
      return false;
    }
    if (!forceRetry && !overrideExisting && this.runtimeConfigLoaded) {
      return Boolean(this.supabaseClient);
    }
    if (this.runtimeConfigPromise) {
      const inFlightResult = await this.runtimeConfigPromise;
      if (inFlightResult || (!forceRetry && !overrideExisting) || (this.supabaseClient && !overrideExisting)) {
        return inFlightResult;
      }
    }

    this.runtimeConfigPromise = (async () => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer =
        controller && timeoutMs > 0
          ? setTimeout(() => {
              controller.abort();
            }, timeoutMs)
          : null;

      try {
        const endpoint =
          window.location?.origin &&
          window.location.origin !== 'null' &&
          window.location.protocol !== 'file:'
            ? `${window.location.origin}/api/public-config`
            : '/api/public-config';

        const response = await fetch(endpoint, {
          method: 'GET',
          headers: { accept: 'application/json' },
          cache: 'no-store',
          ...(controller ? { signal: controller.signal } : {}),
        });
        if (!response.ok) {
          this.lastRuntimeConfigError = `HTTP ${response.status}`;
          return false;
        }

        const body = (await response.json().catch(() => null)) as {
          configured?: unknown;
          supabaseUrl?: unknown;
          supabaseAnonKey?: unknown;
          posConfigured?: unknown;
          posSupabaseUrl?: unknown;
          posSupabaseAnonKey?: unknown;
        } | null;
        if (!body || typeof body !== 'object') {
          this.lastRuntimeConfigError = 'invalid configuration response';
          return false;
        }

        const usePosSpecific = typeof body.posConfigured === 'boolean';
        const isConfigured = usePosSpecific ? body.posConfigured === true : body.configured === true;
        const rawUrl = usePosSpecific ? body.posSupabaseUrl : body.supabaseUrl;
        const rawKey = usePosSpecific ? body.posSupabaseAnonKey : body.supabaseAnonKey;

        this.runtimeConfigConfigured = isConfigured;
        this.runtimeConfigLoaded = true;

        if (
          !isConfigured ||
          typeof rawUrl !== 'string' ||
          typeof rawKey !== 'string' ||
          !rawUrl.trim() ||
          !rawKey.trim()
        ) {
          this.lastRuntimeConfigError = null;
          return false;
        }

        const nextUrl = rawUrl.trim();
        const nextKey = rawKey.trim();
        if (
          overrideExisting &&
          this.supabaseClient &&
          this.config.url === nextUrl &&
          this.config.anonKey === nextKey
        ) {
          return false;
        }

        this.config.url = nextUrl;
        this.config.anonKey = nextKey;
        if (overrideExisting && typeof localStorage !== 'undefined') {
          try {
            localStorage.removeItem(STORAGE_KEY_CONFIG);
          } catch {
            // Ignore storage cleanup errors
          }
        }
        this.lastRuntimeConfigError = null;
        const initialized = await this.initSupabaseClient();
        if (!initialized) {
          this.lastRuntimeConfigError = this.config.statusMessage || 'client initialization failed';
        }
        return initialized;
      } catch (err) {
        this.lastRuntimeConfigError =
          err instanceof Error
            ? err.name === 'AbortError'
              ? 'request timed out'
              : err.message || 'network error'
            : 'network error';
        return false;
      } finally {
        if (timer !== null) clearTimeout(timer);
        this.runtimeConfigPromise = null;
      }
    })();

    return this.runtimeConfigPromise;
  }

  public async initSupabaseClient(): Promise<boolean> {
    const isPlaceholder =
      !this.config.url ||
      !this.config.anonKey ||
      this.config.url.includes('your-project.supabase.co') ||
      this.config.anonKey.includes('your-anon-key');
    if (isPlaceholder) {
      if (this.realtimeChannel) {
        try {
          await this.realtimeChannel.unsubscribe();
        } catch {
          // Ignore cleanup errors
        }
        this.realtimeChannel = null;
      }
      if (this.expenseBroadcastChannel) {
        try {
          await this.expenseBroadcastChannel.unsubscribe();
        } catch {
          // Ignore cleanup errors
        }
        this.expenseBroadcastChannel = null;
        this.expenseBroadcastTenantId = null;
      }
      if (this.authSubscription) {
        try {
          this.authSubscription.unsubscribe();
        } catch {
          // Ignore cleanup errors
        }
        this.authSubscription = null;
      }
      if (this.supabaseClient) {
        try {
          (this.supabaseClient.auth as unknown as { stopAutoRefresh?: () => void }).stopAutoRefresh?.();
          await this.supabaseClient.removeAllChannels();
          (this.supabaseClient.realtime as unknown as { disconnect?: () => void }).disconnect?.();
        } catch {
          // Ignore cleanup errors
        }
      }
      this.config.isConnected = false;
      this.config.statusMessage = 'Awaiting Supabase URL & Anon Key';
      this.supabaseClient = null;
      return false;
    }

    try {
      if (this.authSubscription) {
        try {
          this.authSubscription.unsubscribe();
        } catch {
          // Ignore cleanup errors
        }
        this.authSubscription = null;
      }
      if (this.supabaseClient) {
        try {
          (this.supabaseClient.auth as unknown as { stopAutoRefresh?: () => void }).stopAutoRefresh?.();
          await this.supabaseClient.removeAllChannels();
          (this.supabaseClient.realtime as unknown as { disconnect?: () => void }).disconnect?.();
        } catch {
          // Ignore cleanup errors
        }
      }
      const isRealBrowser =
        typeof window !== 'undefined' &&
        typeof document !== 'undefined' &&
        typeof document.createElement === 'function';

      // Auth is enabled here for the FIRST time in this app's life. The client
      // persists its session in localStorage under the default `sb-<ref>-auth`
      // key so a previously authenticated till can restore its session after a
      // reload or a network outage (see docs/SECURITY.md §3). `autoRefreshToken`
      // keeps the access token fresh while online; when offline the persisted
      // session is reused and the sync queue simply waits.
      this.supabaseClient = createClient(this.config.url, this.config.anonKey, {
        auth: {
          persistSession: isRealBrowser,
          autoRefreshToken: isRealBrowser,
          storageKey: 'sb-pos-auth',
          detectSessionInUrl: false,
        },
      });

      // Re-apply the sign-in model on every Supabase session transition. This is
      // how token refresh, expiry, password recovery and a revoked session are
      // all handled in one place:
      //   • TOKEN_REFRESHED / SIGNED_IN  → the session is good; if we have no
      //     local user yet, resolve it from auth.uid() so a reload restores the
      //     signed-in state without asking for the password again.
      //   • SIGNED_OUT                   → the session is gone (explicit logout,
      //     expiry, or the server revoked it). We clear the in-memory user so no
      //     protected ONLINE operation proceeds. Local data and queued sales are
      //     NEVER discarded here — a revoked session stops online access, it does
      //     not delete the shop's history.
      //   • PASSWORD_RECOVERY            → surfaced via statusMessage so the UI
      //     can route the owner to choose a new password.
      try {
        const authSub = this.supabaseClient.auth.onAuthStateChange((event, session) => {
          this.handleAuthStateChange(event, session);
        });
        this.authSubscription = authSub?.data?.subscription ?? null;
      } catch (authErr) {
        console.warn('Supabase Auth subscription note:', authErr);
      }

      // Setup Realtime Subscription Channel on public tables in real browser environments
      if (isRealBrowser) {
        try {
          if (this.realtimeChannel) {
            this.realtimeChannel.unsubscribe();
          }
          this.realtimeChannel = this.supabaseClient
            .channel('samtech-realtime-pos')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, (payload) => {
              this.handleRealtimeProduct(payload);
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'sales' }, (payload) => {
              this.handleRealtimeSale(payload);
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'tenants' }, (payload) => {
              this.handleRealtimeTenant(payload);
            })
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'inventory_movements' },
              (payload) => {
                this.handleRealtimeMovement(payload);
              }
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'product_categories' },
              (payload) => {
                this.handleRealtimeCategory(payload);
              }
            )
            .on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, (payload) => {
              this.handleRealtimeUser(payload);
            })
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'cash_register_shifts' },
              (payload) => {
                this.handleRealtimeShift(payload);
              }
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'expenses' },
              (payload) => {
                this.handleRealtimeExpense(payload);
              }
            )
            .subscribe();
          this.syncExpenseBroadcastChannel();
        } catch (rtErr) {
          console.warn('Supabase Realtime subscription note:', rtErr);
        }
      }

      this.config.isConnected = true;
      this.config.statusMessage = 'Connected to Supabase Realtime Backend';
      this.notify();
      if (isRealBrowser) {
        this.backfillExistingData();
      }
      return true;
    } catch (err: unknown) {
      this.config.isConnected = false;
      this.config.statusMessage = `Connection error: ${err instanceof Error ? err.message : String(err)}`;
      this.notify();
      return false;
    }
  }

  /**
   * React to Supabase Auth session transitions.
   *
   * This is the single place the app reconciles its locally-persisted user with
   * the authoritative Supabase session:
   *
   *  • SIGNED_IN / TOKEN_REFRESHED — the online session is valid. If we have no
   *    local user yet (a reload on a previously signed-in device, or the first
   *    sign-in on this till), resolve the application user from `auth.uid()` so
   *    the correct role and shop are restored WITHOUT re-prompting for a
   *    password. If a user is already loaded we leave it alone — the roster row
   *    is not re-read on every token refresh.
   *
   *  • SIGNED_OUT — the session ended: an explicit sign-out, an expiry the
   *    refresh token could not renew, or the server revoking access. We clear
   *    the in-memory user so no protected ONLINE operation can proceed under a
   *    dead session. Crucially, local data and the queued-sales outbox are NOT
   *    discarded: a revoked session stops online access, it never deletes the
   *    shop's history or silently drops a completed sale.
   *
   *  • PASSWORD_RECOVERY — surfaced through statusMessage so the UI can route
   *    the owner to set a new password.
   *
   * The locally cached role is never treated as authorization for an ONLINE
   * operation: every Supabase request carries the live session JWT and RLS
   * re-derives the role from `auth.uid()` server-side. Clearing the user here
   * only governs what the client is willing to attempt.
   */
  private handleAuthStateChange(
    event: string,
    session: { user?: { id: string; email?: string } } | null
  ): void {
    switch (event) {
      case 'INITIAL_SESSION':
      case 'SIGNED_IN':
      case 'TOKEN_REFRESHED': {
        // Restore the application user only when one is not already loaded, so
        // a token refresh does not clobber an active in-memory session.
        if (!this.currentUser && session?.user) {
          void this.restoreUserFromSession(session.user);
        } else if (session?.user && this.currentUser?.role === 'super_admin') {
          // The reload path: the session came back from localStorage along
          // with the user, so the restore above never runs — and without this
          // the super-admin dashboard would be frozen on whatever its mirror
          // held the last time the tab was open, with rows created in the
          // meantime unreachable until sign-out. Re-adopt (idempotent: only
          // missing rows are added) on every session event, and notify when
          // done so the dashboard re-renders.
          void this.adoptRemotePlatform();
        }
        break;
      }
      case 'SIGNED_OUT': {
        if (this.currentUser) {
          // Clear the user but keep local data + the sync queue intact.
          this.setCurrentUser(null);
          this.config.statusMessage = 'Signed out. Local data is preserved; sign in to resume syncing.';
          this.notify();
        }
        break;
      }
      case 'PASSWORD_RECOVERY': {
        this.config.statusMessage = 'Password recovery started — choose a new password to continue.';
        this.notify();
        break;
      }
      default:
        break;
    }
  }

  /**
   * Rebuild the application user from the live Supabase session at startup or
   * after a token refresh, without asking for a password again.
   *
   * Runs under the caller's own RLS scope, so it can only ever resolve the
   * identity the session actually belongs to. Any refusal (missing profile, no
   * active membership, deactivated account) clears the local user rather than
   * granting access.
   */
  private async restoreUserFromSession(sessionUser: { id: string; email?: string }): Promise<void> {
    const client = this.supabaseClient;
    if (!client) return;
    try {
      const result = await resolveAuthUser(client, sessionUser);
      if (!result.ok) {
        // The session exists but the application identity is not usable — do
        // not keep a half-resolved user around for protected operations.
        console.warn(`Session restore refused (${result.code}): ${result.message}`);
        this.setCurrentUser(null);
        return;
      }
      const user = result.user;
      await this.adoptRemoteFor(user);
      const existing = this.users.find((u) => u.id === user.id);
      if (existing) {
        Object.assign(existing, user);
      } else {
        this.users.unshift(user);
      }
      this.setCurrentUser(user);
    } catch (err) {
      console.warn('Session restore skipped:', err);
    }
  }

  /**
   * One-time mirror of everything already stored in localStorage.
   *
   * Sync has always been fire-and-forget on write, so accounts, shops, products
   * and sales created before this fix exist only in the browser. Without this,
   * a user who already ran the app would see an empty database no matter how
   * well subsequent writes behave — the gap is in the past, not the future.
   *
   * Every sync is an idempotent upsert keyed on a deterministic UUID, so
   * running this on each start is safe: rows update rather than duplicate.
   * Parents are queued before children, matching the tenant foreign keys.
   */
  private backfillExistingData(): void {
    if (!this.supabaseClient) return;
    try {
      const c = this.supabaseClient;
      const n = (label: string, rows: unknown[]): string =>
        rows.length ? `${label}: ${rows.length}` : '';

      const parts = [
        n('tenants', this.tenants),
        n('branches', this.branches),
        n('users', this.users),
        n('categories', this.categories),
        n('products', this.products),
        n('customers', this.customers),
        n('shifts', this.shifts),
        n('cashMovements', this.cashMovements),
        n('expenses', this.expenses),
        n('sales', this.sales),
        n('movements', this.movements),
      ].filter(Boolean);

      // Order matters: tenants first, then shifts/branches/products before sales.
      this.tenants.forEach((t) => syncTenant(c, t));
      this.branches.forEach((b) => syncBranch(c, b));
      this.users.forEach((u) => syncUser(c, u));
      this.categories.forEach((cat) => syncCategory(c, cat));
      this.products.forEach((p) => syncProduct(c, p));
      this.customers.forEach((cu) => syncCustomer(c, cu));
      this.shifts.forEach((sh) => syncShift(c, sh));
      this.cashMovements.forEach((cm) => syncCashMovement(c, cm));
      this.expenses.forEach((e) => syncExpense(c, e));
      this.movements.forEach((m) => syncMovement(c, m));
      this.sales.forEach((s) => syncSale(c, s));

      if (parts.length) {
        console.info(`Supabase backfill queued — ${parts.join(', ')}`);
      }
    } catch (err) {
      console.warn('Supabase backfill skipped:', err);
    }
  }

  /**
   * Map a realtime payload's UUID back to the app id that produced it.
   *
   * Realtime broadcasts whatever row was written — and since this layer maps
   * app ids to UUIDs, an echo of a row this tab just saved arrives keyed by a
   * UUID no local entity uses by itself. The mapping recognises rows this
   * session wrote (registered by {@link toUuid}) or adopted earlier
   * (registered by {@link bindMirrorId}).
   *
   * `null` therefore means one of two things: a payload with no usable id, or
   * a row created in ANOTHER session that the mirror has never seen. The
   * handlers treat those differently — see {@link mergeRealtimeRow}.
   */
  private resolveEchoId(payload: { new?: { id?: string }; old?: { id?: string } }): string | null {
    const raw = payload.new?.id ?? payload.old?.id;
    if (typeof raw !== 'string' || !raw) return null;
    return fromUuid(raw) ?? null;
  }

  /**
   * Fold one realtime payload into the mirror, whichever session produced it.
   *
   * Pure decision-making lives in {@link applyRealtimeRow} (its doc explains
   * why a payload from ANOTHER session used to be dropped — that is what left
   * the super-admin dashboard on stale data); this wrapper only persists and
   * notifies when the fold changed something.
   */
  private mergeRealtimeRow<T extends { id: string }>(
    store: T[],
    eventType: string,
    resolvedId: string | null,
    raw: Record<string, unknown> | undefined,
    wrap: (row: Record<string, unknown>) => T,
  ): void {
    if (applyRealtimeRow(store, eventType, resolvedId, raw, wrap)) {
      this.notify();
    }
  }

  private handleRealtimeProduct(payload: any) {
    this.mergeRealtimeRow(
      this.products,
      payload.eventType,
      this.resolveEchoId(payload),
      payload.new,
      adoptProduct,
    );
  }

  private handleRealtimeSale(payload: any) {
    // Append-only in the UI: an echo of a sale this tab created resolves to a
    // held row and is skipped; a sale from another till is adopted, which is
    // what keeps the super-admin ledger live.
    this.mergeRealtimeRow(
      this.sales,
      payload.eventType,
      this.resolveEchoId(payload),
      payload.new,
      adoptSale,
    );
  }

  private handleRealtimeTenant(payload: any) {
    this.mergeRealtimeRow(
      this.tenants,
      payload.eventType,
      this.resolveEchoId(payload),
      payload.new,
      adoptTenant,
    );
  }

  private handleRealtimeMovement(payload: any) {
    // Stock movements are written by this tab and never read back; only drop
    // the echo so an unknown UUID row cannot enter the ledger.
    this.resolveEchoId(payload);
  }

  private handleRealtimeCategory(payload: any) {
    this.mergeRealtimeRow(
      this.categories,
      payload.eventType,
      this.resolveEchoId(payload),
      payload.new,
      adoptCategory,
    );
  }

  /**
   * Staff roster changes made in another session.
   *
   * This is what makes deleting a cashier from one till drop it on every other
   * open session without a reload, and what adds a roster row created from
   * the super-admin dashboard to a session that never saw it. UPDATE is
   * handled too, so toggling an account active/inactive propagates alongside
   * deletion and the roster cannot drift between sessions.
   */
  private handleRealtimeUser(payload: any) {
    this.mergeRealtimeRow(
      this.users,
      payload.eventType,
      this.resolveEchoId(payload),
      payload.new,
      adoptUser,
    );
  }

  private handleRealtimeShift(payload: any) {
    this.mergeRealtimeRow(
      this.shifts,
      payload.eventType,
      this.resolveEchoId(payload),
      payload.new,
      adoptShift,
    );
  }

  private handleRealtimeExpense(payload: any) {
    this.mergeRealtimeRow(
      this.expenses,
      payload.eventType,
      this.resolveEchoId(payload),
      payload.new,
      adoptExpense,
    );
  }

  private syncExpenseBroadcastChannel() {
    const isRealBrowser =
      typeof window !== 'undefined' &&
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function';
    if (!isRealBrowser || !this.supabaseClient) return;

    const rawTenantId = this.currentUser?.tenant_id;
    const tenantUuid = rawTenantId ? toUuid(rawTenantId) : null;

    if (!tenantUuid) {
      if (this.expenseBroadcastChannel) {
        try {
          void this.expenseBroadcastChannel.unsubscribe();
        } catch {
          // Ignore cleanup errors
        }
        this.expenseBroadcastChannel = null;
        this.expenseBroadcastTenantId = null;
      }
      return;
    }

    if (this.expenseBroadcastChannel && this.expenseBroadcastTenantId === tenantUuid) {
      return;
    }

    if (this.expenseBroadcastChannel) {
      try {
        void this.expenseBroadcastChannel.unsubscribe();
      } catch {
        // Ignore cleanup errors
      }
      this.expenseBroadcastChannel = null;
    }

    this.expenseBroadcastTenantId = tenantUuid;
    this.expenseBroadcastChannel = this.supabaseClient
      .channel(`samtill-expenses-${tenantUuid}`)
      .on('broadcast', { event: 'expense_submitted' }, (msg: { payload?: { expense?: Record<string, unknown> } }) => {
        const raw = msg?.payload?.expense;
        if (!raw || typeof raw !== 'object') return;
        const adopted = adoptExpense(raw);
        if (!adopted.id) return;
        if (adopted.tenant_id === tenantUuid && rawTenantId) {
          adopted.tenant_id = rawTenantId;
        }
        const existingIdx = this.expenses.findIndex(
          (item) => item.id === adopted.id || toUuid(item.id) === toUuid(adopted.id)
        );
        if (existingIdx !== -1) {
          this.expenses[existingIdx] = {
            ...this.expenses[existingIdx],
            ...adopted,
            id: this.expenses[existingIdx].id,
          };
        } else {
          bindMirrorId(adopted.id);
          this.expenses.unshift(adopted);
        }
        this.notify();
      })
      .subscribe();
  }

  // --- Product Categories (shop-admin managed) ---
  /**
   * List categories for a shop. Any authenticated staff may read categories
   * (they are needed to label products); management is owner-only.
   */
  public getCategories(tenantId?: string, options?: { activeOnly?: boolean }): ProductCategory[] {
    let list = tenantId ? this.categories.filter((c) => c.tenant_id === tenantId) : [...this.categories];
    if (options?.activeOnly) list = list.filter((c) => c.is_active);
    return list.slice().sort((a, b) => {
      const pa = a.parent_id ? 1 : 0;
      const pb = b.parent_id ? 1 : 0;
      if (pa !== pb) return pa - pb;
      return a.name.localeCompare(b.name);
    });
  }

  /** Create a category — shop owner/admin of THAT shop only. */
  public addCategory(input: {
    tenant_id: string;
    name: string;
    description?: string;
    color?: string;
    parent_id?: string | null;
  }): { success: boolean; category?: ProductCategory; message?: string } {
    const actingUser = this.currentUser;
    if (!canManageCategories(actingUser, input.tenant_id)) {
      return {
        success: false,
        message: 'Only the shop owner or authorized shop administrator can create categories.',
      };
    }

    const name = input.name.trim();
    if (!name) return { success: false, message: 'Category name is required.' };

    const duplicate = this.categories.find(
      (c) =>
        c.tenant_id === input.tenant_id &&
        c.name.trim().toLowerCase() === name.toLowerCase()
    );
    if (duplicate) {
      return { success: false, message: `A category named "${name}" already exists in this shop.` };
    }

    if (input.parent_id) {
      const parent = this.categories.find((c) => c.id === input.parent_id);
      if (!parent || parent.tenant_id !== input.tenant_id) {
        return { success: false, message: 'Parent category not found in this shop.' };
      }
      if (!parent.is_active) {
        return { success: false, message: 'Cannot create a subcategory under a deactivated category.' };
      }
    }

    const category: ProductCategory = {
      id: `cat-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      tenant_id: input.tenant_id,
      name,
      description: input.description?.trim() || undefined,
      color: input.color || '#F28C28',
      parent_id: input.parent_id || null,
      is_active: true,
      created_at: new Date().toISOString(),
    };
    this.categories.push(category);

    if (this.supabaseClient) {
      syncCategory(this.supabaseClient, category);
    }

    this.logAudit(input.tenant_id, 'category.create', 'product_categories', category.id, {
      name,
    });
    this.notify();
    return { success: true, category };
  }

  /**
   * Batch-create categories and optional subcategories from a selected store
   * template for THAT shop only.
   *
   * - Parents are created and queued to `product_categories` before their
   *   subcategories so foreign-key `parent_id` references always resolve.
   * - Existing categories with the same name (case-insensitive) are skipped
   *   without failing, and active top-level matches can receive new selected
   *   subcategories.
   */
  public addCategoriesFromTemplate(input: {
    tenant_id: string;
    templateName?: string;
    items: Array<{
      name: string;
      description?: string;
      color?: string;
      subcategories?: Array<{
        name: string;
        description?: string;
        color?: string;
      }>;
    }>;
  }): {
    success: boolean;
    createdCount: number;
    skippedCount: number;
    created: ProductCategory[];
    message?: string;
  } {
    const actingUser = this.currentUser;
    if (!canManageCategories(actingUser, input.tenant_id)) {
      return {
        success: false,
        createdCount: 0,
        skippedCount: 0,
        created: [],
        message: 'Only the shop owner or authorized shop administrator can create categories.',
      };
    }

    const created: ProductCategory[] = [];
    let skippedCount = 0;
    let seq = 0;
    const baseTs = Date.now();
    const nowIso = new Date().toISOString();

    for (const item of input.items) {
      const parentName = item.name.trim();
      if (!parentName) continue;

      const existingParent = this.categories.find(
        (c) =>
          c.tenant_id === input.tenant_id &&
          c.name.trim().toLowerCase() === parentName.toLowerCase(),
      );

      let parentCategory: ProductCategory | null = null;

      if (existingParent) {
        skippedCount += 1;
        if (existingParent.is_active && !existingParent.parent_id) {
          parentCategory = existingParent;
        }
      } else {
        seq += 1;
        parentCategory = {
          id: `cat-${baseTs}-${seq}-${Math.random().toString(36).substring(2, 7)}`,
          tenant_id: input.tenant_id,
          name: parentName,
          description: item.description?.trim() || undefined,
          color: item.color || '#F28C28',
          parent_id: null,
          is_active: true,
          created_at: nowIso,
        };
        this.categories.push(parentCategory);
        created.push(parentCategory);
        if (this.supabaseClient) {
          syncCategory(this.supabaseClient, parentCategory);
        }
      }

      if (!parentCategory || !item.subcategories?.length) continue;

      for (const sub of item.subcategories) {
        const subName = sub.name.trim();
        if (!subName) continue;

        const existingSub = this.categories.find(
          (c) =>
            c.tenant_id === input.tenant_id &&
            c.name.trim().toLowerCase() === subName.toLowerCase(),
        );
        if (existingSub) {
          skippedCount += 1;
          continue;
        }

        seq += 1;
        const subCategory: ProductCategory = {
          id: `cat-${baseTs}-${seq}-${Math.random().toString(36).substring(2, 7)}`,
          tenant_id: input.tenant_id,
          name: subName,
          description: sub.description?.trim() || undefined,
          color: sub.color || parentCategory.color || '#F28C28',
          parent_id: parentCategory.id,
          is_active: true,
          created_at: nowIso,
        };
        this.categories.push(subCategory);
        created.push(subCategory);
        if (this.supabaseClient) {
          syncCategory(this.supabaseClient, subCategory);
        }
      }
    }

    if (created.length === 0) {
      return {
        success: false,
        createdCount: 0,
        skippedCount,
        created: [],
        message: 'No new categories were selected to add.',
      };
    }

    this.logAudit(input.tenant_id, 'category.template_apply', 'product_categories', undefined, {
      template: input.templateName || 'custom',
      created_count: created.length,
      skipped_count: skippedCount,
    });
    this.notify();

    return {
      success: true,
      createdCount: created.length,
      skippedCount,
      created,
    };
  }

  /** Rename / edit category details — owner of THAT shop only. */
  public updateCategory(
    categoryId: string,
    updates: Partial<Pick<ProductCategory, 'name' | 'description' | 'color' | 'parent_id'>>
  ): { success: boolean; category?: ProductCategory; message?: string } {
    const category = this.categories.find((c) => c.id === categoryId);
    if (!category) return { success: false, message: 'Category not found.' };

    if (!canManageCategories(this.currentUser, category.tenant_id)) {
      return {
        success: false,
        message: 'Only the shop owner or authorized shop administrator can edit categories.',
      };
    }

    if (updates.name !== undefined) {
      const name = updates.name.trim();
      if (!name) return { success: false, message: 'Category name is required.' };
      const duplicate = this.categories.find(
        (c) =>
          c.id !== categoryId &&
          c.tenant_id === category.tenant_id &&
          c.name.trim().toLowerCase() === name.toLowerCase()
      );
      if (duplicate) {
        return { success: false, message: `A category named "${name}" already exists in this shop.` };
      }
      updates.name = name;
    }

    if (updates.parent_id) {
      if (updates.parent_id === categoryId) {
        return { success: false, message: 'A category cannot be its own parent.' };
      }
      const parent = this.categories.find((c) => c.id === updates.parent_id);
      if (!parent || parent.tenant_id !== category.tenant_id) {
        return { success: false, message: 'Parent category not found in this shop.' };
      }
    }

    Object.assign(category, updates);

    if (this.supabaseClient) {
      // Upsert the whole row rather than a partial update: the mirror maps app
      // ids to UUIDs, so a partial `.eq('id', categoryId)` would target the raw
      // string id and match nothing.
      syncCategory(this.supabaseClient, category);
    }

    this.logAudit(category.tenant_id, 'category.update', 'product_categories', categoryId, updates);
    this.notify();
    return { success: true, category };
  }

  /**
   * Deactivate or reactivate a category.
   * Deactivation NEVER deletes the category, its products, or any historical
   * records — it only prevents assigning NEW products to it.
   */
  public setCategoryActive(
    categoryId: string,
    isActive: boolean
  ): { success: boolean; category?: ProductCategory; message?: string } {
    const category = this.categories.find((c) => c.id === categoryId);
    if (!category) return { success: false, message: 'Category not found.' };

    if (!canManageCategories(this.currentUser, category.tenant_id)) {
      return {
        success: false,
        message: 'Only the shop owner or authorized shop administrator can change category status.',
      };
    }

    // Block deactivating a parent that still has active subcategories
    if (!isActive) {
      const activeChildren = this.categories.filter(
        (c) => c.parent_id === categoryId && c.is_active
      );
      if (activeChildren.length > 0) {
        return {
          success: false,
          message: `Reassign or deactivate ${activeChildren.length} active subcategory(ies) first.`,
        };
      }
    }

    category.is_active = isActive;
    if (!isActive) {
      category.deactivated_at = new Date().toISOString();
      category.deactivated_by = this.currentUser?.id;
    } else {
      delete category.deactivated_at;
      delete category.deactivated_by;
    }

    if (this.supabaseClient) {
      syncCategory(this.supabaseClient, category);
    }

    this.logAudit(category.tenant_id, isActive ? 'category.reactivate' : 'category.deactivate', 'product_categories', categoryId, {
      name: category.name,
      by: this.currentUser?.id,
    });
    this.notify();
    return { success: true, category };
  }

  private logAudit(
    tenantId: string | undefined,
    action: string,
    entity: string,
    entityId: string | undefined,
    details?: Record<string, unknown>
  ): void {
    try {
      const entry = {
        id: `audit-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        tenant_id: tenantId,
        user_id: this.currentUser?.id,
        action,
        entity,
        entity_id: entityId,
        details,
        created_at: new Date().toISOString(),
      };
      // Keep a compact local audit trail
      if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
        const key = 'samtech_pos_audit_log_v1';
        const raw = localStorage.getItem(key);
        const arr = raw ? JSON.parse(raw) : [];
        arr.unshift(entry);
        localStorage.setItem(key, JSON.stringify(arr.slice(0, 500)));
      }
      if (this.supabaseClient) {
        syncAudit(this.supabaseClient, entry);
      }
    } catch (err) {
      console.warn('Audit log write skipped:', err);
    }
  }

  // --- Products ---
  public getProducts(tenantId?: string): Product[] {
    if (!tenantId) return [...this.products];
    return this.products.filter((p) => p.tenant_id === tenantId);
  }

  public getProductByBarcode(barcode: string, tenantId?: string): Product | undefined {
    const clean = barcode.trim();
    return this.products.find(
      (p) => p.barcode === clean && (!tenantId || p.tenant_id === tenantId)
    );
  }

  public addProduct(product: Omit<Product, 'id' | 'created_at'>): Product {
    // Barcode uniqueness (per shop): a duplicate barcode would make checkout
    // scans ambiguous — the same shelf symbol would ring up whichever product
    // the lookup happens to find first. The Add/Edit product screens check
    // this too, but the rule lives here so no code path can mint a duplicate.
    // Blank barcodes are rejected as well: every product must be scannable.
    const cleanBarcode = sanitizeBarcodeInput(product.barcode);
    if (!cleanBarcode) {
      throw new Error('A barcode is required — scan the product barcode or generate one.');
    }
    const conflict = findBarcodeConflict(this.products, cleanBarcode, product.tenant_id);
    if (conflict) {
      throw new Error(
        `Barcode ${cleanBarcode} is already used by “${conflict.name}” in this shop.`
      );
    }
    product = { ...product, barcode: cleanBarcode };

    // Category validation: must exist in this shop and be active
    let categoryName = product.category_name;
    if (product.category_id) {
      const category = this.categories.find((c) => c.id === product.category_id);
      if (!category || category.tenant_id !== product.tenant_id) {
        console.warn('addProduct: category does not belong to this shop; product saved without it.');
        product = { ...product, category_id: undefined };
        categoryName = undefined;
      } else if (!category.is_active) {
        console.warn('addProduct: cannot assign a deactivated category; product saved without it.');
        product = { ...product, category_id: undefined };
        categoryName = undefined;
      } else {
        categoryName = category.name;
      }
    }

    const newProduct: Product = {
      ...product,
      category_name: categoryName,
      // Seed the weighted-average cost with the initial purchase cost
      avg_cost: product.avg_cost ?? product.cost_price,
      id: `prod-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      created_at: new Date().toISOString(),
    };
    this.products.unshift(newProduct);

    // Record the opening stock movement (only when there is actual opening qty)
    let openingMovement: InventoryMovement | undefined;
    if (newProduct.stock_quantity > 0) {
      openingMovement = {
        id: `mov-${Date.now()}`,
        tenant_id: newProduct.tenant_id,
        branch_id: 'branch-main',
        product_id: newProduct.id,
        product_name: newProduct.name,
        type: 'opening_stock',
        quantity: newProduct.stock_quantity,
        unit_cost: effectiveUnitCost(newProduct),
        balance_after: newProduct.stock_quantity,
        reference_type: 'manual',
        reason: 'Opening stock on product creation',
        created_by: this.currentUser?.id,
        created_by_name: this.currentUser?.full_name,
        created_at: new Date().toISOString(),
      };
      this.movements.unshift(openingMovement);
    }

    if (this.supabaseClient) {
      syncProduct(this.supabaseClient, newProduct);
      // Mirror the opening-stock ledger entry alongside the product so the
      // stock book is complete from the very first row.
      if (openingMovement) syncMovement(this.supabaseClient, openingMovement);
    }

    this.notify();
    return newProduct;
  }

  public updateProduct(productId: string, updates: Partial<Product>): boolean {
    const prod = this.products.find((p) => p.id === productId);
    if (!prod) return false;

    // Reassigning the barcode: same uniqueness rule as registration (see
    // addProduct). A barcode is what the till scans — two products sharing
    // one would make checkout ambiguous. Blank barcodes are rejected: every
    // product must stay scannable.
    if (updates.barcode !== undefined) {
      const cleanBarcode = sanitizeBarcodeInput(updates.barcode);
      if (!cleanBarcode) {
        throw new Error('A barcode is required — scan the product barcode or generate one.');
      }
      const conflict = findBarcodeConflict(
        this.products,
        cleanBarcode,
        prod.tenant_id,
        productId
      );
      if (conflict) {
        throw new Error(
          `Barcode ${cleanBarcode} is already used by “${conflict.name}” in this shop.`
        );
      }
      updates = { ...updates, barcode: cleanBarcode };
    }

    // Reassigning categories: target must be an active category of the same shop
    if (updates.category_id) {
      const category = this.categories.find((c) => c.id === updates.category_id);
      if (!category || category.tenant_id !== prod.tenant_id) {
        console.warn('updateProduct: category does not belong to this shop — change rejected.');
        return false;
      }
      if (!category.is_active) {
        console.warn('updateProduct: cannot assign a deactivated category — change rejected.');
        return false;
      }
      updates = { ...updates, category_name: category.name };
    }

    Object.assign(prod, updates);

    if (this.supabaseClient) {
      // Upsert the whole row: a partial `.eq('id', productId)` would target the
      // app's raw string id and match nothing after UUID mapping.
      syncProduct(this.supabaseClient, prod);
    }

    this.notify();
    return true;
  }

  /**
   * Core movement application: updates stock + weighted-average cost and
   * appends an immutable ledger entry. Single source of truth for all stock
   * changes (checkout, receipts, returns, damage, expiry, counts, transfers,
   * reversals) — there is exactly ONE deduction path.
   */
  private applyMovement(input: {
    tenant_id: string;
    branch_id?: string;
    product: Product;
    type: InventoryMovementType;
    /** Magnitude for in/out types; signed value for adjustment/reversal. */
    quantity: number;
    unit_cost?: number;
    reference_id?: string;
    reference_type?: MovementReferenceType;
    reversal_of?: string;
    reason?: string;
    /** Legacy checkout behaviour: clamp stock at zero instead of refusing. */
    clampAtZero?: boolean;
    /** Skip Supabase mirroring (already handled by caller). */
    skipSync?: boolean;
  }): InventoryMovement | null {
    const { product, type } = input;
    const qty = Number(input.quantity) || 0;

    const inTypes = ['opening_stock', 'restock', 'customer_return', 'transfer_in', 'refund'];
    const outTypes = ['sale', 'supplier_return', 'damage', 'expired', 'transfer_out'];

    let delta: number;
    if (inTypes.includes(type)) delta = Math.abs(qty);
    else if (outTypes.includes(type)) delta = -Math.abs(qty);
    else delta = qty; // adjustment / reversal: quantity is already signed

    let newStock = product.stock_quantity + delta;
    if (newStock < 0) {
      if (!input.clampAtZero) return null; // caller reports the error
      newStock = 0;
    }

    // Weighted-average cost only changes on stock-in with a supplied cost
    let newAvgCost = product.avg_cost ?? product.cost_price;
    if (delta > 0 && input.unit_cost !== undefined && input.unit_cost !== null) {
      newAvgCost = weightedAverageOnReceipt(
        product.stock_quantity,
        effectiveUnitCost(product),
        Math.abs(delta),
        input.unit_cost
      );
    }

    product.stock_quantity = newStock;
    product.avg_cost = Math.round(newAvgCost * 10000) / 10000;

    const movement: InventoryMovement = {
      id: `mov-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      tenant_id: input.tenant_id,
      branch_id: input.branch_id || 'branch-main',
      product_id: product.id,
      product_name: product.name,
      type,
      quantity: type === 'adjustment' || type === 'reversal' ? qty : Math.abs(qty),
      unit_cost: input.unit_cost,
      balance_after: newStock,
      reference_id: input.reference_id,
      reference_type: input.reference_type,
      reversal_of: input.reversal_of,
      reason: input.reason,
      created_by: this.currentUser?.id,
      created_by_name: this.currentUser?.full_name,
      created_at: new Date().toISOString(),
    };
    this.movements.unshift(movement);

    if (this.supabaseClient && !input.skipSync) {
      this.syncMovementToSupabase(product, movement);
    }

    this.notify();
    return movement;
  }

  /**
   * Mirror a stock movement and the product's resulting balance.
   *
   * This used to call the `apply_stock_movement` RPC, passing the app's raw
   * string ids into UUID parameters. That could only ever fail on a cast
   * error, fall through to the legacy branch, and then fail again — so stock
   * never reached Supabase. `syncMovement`/`syncProduct` map ids to UUIDs, so
   * the plain mirror is now the one that actually works.
   */
  private syncMovementToSupabase(product: Product, movement: InventoryMovement): void {
    if (!this.supabaseClient) return;
    syncMovement(this.supabaseClient, movement);
    syncProduct(this.supabaseClient, product);
  }

  /**
   * Record a manual stock movement (supplier receipt, damage, expiry,
   * supplier return, transfer, stock-count adjustment). Shop-owner/admin only.
   */
  public recordStockMovement(input: {
    tenant_id: string;
    branch_id?: string;
    product_id: string;
    type: InventoryMovementType;
    /** Magnitude for in/out types; signed value for adjustment. */
    quantity: number;
    unit_cost?: number;
    reason?: string;
    reference_type?: MovementReferenceType;
  }): { success: boolean; movement?: InventoryMovement; message?: string } {
    if (!canAdjustStock(this.currentUser, input.tenant_id)) {
      return { success: false, message: 'Only the shop owner or authorized stock manager can record stock movements.' };
    }

    const product = this.products.find(
      (p) => p.id === input.product_id && p.tenant_id === input.tenant_id
    );
    if (!product) return { success: false, message: 'Product not found in this shop.' };

    const qty = Number(input.quantity);
    if (!Number.isFinite(qty) || qty === 0) {
      return { success: false, message: 'Quantity must be a non-zero number.' };
    }

    const inTypes = ['opening_stock', 'restock', 'customer_return', 'transfer_in', 'refund'];
    const outTypes = ['sale', 'supplier_return', 'damage', 'expired', 'transfer_out'];
    const validType =
      inTypes.includes(input.type) ||
      outTypes.includes(input.type) ||
      input.type === 'adjustment';
    if (!validType) return { success: false, message: 'Unsupported movement type.' };

    if (inTypes.includes(input.type) && qty < 0) {
      return { success: false, message: 'Stock-in quantity must be positive.' };
    }
    if (outTypes.includes(input.type) && qty < 0) {
      return { success: false, message: 'Stock-out quantity must be positive (use Adjustment for signed changes).' };
    }

    const delta =
      input.type === 'adjustment'
        ? qty
        : inTypes.includes(input.type)
        ? Math.abs(qty)
        : -Math.abs(qty);

    if (product.stock_quantity + delta < 0) {
      return {
        success: false,
        message: `Insufficient stock: only ${product.stock_quantity} ${product.unit}(s) available.`,
      };
    }

    const movement = this.applyMovement({
      tenant_id: input.tenant_id,
      branch_id: input.branch_id,
      product,
      type: input.type,
      quantity: qty,
      unit_cost: input.unit_cost,
      reference_type: input.reference_type || 'manual',
      reason: input.reason,
    });

    if (!movement) return { success: false, message: 'Could not record movement.' };

    this.logAudit(input.tenant_id, 'stock.movement', 'inventory_movements', movement.id, {
      product: product.name,
      type: input.type,
      quantity: qty,
      reason: input.reason,
    });

    return { success: true, movement };
  }

  /**
   * Reverse a prior movement by appending a signed reversal entry.
   * History is never overwritten — corrections are append-only.
   */
  public reverseStockMovement(
    movementId: string,
    reason?: string
  ): { success: boolean; movement?: InventoryMovement; message?: string } {
    const original = this.movements.find((m) => m.id === movementId);
    if (!original) return { success: false, message: 'Movement not found.' };

    if (!canAdjustStock(this.currentUser, original.tenant_id)) {
      return { success: false, message: 'Only the shop owner or authorized stock manager can reverse movements.' };
    }

    const alreadyReversed = this.movements.some((m) => m.reversal_of === movementId);
    if (alreadyReversed) {
      return { success: false, message: 'This movement has already been reversed.' };
    }
    if (original.type === 'reversal') {
      return { success: false, message: 'Reversal movements cannot themselves be reversed.' };
    }

    const product = this.products.find((p) => p.id === original.product_id);
    if (!product) return { success: false, message: 'Product no longer exists.' };

    // Signed delta of the original movement, mirrored
    const inTypes = ['opening_stock', 'restock', 'customer_return', 'transfer_in', 'refund'];
    const originalQty = Number(original.quantity) || 0;
    const originalDelta = inTypes.includes(original.type)
      ? Math.abs(originalQty)
      : original.type === 'adjustment'
      ? originalQty
      : -Math.abs(originalQty);

    const movement = this.applyMovement({
      tenant_id: original.tenant_id,
      branch_id: original.branch_id,
      product,
      type: 'reversal',
      quantity: -originalDelta,
      reference_type: 'adjustment',
      reversal_of: movementId,
      reason: reason || `Reversal of ${original.type} movement`,
    });

    if (!movement) {
      return { success: false, message: 'Reversal would make stock negative — blocked.' };
    }

    this.logAudit(original.tenant_id, 'stock.reversal', 'inventory_movements', movement.id, {
      reverses: movementId,
      reason,
    });
    return { success: true, movement };
  }

  /** Legacy simple stock update — routes through the movement ledger. */
  public updateProductStock(productId: string, quantityDelta: number, reason: string): boolean {
    const prod = this.products.find((p) => p.id === productId);
    if (!prod) return false;
    const movement = this.applyMovement({
      tenant_id: prod.tenant_id,
      product: prod,
      type: quantityDelta > 0 ? 'restock' : 'sale',
      quantity: Math.abs(quantityDelta),
      reason,
      reference_type: 'manual',
      clampAtZero: true,
    });
    return movement !== null;
  }

  public deleteProduct(productId: string): boolean {
    const idx = this.products.findIndex((p) => p.id === productId);
    if (idx === -1) return false;
    this.products.splice(idx, 1);

    if (this.supabaseClient) {
      syncProductDelete(this.supabaseClient, productId);
    }

    this.notify();
    return true;
  }

  // --- Inventory Movements ---
  public getInventoryMovements(tenantId?: string): InventoryMovement[] {
    if (!tenantId) return [...this.movements];
    return this.movements.filter((m) => m.tenant_id === tenantId);
  }

  /**
   * RESTRICTED: Stock Book + stock valuation data.
   * Cashiers and users outside the tenant cannot retrieve this through the
   * service layer (enforced here, not merely hidden in the UI).
   */
  public getStockBook(
    tenantId: string,
    options: { from: string; to: string; categoryId?: string; productId?: string }
  ): { success: boolean; data?: StockBookData; message?: string } {
    if (!canViewStockBook(this.currentUser, tenantId)) {
      return {
        success: false,
        message: 'Stock book and valuation reports are restricted to the shop owner or authorized stock manager.',
      };
    }
    const data = buildStockBook({
      products: this.products.filter((p) => p.tenant_id === tenantId && p.is_active),
      movements: this.movements.filter((m) => m.tenant_id === tenantId),
      categories: this.categories.filter((c) => c.tenant_id === tenantId),
      from: options.from,
      to: options.to,
      categoryId: options.categoryId,
      productId: options.productId,
    });
    return { success: true, data };
  }

  // --- Sales ---
  public getSales(tenantId?: string): Sale[] {
    if (!tenantId) return [...this.sales];
    return this.sales.filter((s) => s.tenant_id === tenantId);
  }

  public processSale(saleInput: {
    tenant_id: string;
    branch_id: string;
    register_id?: string;
    cashier_id: string;
    cashier_name: string;
    shop_name: string;
    customer_name?: string;
    payment_method: PaymentMethod;
    payment_details?: Sale['payment_details'];
    items: { productId: string; quantity: number; discountPercent?: number }[];
    notes?: string;
  }): Sale {
    // A till may only ring up a sale while its shift is open. Every drawer
    // control — cash crediting, the Z-report, the sign-out gate — resolves
    // against an open shift, and a sale recorded with none is unaccounted
    // money. The POS disables checkout without one; this is the enforcement
    // point that also covers any other caller.
    const activeShift = this.shifts.find(
      (s) => s.tenant_id === saleInput.tenant_id && s.status === 'open'
    );
    if (!activeShift) {
      throw new Error('No open shift on this till — open a shift before making a sale.');
    }

    let subtotal = 0;
    let totalDiscount = 0;
    let totalCost = 0;
    const saleId = `sale-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    const saleItems: SaleItem[] = saleInput.items
      .map((item, idx) => {
        const product = this.products.find((p) => p.id === item.productId);
        if (!product) return null;

        const lineSubtotal = product.selling_price * item.quantity;
        const discountAmount = item.discountPercent
          ? (lineSubtotal * item.discountPercent) / 100
          : 0;
        const lineTotal = lineSubtotal - discountAmount;
        // COGS uses the weighted-average cost captured at the time of sale —
        // later purchases never rewrite historical sale costs.
        const unitCost = effectiveUnitCost(product);
        const lineCost = unitCost * item.quantity;

        subtotal += lineSubtotal;
        totalDiscount += discountAmount;
        totalCost += lineCost;

        // Deduct inventory stock + append the stock-out ledger entry
        // (ONE integrated path — no second deduction mechanism)
        this.applyMovement({
          tenant_id: saleInput.tenant_id,
          branch_id: saleInput.branch_id,
          product,
          type: 'sale',
          quantity: item.quantity,
          unit_cost: unitCost,
          reference_id: saleId,
          reference_type: 'sale',
          reason: 'POS checkout receipt',
          clampAtZero: true,
          skipSync: true, // synced once below together with the product row
        });

        if (this.supabaseClient) {
          // Whole-row upsert: a partial update keyed on the raw app id would
          // match no row after UUID mapping.
          syncProduct(this.supabaseClient, product);
        }

        const saleItem: SaleItem = {
          id: `item-${Date.now()}-${idx}`,
          sale_id: saleId,
          product_id: product.id,
          product_name: product.name,
          barcode: product.barcode,
          unit_price: product.selling_price,
          cost_price: unitCost,
          quantity: item.quantity,
          discount_amount: discountAmount,
          tax_amount: 0,
          total_amount: lineTotal,
        };

        return saleItem;
      })
      .filter((i): i is SaleItem => i !== null);

    const total = Math.max(0, subtotal - totalDiscount);

    const newSale: Sale = {
      id: saleId,
      invoice_number: `REC-${Date.now().toString().slice(-6)}`,
      tenant_id: saleInput.tenant_id,
      branch_id: saleInput.branch_id,
      register_id: saleInput.register_id || 'reg-01',
      shift_id: activeShift.id,
      shop_name: saleInput.shop_name,
      cashier_id: saleInput.cashier_id,
      cashier_name: saleInput.cashier_name,
      customer_name: saleInput.customer_name,
      subtotal,
      discount_amount: totalDiscount,
      tax_amount: 0,
      total_amount: total,
      cost_amount: totalCost,
      payment_method: saleInput.payment_method,
      payment_details: saleInput.payment_details,
      status: 'completed',
      items: saleItems,
      created_at: new Date().toISOString(),
    };

    this.sales.unshift(newSale);

    // If sale involved physical cash (cash or split with cash_amount), update current shift cash.
    const cashPortion =
      saleInput.payment_method === 'cash'
        ? total
        : saleInput.payment_method === 'split'
        ? Math.max(0, Number(saleInput.payment_details?.cash_amount) || 0)
        : 0;
    if (cashPortion > 0) {
      activeShift.cash_sales += cashPortion;
      activeShift.expected_cash += cashPortion;
    }

    if (this.supabaseClient) {
      syncShift(this.supabaseClient, activeShift);
      syncSale(this.supabaseClient, newSale);
    }

    this.notify();
    return newSale;
  }

  public refundSale(saleId: string, reason?: string): boolean {
    const sale = this.sales.find((s) => s.id === saleId);
    if (!sale || sale.status === 'refunded') return false;

    sale.status = 'refunded';

    // Deduct cash refunds from the physical drawer if the shift is still open
    const cashRefund =
      sale.payment_method === 'cash'
        ? sale.total_amount
        : sale.payment_method === 'split'
        ? Math.max(0, Number(sale.payment_details?.cash_amount) || 0)
        : 0;
    const targetShift = this.shifts.find(
      (s) =>
        s.status === 'open' &&
        (sale.shift_id
          ? s.id === sale.shift_id
          : s.tenant_id === sale.tenant_id && sale.created_at >= s.start_time)
    );
    if (targetShift && cashRefund > 0) {
      targetShift.expected_cash -= cashRefund;
      if (this.supabaseClient) {
        syncShift(this.supabaseClient, targetShift);
      }
    }

    // Restock all items back into sellable inventory (stock-in movements)
    sale.items.forEach((item) => {
      const prod = this.products.find((p) => p.id === item.product_id);
      if (prod) {
        this.applyMovement({
          tenant_id: sale.tenant_id,
          branch_id: sale.branch_id,
          product: prod,
          type: 'refund',
          quantity: item.quantity,
          unit_cost: item.cost_price,
          reference_id: saleId,
          reference_type: 'refund',
          reason: reason || 'Sale refund at till',
          clampAtZero: true,
        });
      }
    });

    if (this.supabaseClient) {
      // Re-sync the whole row rather than a partial `.eq('id', saleId)` update:
      // after UUID mapping the raw app id would match nothing, leaving the
      // mirrored sale still showing 'completed'.
      syncSale(this.supabaseClient, sale);
    }

    this.logAudit(sale.tenant_id, 'sale.refund', 'sales', saleId, { reason });
    this.notify();
    return true;
  }

  // --- Tenants ---
  public getTenants(): Tenant[] {
    return [...this.tenants];
  }

  public addTenant(tenantData: Omit<Tenant, 'id' | 'created_at'>): Tenant {
    const newTenant: Tenant = {
      ...tenantData,
      id: `tenant-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      created_at: new Date().toISOString(),
    };
    this.tenants.push(newTenant);

    const mainBranch: Branch = {
      id: `branch-${Date.now()}`,
      tenant_id: newTenant.id,
      name: `${newTenant.name} Main Branch`,
      code: 'MAIN',
      address: newTenant.address,
      phone: newTenant.phone,
      is_main: true,
      is_active: true,
    };
    this.branches.push(mainBranch);

    if (this.supabaseClient) {
      syncTenant(this.supabaseClient, newTenant);
      // Queued after the tenant, which the sync layer orders ahead of it —
      // `branches.tenant_id` is a foreign key.
      syncBranch(this.supabaseClient, mainBranch);
    }

    this.notify();
    return newTenant;
  }

  public toggleTenantStatus(tenantId: string): boolean {
    const t = this.tenants.find((item) => item.id === tenantId);
    if (!t) return false;
    t.is_active = !t.is_active;
    if (this.supabaseClient) {
      syncTenantStatus(this.supabaseClient, tenantId, { is_active: t.is_active });
    }
    this.notify();
    return true;
  }

  public async deleteTenant(tenantId: string): Promise<boolean> {
    const t = this.tenants.find((item) => item.id === tenantId);
    if (!t) return false;
    const canonicalTenantId = toUuid(tenantId);

    if (this.supabaseClient) {
      let rpcErrorMsg: string | null = null;
      try {
        const { error } = await this.supabaseClient
          .rpc('delete_tenant', { p_tenant_id: canonicalTenantId });
        if (error) {
          console.error('deleteTenant failed:', error.code, error.message, error.details, error.hint);
          rpcErrorMsg = error.message || JSON.stringify(error);
        }
      } catch (err) {
        console.error('deleteTenant failed:', err);
        rpcErrorMsg = err instanceof Error ? err.message : String(err);
      }

      if (rpcErrorMsg) {
        // Attempt server-role cleanup fallback if the remote delete_tenant RPC
        // has not yet been updated with migration 20261207000001_fix_delete_tenant_rpc.sql.
        let fallbackSucceeded = false;
        try {
          const token = await this.getAuthAccessToken();
          if (token) {
            const res = await fetch('/api/admin/delete-tenant', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ tenantId: canonicalTenantId }),
            });
            if (res.ok) {
              fallbackSucceeded = true;
            }
          }
        } catch {
          // Preserve primary RPC error below
        }

        if (!fallbackSucceeded) {
          (window as { __lastDeleteError?: string }).__lastDeleteError = rpcErrorMsg;
          return false;
        }
      }
    }

    const belongsToDeleted = (id?: string) =>
      id === tenantId || (id ? toUuid(id) === canonicalTenantId : false);

    this.tenants = this.tenants.filter((item) => !belongsToDeleted(item.id));
    this.branches = this.branches.filter((item) => !belongsToDeleted(item.tenant_id));
    this.users = this.users.filter((item) => !belongsToDeleted(item.tenant_id));
    this.products = this.products.filter((item) => !belongsToDeleted(item.tenant_id));
    this.sales = this.sales.filter((item) => !belongsToDeleted(item.tenant_id));
    this.customers = this.customers.filter((item) => !belongsToDeleted(item.tenant_id));
    this.expenses = this.expenses.filter((item) => !belongsToDeleted(item.tenant_id));
    this.shifts = this.shifts.filter((item) => !belongsToDeleted(item.tenant_id));
    this.cashMovements = this.cashMovements.filter((item) => !belongsToDeleted(item.tenant_id));
    this.categories = this.categories.filter((item) => !belongsToDeleted(item.tenant_id));
    this.movements = this.movements.filter((item) => !belongsToDeleted(item.tenant_id));
    this.parkedCarts = this.parkedCarts.filter((item) => !belongsToDeleted(item.tenant_id));
    this.notify();
    return true;
  }

  public updateTenantSubscription(
    tenantId: string,
    status: 'active' | 'trial' | 'past_due' | 'suspended'
  ): boolean {
    const t = this.tenants.find((item) => item.id === tenantId);
    if (!t) return false;
    t.subscription_status = status;
    if (this.supabaseClient) {
      syncTenantStatus(this.supabaseClient, tenantId, { subscription_status: status });
    }
    this.notify();
    return true;
  }

  /**
   * Save the fields of **Supermarket Store Settings**: the legal name, the
   * address and phone printed on receipts, the receipt footer note, and the
   * shop's profile photo.
   *
   * Two writes happen on purpose. The mirror row is patched and notified first,
   * so this device renders the new profile immediately (and the draft stays
   * offline-capable), and the same columns are then pushed to `tenants`. That
   * table is in the realtime publication (20261030000002) and every session
   * subscribes to it, so the UPDATE folds into every open till through
   * `handleRealtimeTenant` — an owner's save reaches cashiers without a reload,
   * which is the whole point of the settings page being described as "live on
   * cashier tills". The photo travels in that same row, which is what carries
   * it on to the customer display (App.tsx publishes it over the
   * BroadcastChannel the popup window listens on).
   *
   * A partial `.update(patch)` is used rather than a full-row upsert: this is
   * an edit of a row that already exists, and client INSERT on `tenants` is
   * deliberately not granted (20261029000001 §8).
   */
  public updateStoreProfile(
    tenantId: string,
    profile: {
      name: string;
      address: string;
      phone: string;
      receipt_footer: string;
      logo_url: string;
    }
  ): { ok: boolean; message: string } {
    if (!canManageStoreProfile(this.currentUser, tenantId)) {
      return { ok: false, message: 'Only this shop’s owner can change the store profile.' };
    }
    const tenant = this.tenants.find((item) => item.id === tenantId);
    if (!tenant) {
      return { ok: false, message: 'This shop is not loaded on this device yet. Reload and retry.' };
    }

    const name = profile.name.trim();
    if (!name) {
      return { ok: false, message: 'Enter the store legal name that appears on receipts.' };
    }
    if (
      name.length > 120 ||
      profile.address.length > 240 ||
      profile.phone.length > 40 ||
      profile.receipt_footer.length > 300
    ) {
      return {
        ok: false,
        message: 'One of the store profile fields is too long. Shorten it and retry.',
      };
    }
    // Photos are compressed to a small JPEG before they get here (src/lib/image.ts),
    // so this only fires on a file that somehow skipped that step — worth
    // saying plainly rather than letting a huge row crawl through sync.
    if (profile.logo_url.length > 400_000) {
      return {
        ok: false,
        message: 'That photo is too large to sync. Choose a smaller image and retry.',
      };
    }

    const trimmed = {
      name,
      address: profile.address.trim(),
      phone: profile.phone.trim(),
      receipt_footer: profile.receipt_footer.trim(),
    };
    // The mirror keeps `undefined` for "no photo" (the optional field's own
    // shape); the database column takes NULL for exactly the same thing.
    Object.assign(tenant, { ...trimmed, logo_url: profile.logo_url || undefined });

    if (this.supabaseClient) {
      syncTenantStatus(this.supabaseClient, tenantId, {
        ...trimmed,
        logo_url: profile.logo_url || null,
      });
    }
    this.notify();
    return {
      ok: true,
      message: 'Store profile saved. Open tills and the customer display update live.',
    };
  }

  // --- Shifts ---
  public getActiveShift(tenantId: string): CashRegisterShift | undefined {
    return this.shifts.find((s) => s.tenant_id === tenantId && s.status === 'open');
  }

  public openShift(
    tenantId: string,
    branchId: string,
    cashierId: string,
    cashierName: string,
    openingCash: number
  ): CashRegisterShift {
    const newShift: CashRegisterShift = {
      id: `shift-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      tenant_id: tenantId,
      branch_id: branchId,
      register_id: 'reg-01',
      cashier_id: cashierId,
      cashier_name: cashierName,
      opening_cash: openingCash,
      expected_cash: openingCash,
      cash_sales: 0,
      start_time: new Date().toISOString(),
      status: 'open',
    };
    this.shifts.unshift(newShift);
    if (this.supabaseClient) {
      syncShift(this.supabaseClient, newShift);
    }
    this.notify();
    return newShift;
  }

  public closeShift(
    shiftId: string,
    actualCash: number,
    notes?: string
  ): CashRegisterShift | undefined {
    const shift = this.shifts.find((s) => s.id === shiftId);
    if (!shift) return undefined;

    shift.end_time = new Date().toISOString();
    shift.status = 'closed';
    shift.closing_cash = actualCash;
    shift.notes = notes;

    if (this.supabaseClient) {
      syncShift(this.supabaseClient, shift);
    }

    this.notify();
    return shift;
  }

  // --- Parked Carts ---
  public getParkedCarts(tenantId: string): ParkedCart[] {
    return this.parkedCarts.filter((c) => c.tenant_id === tenantId);
  }

  public parkCart(
    tenantId: string,
    items: CartItem[],
    totalAmount: number,
    customerName?: string,
    notes?: string
  ): ParkedCart {
    const newParked: ParkedCart = {
      id: `park-${Date.now()}`,
      tenant_id: tenantId,
      customer_name: customerName,
      notes,
      items: [...items],
      total_amount: totalAmount,
      created_at: new Date().toISOString(),
    };
    this.parkedCarts.unshift(newParked);
    this.notify();
    return newParked;
  }

  public deleteParkedCart(parkedCartId: string): void {
    this.parkedCarts = this.parkedCarts.filter((c) => c.id !== parkedCartId);
    this.notify();
  }

  // --- Cash Movements ---
  public getCashMovements(filterId?: string): CashMovement[] {
    if (!filterId) return [...this.cashMovements];
    return this.cashMovements.filter(
      (m) => m.shift_id === filterId || m.tenant_id === filterId
    );
  }

  public recordCashMovement(
    tenantId: string,
    shiftId: string,
    type: 'cash_in' | 'cash_out',
    amount: number,
    reason: string
  ): CashMovement {
    const newMovement: CashMovement = {
      id: `cm-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      tenant_id: tenantId,
      shift_id: shiftId,
      type,
      amount,
      reason,
      created_at: new Date().toISOString(),
    };
    this.cashMovements.unshift(newMovement);

    // Update active shift expected cash
    const activeShift = this.shifts.find((s) => s.id === shiftId);
    if (activeShift) {
      if (type === 'cash_in') {
        activeShift.expected_cash += amount;
      } else {
        activeShift.expected_cash -= amount;
      }
      if (this.supabaseClient) {
        syncShift(this.supabaseClient, activeShift);
      }
    }

    if (this.supabaseClient) {
      syncCashMovement(this.supabaseClient, newMovement);
    }

    this.notify();
    return newMovement;
  }

  // --- Customers ---
  public getCustomers(tenantId?: string): Customer[] {
    if (!tenantId) return [...this.customers];
    return this.customers.filter((c) => c.tenant_id === tenantId);
  }

  public addCustomer(cust: {
    tenant_id: string;
    name: string;
    phone: string;
    email?: string;
    loyalty_points?: number;
    total_spent?: number;
  }): Customer {
    const newCust: Customer = {
      ...cust,
      id: `cust-${Date.now()}`,
      loyalty_points: cust.loyalty_points || 0,
      total_spent: cust.total_spent || 0,
      created_at: new Date().toISOString(),
    };
    this.customers.unshift(newCust);
    if (this.supabaseClient) {
      syncCustomer(this.supabaseClient, newCust);
    }
    this.notify();
    return newCust;
  }

  // --- Expenses ---
  public getExpenses(tenantId?: string): Expense[] {
    const list = tenantId
      ? this.expenses.filter((e) => e.tenant_id === tenantId)
      : [...this.expenses];
    return list.slice().sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  }

  public async refreshExpenses(tenantId: string): Promise<void> {
    if (typeof window === 'undefined' || typeof fetch !== 'function' || !tenantId) return;
    const token = await this.getAuthAccessToken();
    if (!token) return;
    try {
      const res = await fetch(
        `/api/pos/expenses/list?tenantId=${encodeURIComponent(toUuid(tenantId))}`,
        {
          method: 'GET',
          credentials: 'include',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Requested-With': 'SamTill-POS',
          },
        },
      );
      if (!res.ok) return;
      const body = (await res.json()) as { expenses?: Record<string, unknown>[] };
      if (!Array.isArray(body.expenses)) return;
      let changed = false;
      for (const raw of body.expenses) {
        const adopted = adoptExpense({ ...raw, tenant_id: tenantId });
        if (!adopted.id) continue;
        const idx = this.expenses.findIndex(
          (item) => item.id === adopted.id || toUuid(item.id) === toUuid(adopted.id),
        );
        if (idx !== -1) {
          const prev = this.expenses[idx];
          if (
            (adopted.receipt_image_url && prev.receipt_image_url !== adopted.receipt_image_url) ||
            (adopted.recorded_by_name && prev.recorded_by_name !== adopted.recorded_by_name)
          ) {
            this.expenses[idx] = {
              ...prev,
              receipt_image_url: adopted.receipt_image_url ?? prev.receipt_image_url,
              recorded_by_name: adopted.recorded_by_name ?? prev.recorded_by_name,
            };
            changed = true;
          }
        } else {
          bindMirrorId(adopted.id);
          this.expenses.unshift(adopted);
          changed = true;
        }
      }
      if (changed) {
        this.notify();
      }
    } catch {
      // Non-fatal: keep existing mirror state
    }
  }

  public addExpense(exp: Omit<Expense, 'id' | 'created_at'>): Expense {
    const newExp: Expense = {
      ...exp,
      payment_method: exp.payment_method || 'cash',
      id: `exp-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      created_at: new Date().toISOString(),
    };
    this.expenses.unshift(newExp);
    if (newExp.shift_id && newExp.payment_method === 'cash') {
      const targetShift = this.shifts.find((s) => s.id === newExp.shift_id && s.status === 'open');
      if (targetShift) {
        targetShift.expected_cash -= newExp.amount;
        if (this.supabaseClient) {
          syncShift(this.supabaseClient, targetShift);
        }
      }
    }
    if (this.supabaseClient) {
      syncExpense(this.supabaseClient, newExp);
    }
    this.notify();
    return newExp;
  }

  // --- Subscription Plans ---
  public getPlans(): SubscriptionPlan[] {
    return [...this.plans];
  }

  // --- Users & Staff ---
  public getUsers(tenantId?: string): UserAccount[] {
    if (!tenantId) return [...this.users];
    return this.users.filter((u) => u.tenant_id === tenantId);
  }

  /**
   * Create the Auth login and database membership before adding the local
   * roster row. Without Supabase, retain the device-local account flow.
   */
  public provisionStaffLogin(params: {
    tenantId: string;
    fullName: string;
    email: string;
    phone: string;
    password: string;
    role: 'cashier' | 'shop_owner';
  }): Promise<StaffProvisionResult | { ok: true; userId?: string }> {
    if (!this.supabaseClient) return Promise.resolve({ ok: true });
    return provisionStaffWithSupabase(this.supabaseClient, params);
  }

  public addUser(
    user: Omit<UserAccount, 'id' | 'created_at'> & { id?: string }
  ): UserAccount {
    // A privileged role may only be minted by an authenticated super admin.
    // Client-supplied roles are not trusted: if a non-super-admin session (or a
    // tampered client) asks to create a `super_admin`, the role is coerced down
    // to `shop_owner`. This is the only place a super admin can be created in
    // the app, and the Super Admin Dashboard runs under a super-admin session,
    // so that flow keeps working while self-escalation is closed.
    const wantsPrivileged = user.role === 'super_admin';
    const mayGrantPrivileged = this.currentUser?.role === 'super_admin';
    const role: UserRole = wantsPrivileged && !mayGrantPrivileged ? 'shop_owner' : user.role;

    const newUser: UserAccount = {
      ...user,
      role,
      // Random suffix: two staff saved inside the same millisecond would
      // otherwise share an id, and Delete/Disable would hit the wrong row.
      id: user.id ?? `user-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      created_at: new Date().toISOString(),
    };
    if (user.id) {
      const existing = this.users.find((candidate) => candidate.id === user.id);
      if (existing) {
        Object.assign(existing, newUser, { created_at: existing.created_at });
        if (this.currentUser?.id === existing.id) this.setCurrentUser(existing);
        else this.notify();
        return existing;
      }
    }
    this.users.unshift(newUser);
    if (this.supabaseClient) {
      syncUser(this.supabaseClient, newUser);
    }
    this.notify();
    return newUser;
  }

  public toggleUserStatus(userId: string): boolean {
    const u = this.users.find((user) => user.id === userId);
    if (!u) return false;

    // A super admin is platform infrastructure, not shop staff. Only another
    // super admin may deactivate one — otherwise a shop owner (whose session
    // can still hold a super-admin row via the shared local store) could flip
    // the platform administrator off and lock everyone out. This mirrors the
    // refusal deleteUser already makes, so both staff actions agree.
    if (u.role === 'super_admin' && this.currentUser?.role !== 'super_admin') {
      console.warn('Refusing to deactivate a super admin from a non-super-admin session.');
      return false;
    }

    u.is_active = !u.is_active;
    if (this.supabaseClient) {
      // Whole-row upsert: the account may never have landed (created before
      // this fix), and an UPDATE against the raw app id would match no row.
      syncUser(this.supabaseClient, u);
    }
    this.notify();
    return true;
  }

  /**
   * Remove a staff account outright, mirroring the delete so every other open
   * session drops it in real time.
   *
   * Two refusals, both of which would otherwise strand the shop:
   *  - the account you are signed in as (nobody left to manage staff), and
   *  - a super admin, which is global infrastructure rather than shop staff.
   *
   * History is untouched: sales and movements store the operator's *name*, so
   * receipts printed before the deletion still read correctly.
   */
  public deleteUser(userId: string): boolean {
    const target = this.users.find((u) => u.id === userId);
    if (!target) return false;

    if (this.currentUser && this.currentUser.id === userId) {
      console.warn('Refusing to delete the account that is currently signed in.');
      return false;
    }
    if (target.role === 'super_admin') {
      console.warn('Refusing to delete a super admin account.');
      return false;
    }

    this.users.splice(this.users.indexOf(target), 1);

    if (this.supabaseClient) {
      syncUserDelete(this.supabaseClient, userId);
    }

    this.notify();
    return true;
  }

  // --- Authentication & Session Management ---
  public getCurrentUser(): UserAccount | null {
    return this.currentUser;
  }

  public setCurrentUser(user: UserAccount | null): void {
    this.currentUser = user;
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      if (user) {
        localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(user));
      } else {
        localStorage.removeItem(STORAGE_KEY_SESSION);
      }
    }
    this.syncExpenseBroadcastChannel();
    this.notify();
  }

  /**
   * Sign a user in and start their session.
   *
   * The method now has two mutually exclusive paths, decided by whether a
   * Supabase client is configured:
   *
   *  ONLINE (a Supabase client exists). Supabase Auth is the ONLY credential
   *  check. The password is sent to `auth.signInWithPassword` and is never
   *  compared, stored, or mirrored by this app. The application identity is
   *  then resolved from `auth.uid()` (profiles + memberships + roster), so the
   *  role shown and the shop opened are whatever the server authorises — never
   *  something the client asserts. Sign-in requires the account's EMAIL,
   *  because Supabase Auth identifies users by email; a phone or staff name is
   *  refused here with a clear message (those remain a device-local convenience
   *  on an offline till). A NEW sign-in therefore needs the network — you
   *  cannot verify a password offline. A user who already signed in keeps their
   *  persisted session and keeps selling through an outage without re-prompting.
   *
   *  DEVICE-LOCAL (no Supabase client). This is the offline / not-yet-connected
   *  mode and the test harness. It matches an identifier the device already
   *  holds and compares against the locally stored credential. It is a real
   *  fallback, not a security boundary: it only ever grants access to data that
   *  is already on this device, and it is the path that keeps a pure-offline
   *  shop working. Once a client is configured, this path is unreachable.
   */
  public async login(
    identifier: string,
    password?: string
  ): Promise<{ success: boolean; user?: UserAccount; message?: string }> {
    await this.ensureRuntimeConfig(8000, true);

    // ---- ONLINE PATH: Supabase Auth is authoritative ----
    if (this.supabaseClient) {
      const client = this.supabaseClient;
      const email = identifier.trim();

      // Supabase Auth signs in by email. A phone or staff-name identifier
      // cannot be resolved to an Auth user without a pre-authentication lookup,
      // which the RLS lockdown deliberately denies (and which would be an
      // account-enumeration surface). So online sign-in asks for the email.
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return {
          success: false,
          message:
            'Online sign-in uses your registered email address. Enter the email your shop owner invited.',
        };
      }

      let signedIn = await signInWithSupabase(client, email, password ?? '');
      if (!signedIn.ok && signedIn.isNetworkError) {
        const previousUrl = this.config.url;
        const switched = await this.ensureRuntimeConfig(8000, true, true);
        if (switched && this.supabaseClient && this.config.url !== previousUrl) {
          signedIn = await signInWithSupabase(this.supabaseClient, email, password ?? '');
        }
      }
      if (!signedIn.ok) {
        if (signedIn.isNetworkError) {
          let hostHint = '';
          try {
            if (this.config.url) hostHint = ` (${new URL(this.config.url).host})`;
          } catch {
            // Ignore malformed URL
          }
          return {
            success: false,
            message: `Could not reach the sign-in service${hostHint}. Check your internet connection, DNS/VPN, or verify VITE_SUPABASE_URL and try again.`,
          };
        }
        return { success: false, message: signedIn.message };
      }
      const activeClient = this.supabaseClient ?? client;

      // Resolve the application user from auth.uid(): authoritative role from
      // profiles, active-tenant proof from memberships, app fields + is_active
      // from the roster. A missing/inactive/unprovisioned identity is refused.
      let resolved = await resolveAuthUser(activeClient, signedIn.user);
      if (!resolved.ok && (resolved.code === 'no_membership' || resolved.code === 'no_profile')) {
        // Post-email-confirmation completion. A shop owner who signed up (which
        // stored their shop details in the Auth metadata) but could not run the
        // provisioning RPC during signUp — because confirmation was required and
        // no session existed yet — arrives here on their FIRST confirmed sign-in
        // with a profile but no shop. Finish it now via the trusted RPC. The RPC
        // is idempotent (returns the existing tenant if one is already owned) and
        // pins the role to shop_owner, so this can never mint a super admin.
        const meta = signedIn.user.user_metadata;
        const shopName = typeof meta?.shop_name === 'string' ? meta.shop_name : '';
        if (shopName) {
          const rawMetaPhone = typeof meta?.phone === 'string' ? meta.phone.trim() : '';
          const phoneCheck = rawMetaPhone ? normalizeGhanaPhone(rawMetaPhone) : null;
          const provisioned = await ensureOwnerShop(activeClient, {
            shopName,
            shopAddress: typeof meta?.shop_address === 'string' ? meta.shop_address : undefined,
            fullName: typeof meta?.full_name === 'string' ? meta.full_name : signedIn.user.email ?? '',
            phone: phoneCheck?.ok ? phoneCheck.e164 : rawMetaPhone,
          });
          if (provisioned.ok) {
            resolved = await resolveAuthUser(activeClient, signedIn.user);
          }
        }
      }
      if (!resolved.ok) {
        return { success: false, message: resolved.message };
      }
      const user = resolved.user;

      // Register ids before adopting the shop so realtime events resolve here,
      // then pull the shop + catalogue onto a till that has never seen them —
      // now scoped by the caller's own RLS session, not an anonymous key.
      await this.adoptRemoteFor(user);

      const existing = this.users.find((u) => u.id === user.id);
      if (existing) {
        Object.assign(existing, user);
        this.setCurrentUser(existing);
        return { success: true, user: existing };
      }
      this.users.unshift(user);
      this.setCurrentUser(user);
      return { success: true, user };
    }

    // ---- DEVICE-LOCAL PATH: offline / no Supabase configured ----
    const cleanId = identifier.trim().toLowerCase();
    const matches = (u: UserAccount) =>
      u.email.toLowerCase() === cleanId ||
      u.phone.replace(/[\s+-]/g, '') === cleanId.replace(/[\s+-]/g, '') ||
      u.full_name.toLowerCase() === cleanId;

    const user: UserAccount | undefined = this.users.find(matches);

    if (!user) {
      if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        if (this.lastRuntimeConfigError) {
          return {
            success: false,
            message: `Could not reach the online authentication service (${this.lastRuntimeConfigError}). Refresh the page or check your internet connection and try again.`,
          };
        }
        if (this.runtimeConfigConfigured === false && this.users.length === 0 && /@/.test(identifier)) {
          return {
            success: false,
            message:
              'No local account found on this device and online Supabase authentication is not configured on the server yet.',
          };
        }
      }
      return { success: false, message: 'Account not found. Please verify your email or register.' };
    }

    if (!user.is_active) {
      return { success: false, message: 'This account has been deactivated. Please contact your administrator.' };
    }

    // A stored sign-in credential is required. An account WITHOUT one cannot
    // be authenticated by password — previously `if (user.password && …)`
    // short-circuited and let anyone in just by knowing the email, so a row
    // synced without a password was an open door. We now refuse instead.
    //
    // This local compare exists ONLY for the device-local path above. It is not
    // a replacement for real hashing: when a Supabase client is configured this
    // branch is unreachable and password verification happens server-side in
    // Supabase Auth (see docs/SECURITY.md).
    if (!user.password) {
      return {
        success: false,
        message: 'This account has no sign-in credential yet. Ask your shop owner to re-issue access.',
      };
    }
    if (!password || password !== user.password) {
      return { success: false, message: 'Incorrect password. Please verify and try again.' };
    }

    this.setCurrentUser(user);
    return { success: true, user };
  }

  /**
   * Generate a random 5-digit cashier PIN that does not collide with any
   * existing cashier PIN hash on this shop/device.
   */
  public async generateUniqueCashierPin(
    tenantId?: string,
    excludeUserId?: string
  ): Promise<string> {
    const candidates = this.users.filter(
      (u) =>
        u.role === 'cashier' &&
        u.id !== excludeUserId &&
        (!tenantId || !u.tenant_id || u.tenant_id === tenantId) &&
        Boolean(u.pin_hash)
    );
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const pin = generateCashierPin();
      let collision = false;
      for (const other of candidates) {
        if (await verifyPin(pin, other.pin_hash)) {
          collision = true;
          break;
        }
      }
      if (!collision) return pin;
    }
    return generateCashierPin();
  }

  /**
   * Assign or reset a cashier's 5-digit POS login PIN.
   *
   * Security rules:
   *  - Only applies to accounts with `role === 'cashier'`.
   *  - Only a shop owner (for their own shop) or super admin may assign a PIN.
   *  - Must be unique within the shop so PIN-only login identifies one cashier.
   *  - Plaintext PIN is never stored or mirrored; locally we keep a salted
   *    PBKDF2-SHA256 hash (`pin_hash`) for offline outages, and online we store
   *    a bcrypt hash in `public.cashier_pins` via `set_cashier_pin`.
   */
  public async setCashierPin(
    userId: string,
    pin: string
  ): Promise<{ ok: boolean; message?: string; syncedRemote?: boolean }> {
    const cleanPin = pin.trim();
    if (!isValidCashierPin(cleanPin)) {
      return { ok: false, message: 'Cashier PIN must be an exact 5-digit number.' };
    }

    const user = this.users.find((u) => u.id === userId);
    if (!user) {
      return { ok: false, message: 'Cashier account not found.' };
    }
    if (user.role !== 'cashier') {
      return { ok: false, message: 'A till PIN code can only be assigned to cashier accounts.' };
    }
    if (
      this.currentUser &&
      this.currentUser.role !== 'super_admin' &&
      (this.currentUser.role !== 'shop_owner' ||
        (user.tenant_id && this.currentUser.tenant_id !== user.tenant_id))
    ) {
      return { ok: false, message: 'Only the shop owner can set or reset a cashier PIN.' };
    }

    // Reject duplicate PINs across cashiers in the same shop so PIN-only
    // detection never collides between two cashiers.
    const peers = this.users.filter(
      (u) =>
        u.role === 'cashier' &&
        u.id !== user.id &&
        (!user.tenant_id || !u.tenant_id || u.tenant_id === user.tenant_id) &&
        Boolean(u.pin_hash)
    );
    for (const peer of peers) {
      if (await verifyPin(cleanPin, peer.pin_hash)) {
        return {
          ok: false,
          message: 'Another cashier already uses this 5-digit PIN. Generate a unique PIN.',
        };
      }
    }

    const localHash = await hashPin(cleanPin);
    user.pin_hash = localHash;
    delete user.pin;
    user.pin_failed_count = 0;
    user.pin_locked_until = undefined;
    this.pinLookupFailedCount = 0;
    this.pinLookupLockedUntil = undefined;
    this.saveState();
    this.notify();

    if (this.supabaseClient && user.tenant_id) {
      const remote = await setCashierPinWithSupabase(
        this.supabaseClient as SupabaseAuthClient,
        {
          tenantId: toUuid(user.tenant_id),
          userId: toUuid(user.id),
          pin: cleanPin,
        }
      );
      if (!remote.ok && !remote.retryLater) {
        return { ok: false, message: remote.message };
      }
      return { ok: true, syncedRemote: remote.ok };
    }

    return { ok: true, syncedRemote: false };
  }

  /**
   * Sign a cashier into the Cashier POS interface using their unique 5-digit PIN.
   *
   * Call with `(pin)` to automatically detect the cashier from their unique
   * 5-digit PIN, or `(cashierId, pin)` when verifying a specific cashier id.
   * Strictly restricted to `role === 'cashier'` accounts — owners and super
   * admins must authenticate with email and password.
   */
  public async loginWithPin(
    pinOrCashierId: string,
    maybePin?: string
  ): Promise<{ success: boolean; user?: UserAccount; message?: string }> {
    await this.ensureRuntimeConfig(2000);

    if (maybePin === undefined) {
      return this.loginWithPinByCode(pinOrCashierId);
    }

    const cashierId = pinOrCashierId;
    const cleanPin = maybePin.trim();
    if (!isValidCashierPin(cleanPin)) {
      return { success: false, message: 'Enter your 5-digit cashier PIN.' };
    }

    const user = this.users.find((u) => u.id === cashierId);
    if (!user) {
      return { success: false, message: 'Cashier account not found on this till.' };
    }
    if (user.role !== 'cashier') {
      return {
        success: false,
        message: 'PIN login is for cashiers only. Shop owners and admins must sign in with email and password.',
      };
    }
    if (!user.is_active) {
      return {
        success: false,
        message: 'This cashier account has been deactivated. Please contact your shop owner.',
      };
    }

    if (this.supabaseClient && user.tenant_id) {
      const remote = await verifyCashierPinWithSupabase(
        this.supabaseClient as SupabaseAuthClient,
        {
          tenantId: toUuid(user.tenant_id),
          userId: toUuid(user.id),
          pin: cleanPin,
        }
      );

      if (remote.status === 'ok') {
        return this.completeRemotePinSignIn(remote.user, cleanPin, user);
      }

      if (remote.status === 'invalid' || remote.status === 'locked' || remote.status === 'inactive') {
        return { success: false, message: remote.message };
      }
      // 'no_pin' | 'no_user' | 'unavailable' -> fall through to device-local hash.
    }

    const lock = lockoutState(user.pin_failed_count ?? 0, user.pin_locked_until);
    if (lock.locked) {
      return { success: false, message: lockoutMessage(lock.remainingMs) };
    }

    if (!user.pin_hash) {
      return {
        success: false,
        message:
          'No cashier PIN is set on this device yet. Connect to the internet or ask your shop owner to generate a 5-digit PIN.',
      };
    }

    const matched = await verifyPin(cleanPin, user.pin_hash);
    if (!matched) {
      const priorExpired = Boolean(user.pin_locked_until);
      const nextFailed = (priorExpired ? 0 : user.pin_failed_count ?? 0) + 1;
      if (nextFailed >= PIN_MAX_ATTEMPTS) {
        user.pin_failed_count = nextFailed;
        user.pin_locked_until = new Date(Date.now() + PIN_LOCKOUT_MS).toISOString();
        this.saveState();
        this.notify();
        return { success: false, message: lockoutMessage(PIN_LOCKOUT_MS) };
      }
      user.pin_failed_count = nextFailed;
      user.pin_locked_until = undefined;
      this.saveState();
      this.notify();
      return { success: false, message: attemptsLeftMessage(PIN_MAX_ATTEMPTS - nextFailed) };
    }

    user.pin_failed_count = 0;
    user.pin_locked_until = undefined;
    this.pinLookupFailedCount = 0;
    this.pinLookupLockedUntil = undefined;
    this.setCurrentUser(user);
    void this.mintTillSessionInBackground(user.tenant_id, cleanPin);
    return { success: true, user };
  }

  private async completeRemotePinSignIn(
    remoteUser: UserAccount,
    cleanPin: string,
    existingLocal?: UserAccount
  ): Promise<{ success: boolean; user: UserAccount }> {
    const target =
      existingLocal ??
      this.users.find((u) => u.id === remoteUser.id || toUuid(u.id) === toUuid(remoteUser.id));

    if (target) {
      target.full_name = remoteUser.full_name || target.full_name;
      target.shop_name = remoteUser.shop_name || target.shop_name;
      target.is_active = remoteUser.is_active;
      target.pin_failed_count = 0;
      target.pin_locked_until = undefined;
      this.pinLookupFailedCount = 0;
      this.pinLookupLockedUntil = undefined;
      // Open Cashier POS immediately; cache device PBKDF2 hash & missing catalogue in the background.
      this.setCurrentUser(target);
      void this.mintTillSessionInBackground(target.tenant_id, cleanPin);
      if (!target.pin_hash) {
        void hashPin(cleanPin)
          .then((hashed) => {
            target.pin_hash = hashed;
            this.saveState();
          })
          .catch(() => undefined);
      }
      if (target.tenant_id && !this.products.some((p) => p.tenant_id === target.tenant_id)) {
        void this.adoptRemoteFor(target);
      }
      return { success: true, user: target };
    }

    const adopted: UserAccount = {
      ...remoteUser,
      role: 'cashier',
      pin_failed_count: 0,
    };
    this.users.unshift(adopted);
    this.pinLookupFailedCount = 0;
    this.pinLookupLockedUntil = undefined;
    this.setCurrentUser(adopted);
    void this.mintTillSessionInBackground(adopted.tenant_id, cleanPin);
    void hashPin(cleanPin)
      .then((hashed) => {
        adopted.pin_hash = hashed;
        this.saveState();
      })
      .catch(() => undefined);
    if (adopted.tenant_id && !this.products.some((p) => p.tenant_id === adopted.tenant_id)) {
      void this.adoptRemoteFor(adopted);
    }
    return { success: true, user: adopted };
  }

  private async loginWithPinByCode(
    rawPin: string
  ): Promise<{ success: boolean; user?: UserAccount; message?: string }> {
    const cleanPin = rawPin.trim();
    if (!isValidCashierPin(cleanPin)) {
      return { success: false, message: 'Enter your 5-digit cashier PIN.' };
    }

    const globalLock = lockoutState(this.pinLookupFailedCount, this.pinLookupLockedUntil);
    if (globalLock.locked) {
      return { success: false, message: lockoutMessage(globalLock.remainingMs) };
    }

    const cashiers = this.users.filter((u) => u.role === 'cashier');

    // Online path: detect and verify the cashier on the backend in parallel across
    // known shops with a short timeout so slow networks fall back swiftly to local hashes.
    if (this.supabaseClient) {
      const client = this.supabaseClient as SupabaseAuthClient;
      const tenantIds = Array.from(
        new Set(
          [
            ...cashiers.map((c) => c.tenant_id),
            ...this.tenants.map((t) => t.id),
          ].filter((id): id is string => Boolean(id))
        )
      );

      if (tenantIds.length > 0) {
        const timeoutMs = 3500;
        const remoteResults = await Promise.all(
          tenantIds.map((tenantId) =>
            Promise.race([
              verifyCashierPinByCodeWithSupabase(client, {
                tenantId: toUuid(tenantId),
                pin: cleanPin,
              }),
              new Promise<{ status: 'unavailable'; message: string }>((resolve) =>
                setTimeout(() => resolve({ status: 'unavailable', message: 'PIN verification timed out.' }), timeoutMs)
              ),
            ])
          )
        );

        const okHit = remoteResults.find((r) => r.status === 'ok');
        if (okHit && okHit.status === 'ok') {
          if (okHit.user.role !== 'cashier') {
            return {
              success: false,
              message:
                'PIN login is for cashiers only. Shop owners and admins must sign in with email and password.',
            };
          }
          return this.completeRemotePinSignIn(okHit.user, cleanPin);
        }

        const blocker = remoteResults.find((r) => r.status === 'locked' || r.status === 'inactive');
        if (blocker && 'message' in blocker) {
          return { success: false, message: blocker.message };
        }

        const invalidHit = remoteResults.find((r) => r.status === 'invalid');
        if (invalidHit && invalidHit.status === 'invalid') {
          const localHit = await this.findLocalCashierByPin(cashiers, cleanPin);
          if (localHit) {
            return this.finishLocalPinMatch(localHit, cleanPin);
          }
          return { success: false, message: invalidHit.message };
        }
        // 'no_pin' | 'no_user' | 'unavailable' -> fall through to device-local hashes
      }
    }

    const matched = await this.findLocalCashierByPin(cashiers, cleanPin);
    if (matched) {
      return this.finishLocalPinMatch(matched, cleanPin);
    }

    if (!cashiers.some((c) => Boolean(c.pin_hash))) {
      return {
        success: false,
        message:
          'No cashier PIN is configured on this till yet. Ask your shop owner to add a cashier under Staff.',
      };
    }

    const priorExpired = Boolean(this.pinLookupLockedUntil);
    const nextFailed = (priorExpired ? 0 : this.pinLookupFailedCount) + 1;
    if (nextFailed >= PIN_MAX_ATTEMPTS) {
      this.pinLookupFailedCount = nextFailed;
      this.pinLookupLockedUntil = new Date(Date.now() + PIN_LOCKOUT_MS).toISOString();
      return { success: false, message: lockoutMessage(PIN_LOCKOUT_MS) };
    }
    this.pinLookupFailedCount = nextFailed;
    this.pinLookupLockedUntil = undefined;
    return { success: false, message: attemptsLeftMessage(PIN_MAX_ATTEMPTS - nextFailed) };
  }

  private async findLocalCashierByPin(
    cashiers: UserAccount[],
    cleanPin: string
  ): Promise<UserAccount | null> {
    const withHashes = cashiers.filter((c) => Boolean(c.pin_hash));
    if (withHashes.length === 0) return null;
    const checks = await Promise.all(
      withHashes.map(async (candidate) =>
        (await verifyPin(cleanPin, candidate.pin_hash)) ? candidate : null
      )
    );
    return checks.find((c): c is UserAccount => c !== null) ?? null;
  }

  private finishLocalPinMatch(
    matched: UserAccount,
    cleanPin?: string
  ): { success: boolean; user?: UserAccount; message?: string } {
    if (matched.role !== 'cashier') {
      return {
        success: false,
        message:
          'PIN login is for cashiers only. Shop owners and admins must sign in with email and password.',
      };
    }
    if (!matched.is_active) {
      return {
        success: false,
        message: 'This cashier account has been deactivated. Please contact your shop owner.',
      };
    }
    const lock = lockoutState(matched.pin_failed_count ?? 0, matched.pin_locked_until);
    if (lock.locked) {
      return { success: false, message: lockoutMessage(lock.remainingMs) };
    }

    matched.pin_failed_count = 0;
    matched.pin_locked_until = undefined;
    this.pinLookupFailedCount = 0;
    this.pinLookupLockedUntil = undefined;
    this.setCurrentUser(matched);
    if (cleanPin) {
      void this.mintTillSessionInBackground(matched.tenant_id, cleanPin);
    }
    return { success: true, user: matched };
  }

  /**
   * Pull whatever this session is entitled to see onto the mirror.
   *
   * Runs at sign-in and at session restore. A shop-scoped user adopts their
   * own shop and catalogue — that is the path that always existed. A super
   * admin has no `tenant_id`, so the `if (user.tenant_id)` guard used to skip
   * them entirely and a super-admin dashboard only ever rendered whatever
   * that one browser happened to hold in localStorage. They now adopt the
   * whole platform instead (RLS decides exactly which rows that is).
   */
  private async adoptRemoteFor(user: UserAccount): Promise<void> {
    bindMirrorId(user.id);
    if (user.tenant_id) {
      bindMirrorId(user.tenant_id);
      await this.adoptRemoteShop(user.tenant_id);
      await this.adoptRemoteCatalogue(user.tenant_id);
      return;
    }
    if (user.role === 'super_admin') {
      await this.adoptRemotePlatform();
    }
  }

  /**
   * Adopt every platform row a super-admin session can read.
   *
   * The Super Admin Dashboard aggregates across shops, so a tenant-scoped
   * pull would show it nothing. Each master table comes whole — the session
   * only runs as a super admin, and RLS re-derives that server-side on every
   * query — while sales, the one unbounded table, arrive most-recent-first up
   * to {@link PLATFORM_SALES_LIMIT}.
   *
   * Coalesced: a fresh sign-in triggers this from both `login()` and the
   * auth-state listener, and two concurrent pulls would each miss the other's
   * rows and push duplicates. One flight at a time; later calls join it, and
   * the next session event starts a fresh one.
   *
   * {@link notify} fires when the pull lands so an already-open dashboard
   * re-renders instead of waiting for a reload.
   */
  private adoptRemotePlatform(): Promise<void> {
    if (this.platformAdopt) return this.platformAdopt;
    this.platformAdopt = this.pullRemotePlatform().finally(() => {
      this.platformAdopt = null;
    });
    return this.platformAdopt;
  }

  private async pullRemotePlatform(): Promise<void> {
    const client = this.supabaseClient;
    if (!client) return;

    await this.adoptRows('the shops', this.tenants, adoptTenant, () =>
      client.from('tenants').select('*'),
    );
    await this.adoptRows('the branches', this.branches, adoptBranch, () =>
      client.from('branches').select('*'),
    );
    await this.adoptRows('the staff roster', this.users, adoptUser, () =>
      client.from('users').select('*'),
    );
    await this.adoptRows('the categories', this.categories, adoptCategory, () =>
      client.from('product_categories').select('*'),
    );
    await this.adoptRows('the products', this.products, adoptProduct, () =>
      client.from('products').select('*'),
    );
    await this.adoptRows('the sales', this.sales, adoptSale, () =>
      client
        .from('sales')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(PLATFORM_SALES_LIMIT),
    );
    this.notify();
  }

  /**
   * Pull a shop onto a device that has never seen it, so a mirrored account
   * has somewhere to open.
   *
   * Fetched once at sign-in and never written back — the mirror is already
   * the copy — and only when the device does not hold the row, so a till that
   * was seeded locally keeps its own.
   */
  private async adoptRemoteShop(tenantId?: string): Promise<void> {
    const client = this.supabaseClient;
    if (!client || !tenantId) return;

    if (!this.tenants.some((t) => t.id === tenantId)) {
      const { data, error } = await client.from('tenants').select('*').eq('id', tenantId).limit(1);
      if (error) {
        console.warn('Remote sign-in could not load the shop:', error.message);
      } else if (data?.length) {
        const tenant = adoptTenant(data[0] as Record<string, unknown>);
        bindMirrorId(tenant.id);
        this.tenants.push(tenant);
      }
    }

    if (!this.branches.some((b) => b.tenant_id === tenantId)) {
      const { data, error } = await client.from('branches').select('*').eq('tenant_id', tenantId);
      if (error) {
        console.warn('Remote sign-in could not load the branches:', error.message);
      } else if (data?.length) {
        const branches = data as Branch[];
        branches.forEach((b) => bindMirrorId(b.id));
        this.branches.push(...branches);
      }
    }

    await this.adoptRows('the staff roster', this.users, adoptUser, () =>
      client.from('users').select(REMOTE_USER_COLUMNS).eq('tenant_id', tenantId)
    );
  }

  /**
   * Pull a shop's catalogue onto a device that has never sold from it.
   *
   * Signing in hands a second till a shop and an account but nothing to scan:
   * products, categories and customers are only ever written *out* of this
   * app, and the mirror is never read back except at sign-in — so an empty
   * till would stay empty. Fetched once here, under the same rules as
   * {@link adoptRemoteShop}: never re-pushed, and skipped entirely when the
   * device already holds rows for this tenant, so a till seeded locally keeps
   * its own.
   *
   * Sales come too, because a till with no invoice history cannot reprint a
   * receipt. They are the one unbounded table, so only the most recent
   * {@link SIGNIN_SALES_LIMIT} arrive.
   */
  private async adoptRemoteCatalogue(tenantId?: string): Promise<void> {
    const client = this.supabaseClient;
    if (!client || !tenantId) return;

    if (!this.categories.some((c) => c.tenant_id === tenantId)) {
      await this.adoptRows('the categories', this.categories, adoptCategory, () =>
        client.from('product_categories').select('*').eq('tenant_id', tenantId)
      );
    }

    if (!this.products.some((p) => p.tenant_id === tenantId)) {
      await this.adoptRows('the products', this.products, adoptProduct, () =>
        client.from('products').select('*').eq('tenant_id', tenantId)
      );
    }

    if (!this.customers.some((c) => c.tenant_id === tenantId)) {
      await this.adoptRows('the customers', this.customers, adoptCustomer, () =>
        client.from('customers').select('*').eq('tenant_id', tenantId)
      );
    }

    if (!this.shifts.some((sh) => sh.tenant_id === tenantId)) {
      await this.adoptRows('the shifts', this.shifts, adoptShift, () =>
        client
          .from('cash_register_shifts')
          .select('*')
          .eq('tenant_id', tenantId)
          .order('start_time', { ascending: false })
          .limit(200)
      );
    }

    if (!this.cashMovements.some((cm) => cm.tenant_id === tenantId)) {
      await this.adoptRows('the cash movements', this.cashMovements, adoptCashMovement, () =>
        client
          .from('cash_movements')
          .select('*')
          .eq('tenant_id', tenantId)
          .order('created_at', { ascending: false })
          .limit(500)
      );
    }

    if (!this.expenses.some((e) => e.tenant_id === tenantId)) {
      await this.adoptRows('the expenses', this.expenses, adoptExpense, () =>
        client
          .from('expenses')
          .select('*')
          .eq('tenant_id', tenantId)
          .order('created_at', { ascending: false })
          .limit(500)
      );
    }

    if (!this.sales.some((s) => s.tenant_id === tenantId)) {
      await this.adoptRows('the sales', this.sales, adoptSale, () =>
        client
          .from('sales')
          .select('*')
          .eq('tenant_id', tenantId)
          .order('created_at', { ascending: false })
          .limit(SIGNIN_SALES_LIMIT)
      );
    }
  }

  /**
   * Store one fetched table, keeping only rows the device does not already
   * have.
   *
   * Each row passes through its adopt normaliser first — the mirror is
   * nullable in places the app's types are not — and its id is registered so
   * a realtime event or a later re-sync lands on this row instead of adding a
   * second copy under a freshly hashed id.
   *
   * Dedupe is keyed on each held row's *mirror* key as well as its own id:
   * a row this device created is stored under an app id (`tenant-1761…`)
   * while the database returns the deterministic UUID that id syncs under, so
   * without `toUuid` the same shop would be adopted twice on a super-admin's
   * first platform pull.
   */
  private async adoptRows<T extends { id: string }>(
    label: string,
    store: T[],
    wrap: (raw: Record<string, unknown>) => T,
    load: () => PromiseLike<{ data: unknown; error: { message: string } | null }>
  ): Promise<void> {
    let data: unknown;
    let error: { message: string } | null = null;
    try {
      ({ data, error } = await load());
    } catch (err) {
      // Offline, expired token, DNS failure — the app is local-first and the
      // mirror must keep working, so an unreachable network degrades to "no
      // new rows", never to a rejected adoption promise the caller awaited.
      console.warn(`Remote sign-in could not load ${label}:`, err instanceof Error ? err.message : String(err));
      return;
    }
    if (error) {
      console.warn(`Remote sign-in could not load ${label}:`, error.message);
      return;
    }

    const held = new Set<string>();
    for (const row of store) {
      held.add(row.id);
      held.add(toUuid(row.id));
    }
    const rows = (Array.isArray(data) ? data : []) as Record<string, unknown>[];
    for (const raw of rows) {
      const adopted = wrap(raw);
      if (held.has(adopted.id)) continue;
      held.add(adopted.id);
      bindMirrorId(adopted.id);
      store.push(adopted);
    }
  }

  /**
   * DEVICE-LOCAL registration.
   *
   * This is the offline / no-Supabase path (and the test harness). It creates a
   * shop and an account that live ONLY on this device so a pure-offline till can
   * open and trade. It deliberately does NOT push anything to the mirror: when a
   * Supabase client is configured, a new shop and its owner are provisioned by a
   * trusted server-side SECURITY DEFINER RPC (see {@link registerOnline}), never
   * by a direct client insert of a tenant/profile/membership row.
   *
   * Because it never syncs, this path is safe to keep: it grants access to data
   * that is already on this device and nothing more. Online sign-in still
   * requires Supabase Auth (see {@link login}), so a locally-registered account
   * is not a back door to any remote data.
   *
   * A self-service signup can never mint a privileged role: a request for
   * `super_admin` is coerced to `shop_owner`.
   */
  public register(data: {
    full_name: string;
    email: string;
    phone: string;
    password?: string;
    pin?: string;
    role?: UserRole;
    shop_name?: string;
    shop_address?: string;
    tenant_id?: string;
  }): { success: boolean; user?: UserAccount; message?: string } {
    const cleanEmail = data.email.trim().toLowerCase();
    const existing = this.users.find((u) => u.email.toLowerCase() === cleanEmail);
    if (existing) {
      return { success: false, message: 'An account with this email address already exists. Please log in.' };
    }

    const rawPhone = data.phone.trim();
    const phoneCheck = rawPhone ? normalizeGhanaPhone(rawPhone) : null;
    const normalizedPhone = phoneCheck?.ok ? phoneCheck.e164 : rawPhone;

    const requestedRole: UserRole = data.role || 'shop_owner';
    const assignedRole: UserRole = requestedRole === 'super_admin' ? 'shop_owner' : requestedRole;
    let tenantId = data.tenant_id;
    let shopName = data.shop_name;

    if (assignedRole === 'shop_owner') {
      // Local-only tenant + main branch. No syncTenant()/syncBranch() here —
      // that is the whole point: the mirror is written by the provisioning RPC,
      // not by this client.
      const newTenant: Tenant = {
        ...data,
        name: data.shop_name || `${data.full_name}'s Supermarket`,
        slug:
          (data.shop_name || data.full_name)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'new-shop',
        phone: normalizedPhone,
        email: data.email,
        address: data.shop_address || 'Greater Accra, Ghana',
        currency: 'GHS',
        is_active: true,
        subscription_status: 'active',
        id: `tenant-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        created_at: new Date().toISOString(),
      } as Tenant;
      this.tenants.push(newTenant);
      this.branches.push({
        id: `branch-${newTenant.id}-main`,
        tenant_id: newTenant.id,
        name: `${newTenant.name} Main Branch`,
        code: 'MAIN',
        address: newTenant.address,
        phone: newTenant.phone,
        is_main: true,
        is_active: true,
      } as Branch);
      tenantId = newTenant.id;
      shopName = newTenant.name;
    }

    const newUser: UserAccount = {
      id: `user-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      full_name: data.full_name.trim(),
      email: cleanEmail,
      phone: normalizedPhone,
      role: assignedRole,
      password: data.password || 'password123',
      ...(data.pin ? { pin: data.pin } : {}),
      tenant_id: tenantId,
      shop_name: shopName,
      is_active: true,
      created_at: new Date().toISOString(),
    };

    this.users.unshift(newUser);
    // No syncUser(): the online account is created by Supabase Auth + the
    // provisioning RPC, never by mirroring a plaintext-credential row here.
    this.setCurrentUser(newUser);
    return { success: true, user: newUser };
  }

  /**
   * ONLINE registration for a connected till: create the owner + shop through
   * trusted server-side calls only.
   *
   * This never inserts a tenant, profile or membership row from the client. It:
   *   1. Calls `auth.signUp` — Supabase hashes the password server-side; it is
   *      never stored or mirrored by this app.
   *   2. Calls the SECURITY DEFINER RPC `create_tenant_with_owner`, which runs
   *      inside the database, keys everything to `auth.uid()`, pins the role to
   *      `shop_owner`, and cannot mint a super admin.
   *
   * If the project requires email confirmation, signUp returns no session and
   * the RPC cannot run yet; we tell the owner to confirm, and the shop is
   * finished on their first confirmed sign-in (see {@link login}). On a
   * successful synchronous provisioning we build the local device record from
   * the server-returned tenant id so the till can open immediately.
   */
  public async registerOnline(data: {
    full_name: string;
    email: string;
    phone: string;
    password: string;
    shop_name: string;
    shop_address?: string;
  }): Promise<{ success: boolean; user?: UserAccount; message?: string; pendingConfirmation?: boolean }> {
    await this.ensureRuntimeConfig(8000, true);
    const client = this.supabaseClient;
    if (!client) {
      // No client configured — fall back to the device-local path.
      return this.register(data);
    }

    const cleanEmail = data.email.trim().toLowerCase();
    const existing = this.users.find((u) => u.email.toLowerCase() === cleanEmail);
    if (existing) {
      return { success: false, message: 'An account with this email address already exists. Please log in.' };
    }

    const rawPhone = data.phone.trim();
    const phoneCheck = rawPhone ? normalizeGhanaPhone(rawPhone) : null;
    const normalizedPhone = phoneCheck?.ok ? phoneCheck.e164 : rawPhone;

    const provisioned = await signUpAndProvisionShop(client as SupabaseAuthClient, {
      email: cleanEmail,
      password: data.password,
      shopName: data.shop_name,
      shopAddress: data.shop_address,
      fullName: data.full_name.trim(),
      phone: normalizedPhone,
    });

    if (!provisioned.ok) {
      return {
        success: false,
        message: provisioned.message,
        pendingConfirmation: provisioned.needsEmailConfirmation,
      };
    }

    // Provisioning succeeded server-side. Build the local device record using
    // the SERVER's tenant id (a UUID) so this till opens in the owner's shop.
    const tenantId = provisioned.tenantId;
    bindMirrorId(tenantId);
    const tenantName = data.shop_name || `${data.full_name}'s Supermarket`;

    if (!this.tenants.some((t) => t.id === tenantId)) {
      this.tenants.push({
        id: tenantId,
        name: tenantName,
        slug: tenantName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'new-shop',
        phone: normalizedPhone,
        email: cleanEmail,
        address: data.shop_address || 'Greater Accra, Ghana',
        currency: 'GHS',
        is_active: true,
        subscription_status: 'trial',
        created_at: new Date().toISOString(),
      } as Tenant);
    }

    const newUser: UserAccount = {
      id: provisioned.authUser.id,
      full_name: data.full_name.trim(),
      email: cleanEmail,
      phone: normalizedPhone,
      role: 'shop_owner',
      tenant_id: tenantId,
      shop_name: tenantName,
      is_active: true,
      created_at: new Date().toISOString(),
    };
    bindMirrorId(newUser.id);
    if (!this.users.some((u) => u.id === newUser.id)) {
      this.users.unshift(newUser);
    }
    this.setCurrentUser(newUser);
    return { success: true, user: newUser };
  }

  /**
   * End the session both locally and in Supabase Auth.
   *
   * The Supabase sign-out is awaited so the server-side session/refresh token
   * is invalidated too, not just this device's view. A failure there is
   * swallowed (see signOutSupabase) so a network error can never strand the
   * user half-logged-out: the local user is always cleared regardless. Local
   * data and the sync queue are untouched — signing out stops access, it does
   * not delete the shop's history.
   */
  public async logout(): Promise<void> {
    this.setTillSessionToken(null);
    this.setCurrentUser(null);
    if (typeof fetch === 'function') {
      void fetch('/api/pos/momo/till-session', {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'X-Requested-With': 'SamTill-POS' },
      }).catch(() => undefined);
    }
    if (this.supabaseClient) {
      await signOutSupabase(this.supabaseClient as SupabaseAuthClient);
    }
  }

  // Reset to clean empty baseline
  public resetToFreshBaseline(): void {
    this.products = [];
    this.sales = [];
    this.tenants = [];
    this.branches = [];
    this.shifts = [];
    this.users = [];
    this.customers = [];
    this.expenses = [];
    this.plans = [];
    this.parkedCarts = [];
    this.cashMovements = [];
    this.movements = [];
    this.categories = [];
    this.notify();
  }
}

export const db = new DatabaseService();
