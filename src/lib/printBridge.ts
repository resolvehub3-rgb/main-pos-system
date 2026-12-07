/**
 * Browser-side client for the local print bridge.
 *
 * The bridge is an optional companion service (`npm run print-bridge`) running
 * on the till machine. When it's available we hand it ESC/POS bytes and the
 * thermal printer prints directly — no OS print dialog. When it isn't, every
 * call fails fast and the app falls back to the browser print flow, so the
 * cashier is never blocked.
 *
 * All functions are safe to call with the bridge offline.
 */
import { useEffect, useState } from 'react';
import { bytesToBase64, buildReceiptBytes, paperWidthFromSetting } from './escpos';
import { getTerminalSettings, type TerminalSettings } from './terminalSettings';
import type { Sale, Tenant } from '../types';

/** Default address of the bridge on the same machine as the browser. */
export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:9210';

/** How long to wait before assuming the bridge isn't running. */
const PROBE_TIMEOUT_MS = 900;
/** Print jobs get a little longer — a spooled job can take a moment. */
const PRINT_TIMEOUT_MS = 6_000;

const TOKEN_STORAGE_KEY = 'samtech_print_bridge_token_v1';

export interface BridgePrinterInfo {
  name: string;
  port: string;
  isDefault: boolean;
  isUsb: boolean;
}

export interface SamtillDesktopHardwareInfo {
  ok: boolean;
  transport?: string;
  printer?: string;
  printers?: BridgePrinterInfo[];
}

export interface SamtillDesktopBridge {
  isDesktop: boolean;
  platform?: string;
  hardwareInfo: () => Promise<SamtillDesktopHardwareInfo>;
  listPrinters: () => Promise<BridgePrinterInfo[]>;
  printEscPos: (payload: { dataBase64: string; printer?: string; copies?: number }) => Promise<PrintJobResult>;
  openCashDrawer: (payload: { printer?: string; pin?: 0 | 1 }) => Promise<PrintJobResult>;
  testPrint: (payload: { printer?: string }) => Promise<PrintJobResult>;
  openCustomerDisplay?: (url: string) => Promise<{ ok: boolean; positioned?: boolean }>;
}

declare global {
  interface Window {
    samtillDesktop?: SamtillDesktopBridge;
  }
}

export type BridgeStatus =
  | { state: 'unknown' }
  | { state: 'online'; transport: string; printer?: string; lastEvent?: string }
  | { state: 'offline'; reason: string };

export interface PrintJobResult {
  ok: boolean;
  transport?: string;
  target?: string;
  bytes?: number;
  durationMs?: number;
  drawerOpened?: boolean;
  error?: string;
}

const desktopEventListeners = new Set<(eventText: string) => void>();

function emitDesktopHardwareEvent(eventText: string): void {
  for (const listener of desktopEventListeners) {
    try {
      listener(eventText);
    } catch {
      // Listener errors should never break hardware dispatch.
    }
  }
}

/** True when running inside the SamTill POS Windows Desktop (.exe) Electron shell. */
export function isDesktopApp(win?: { samtillDesktop?: SamtillDesktopBridge } | null): boolean {
  const target = win !== undefined ? win : typeof window !== 'undefined' ? window : undefined;
  return Boolean(target?.samtillDesktop?.isDesktop);
}

function getDesktopBridge(): SamtillDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.samtillDesktop?.isDesktop ? window.samtillDesktop : undefined;
}

/* -------------------------------------------------------------------------- */
/* Configuration                                                                */
/* -------------------------------------------------------------------------- */

/** Where the bridge lives. Overridable per deployment via Vite env. */
export function bridgeUrl(): string {
  const fromEnv = import.meta.env?.VITE_PRINT_BRIDGE_URL as string | undefined;
  return (fromEnv || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
}

function readToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeToken(token: string): void {
  try {
    sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {
    // Private mode: the token simply won't persist for this session.
  }
}

/* -------------------------------------------------------------------------- */
/* Low-level calls                                                              */
/* -------------------------------------------------------------------------- */

function withTimeout(ms: number): AbortSignal {
  // AbortSignal.timeout is not available in every supported browser yet.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  // Don't hold the event loop open for a probe.
  (timer as unknown as { unref?: () => void }).unref?.();
  controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return controller.signal;
}

async function callBridge<T>(
  path: string,
  options: { method: 'GET' | 'POST'; body?: unknown; timeoutMs?: number } = { method: 'GET' },
): Promise<T> {
  const headers: Record<string, string> = {};
  const token = readToken();
  if (token) headers['X-Bridge-Token'] = token;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(`${bridgeUrl()}${path}`, {
    method: options.method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: withTimeout(options.timeoutMs ?? PROBE_TIMEOUT_MS),
  });

  const payload = (await response.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? `Bridge responded ${response.status}`);
  }
  return payload;
}

/* -------------------------------------------------------------------------- */
/* Bootstrap + status                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Fetch the bridge token (and confirm the bridge is up).
 *
 * Called once at app start and again before printing if we have no token yet.
 * A missing token is not fatal — it just means the bridge rejected us.
 */
export async function bootstrapBridge(): Promise<boolean> {
  try {
    const info = await callBridge<{ ok: boolean; token: string }>('/bridge/info');
    if (info?.token) {
      writeToken(info.token);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Probe the hardware bridge (built-in Electron IPC or local print bridge). Never throws. */
export async function checkBridge(): Promise<BridgeStatus> {
  const desktop = getDesktopBridge();
  if (desktop) {
    try {
      const info = await desktop.hardwareInfo();
      return {
        state: 'online',
        transport: info.transport ?? 'desktop-usb',
        printer: info.printer,
        lastEvent: 'Built-in Windows Hardware',
      };
    } catch (err) {
      return {
        state: 'offline',
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  try {
    // We may not hold the token yet (first run, or storage was cleared).
    if (!readToken()) {
      const bootstrapped = await bootstrapBridge();
      if (!bootstrapped) return { state: 'offline', reason: 'Bridge not reachable' };
    }

    const health = await callBridge<{
      ok: boolean;
      transport?: string;
      printer?: string;
      error?: string;
    }>('/health');

    return {
      state: 'online',
      transport: health.transport ?? 'unknown',
      printer: health.printer,
    };
  } catch (err) {
    return {
      state: 'offline',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Real-time React hook tracking the local hardware channel:
 * - In Windows Desktop (.exe), binds directly to Electron's built-in hardware engine.
 * - In browser/PWA mode, connects via SSE (`/events`) to the optional print bridge.
 */
export function useBridgeStatus(reconnectMs = 5_000): BridgeStatus {
  const [status, setStatus] = useState<BridgeStatus>({ state: 'unknown' });

  useEffect(() => {
    let cancelled = false;

    const desktop = getDesktopBridge();
    if (desktop) {
      const onDesktopEvent = (eventText: string) => {
        if (cancelled) return;
        setStatus((prev) =>
          prev.state === 'online' ? { ...prev, lastEvent: eventText } : prev,
        );
      };
      desktopEventListeners.add(onDesktopEvent);

      void checkBridge().then((probed) => {
        if (!cancelled) setStatus(probed);
      });

      return () => {
        cancelled = true;
        desktopEventListeners.delete(onDesktopEvent);
      };
    }

    let source: EventSource | null = null;
    let retryTimer: number | null = null;

    const cleanupSource = () => {
      if (source) {
        source.close();
        source = null;
      }
    };

    const scheduleRetry = () => {
      if (cancelled || retryTimer !== null) return;
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        void connect();
      }, reconnectMs);
    };

    const connect = async () => {
      if (cancelled) return;
      const probed = await checkBridge();
      if (cancelled) return;
      setStatus(probed);

      if (probed.state !== 'online') {
        scheduleRetry();
        return;
      }

      const token = readToken();
      if (typeof EventSource === 'undefined' || !token) {
        scheduleRetry();
        return;
      }

      cleanupSource();
      const streamUrl = `${bridgeUrl()}/events?token=${encodeURIComponent(token)}`;
      source = new EventSource(streamUrl);

      source.addEventListener('ready', (evt) => {
        if (cancelled) return;
        try {
          const data = JSON.parse((evt as MessageEvent).data) as {
            transport?: string;
            printer?: string;
          };
          setStatus({
            state: 'online',
            transport: data.transport ?? probed.transport,
            printer: data.printer ?? probed.printer,
            lastEvent: 'Connected',
          });
        } catch {
          setStatus(probed);
        }
      });

      source.addEventListener('print', (evt) => {
        if (cancelled) return;
        try {
          const data = JSON.parse((evt as MessageEvent).data) as {
            transport?: string;
            target?: string;
            label?: string;
          };
          setStatus((prev) =>
            prev.state === 'online'
              ? { ...prev, lastEvent: `Printed ${data.label || 'receipt'} via ${data.transport || prev.transport}` }
              : prev,
          );
        } catch {
          // Ignore malformed event payloads.
        }
      });

      source.addEventListener('drawer', (evt) => {
        if (cancelled) return;
        try {
          const data = JSON.parse((evt as MessageEvent).data) as {
            transport?: string;
            target?: string;
          };
          setStatus((prev) =>
            prev.state === 'online'
              ? { ...prev, lastEvent: `Drawer opened via ${data.transport || prev.transport}` }
              : prev,
          );
        } catch {
          // Ignore malformed event payloads.
        }
      });

      source.onerror = () => {
        if (cancelled) return;
        cleanupSource();
        setStatus({ state: 'offline', reason: 'Bridge connection closed' });
        scheduleRetry();
      };
    };

    void connect();

    return () => {
      cancelled = true;
      cleanupSource();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [reconnectMs]);

  return status;
}

/* -------------------------------------------------------------------------- */
/* Cash drawer decision + control                                               */
/* -------------------------------------------------------------------------- */

/**
 * Pure policy check: whether completing `sale` should also pop the cash drawer.
 *
 * Only physical cash movements open the drawer (`cash`, or a split/mixed payment
 * with `cash_tendered > 0`); pure Mobile Money and Card sales keep the drawer closed.
 */
export function shouldOpenDrawerForSale(
  sale: Pick<Sale, 'payment_method' | 'payment_details'>,
  settings: Pick<TerminalSettings, 'cash_drawer_enabled' | 'cash_drawer_on_cash_sale'>,
): boolean {
  if (!settings.cash_drawer_enabled || !settings.cash_drawer_on_cash_sale) {
    return false;
  }
  if (sale.payment_method === 'cash') return true;
  const cashTendered = Number(sale.payment_details?.cash_tendered ?? 0);
  return Number.isFinite(cashTendered) && cashTendered > 0;
}

/**
 * Send a standalone ESC/POS cash drawer kick (`ESC p`) through Electron desktop
 * hardware or the local print bridge without printing paper.
 */
export async function openCashDrawer(): Promise<PrintJobResult> {
  const settings = getTerminalSettings();
  if (!settings.cash_drawer_enabled) {
    return { ok: false, error: 'Cash drawer kick is disabled in Terminal Settings.' };
  }
  if (settings.print_method === 'browser') {
    return {
      ok: false,
      error: 'Terminal is set to Browser Print Dialog — switch Receipt Output to Automatic or Thermal Printer Only to trigger the hardware drawer directly.',
    };
  }

  const desktop = getDesktopBridge();
  if (desktop) {
    try {
      const response = await desktop.openCashDrawer({
        printer: settings.bridge_printer || undefined,
        pin: settings.cash_drawer_pin,
      });
      emitDesktopHardwareEvent(
        `Drawer opened via ${response.transport ?? 'desktop-usb'}`,
      );
      return { ...response, ok: true, drawerOpened: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  try {
    if (!readToken()) {
      const bootstrapped = await bootstrapBridge();
      if (!bootstrapped) return { ok: false, error: 'Print bridge is not running' };
    }

    const response = await callBridge<PrintJobResult>('/drawer/open', {
      method: 'POST',
      timeoutMs: PRINT_TIMEOUT_MS,
      body: {
        printer: settings.bridge_printer || undefined,
        pin: settings.cash_drawer_pin,
      },
    });

    return { ...response, ok: true, drawerOpened: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/* -------------------------------------------------------------------------- */
/* Printing                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Render a sale to ESC/POS and hand it to Electron desktop hardware or the bridge.
 *
 * Returns a failed result (rather than throwing) whenever hardware is absent
 * or rejects the job, so callers can fall back to the browser print path.
 */
export async function printSaleToBridge(
  sale: Sale,
  tenant: Tenant,
  opts: { allowDrawerKick?: boolean } = {},
): Promise<PrintJobResult> {
  const settings = getTerminalSettings();
  const kickDrawer =
    opts.allowDrawerKick !== false && shouldOpenDrawerForSale(sale, settings);

  const bytes = buildReceiptBytes(
    sale,
    tenant,
    paperWidthFromSetting(settings.printer_paper_size),
    {
      openCashDrawer: kickDrawer,
      drawerPin: settings.cash_drawer_pin,
    },
  );
  const dataBase64 = bytesToBase64(bytes);

  const desktop = getDesktopBridge();
  if (desktop) {
    try {
      const response = await desktop.printEscPos({
        dataBase64,
        printer: settings.bridge_printer || undefined,
      });
      emitDesktopHardwareEvent(
        `Printed ${sale.invoice_number} via ${response.transport ?? 'desktop-usb'}`,
      );
      return { ...response, ok: true, drawerOpened: kickDrawer };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  try {
    if (!readToken()) {
      const bootstrapped = await bootstrapBridge();
      if (!bootstrapped) return { ok: false, error: 'Print bridge is not running' };
    }

    const response = await callBridge<PrintJobResult>('/print', {
      method: 'POST',
      timeoutMs: PRINT_TIMEOUT_MS,
      body: {
        data: dataBase64,
        label: sale.invoice_number,
        printer: settings.bridge_printer || undefined,
      },
    });

    return { ...response, ok: true, drawerOpened: kickDrawer };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Send a built-in hardware test page. Used by the owner dashboard. */
export async function sendTestPage(): Promise<PrintJobResult> {
  const desktop = getDesktopBridge();
  if (desktop) {
    try {
      const settings = getTerminalSettings();
      const response = await desktop.testPrint({
        printer: settings.bridge_printer || undefined,
      });
      emitDesktopHardwareEvent(
        `Printed test page via ${response.transport ?? 'desktop-usb'}`,
      );
      return { ...response, ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  try {
    if (!readToken()) {
      const bootstrapped = await bootstrapBridge();
      if (!bootstrapped) return { ok: false, error: 'Print bridge is not running' };
    }
    const response = await callBridge<PrintJobResult>('/test', {
      method: 'POST',
      timeoutMs: PRINT_TIMEOUT_MS,
      body: {},
    });
    return { ...response, ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Printers Windows knows about, for the owner's printer picker. */
export async function listBridgePrinters(): Promise<BridgePrinterInfo[]> {
  const desktop = getDesktopBridge();
  if (desktop) {
    return desktop.listPrinters();
  }

  if (!readToken()) await bootstrapBridge();
  // Deliberately slower than a probe: `/printers` performs a real enumeration
  // (a PowerShell call) when the bridge's cache is cold, and this runs on a
  // human clicking "Refresh" who can wait a moment for accurate results.
  const response = await callBridge<{
    printers: BridgePrinterInfo[];
  }>('/printers', { method: 'GET', timeoutMs: PRINT_TIMEOUT_MS });
  return response.printers ?? [];
}

/**
 * Whether the configured print path can take a sale.
 *
 * `auto` (the default) prefers the bridge but tolerates it being offline — the
 * caller falls back to browser print. `browser` never touches the bridge, and
 * `bridge` means the owner has asked for hardware-only output.
 */
export function shouldUseBridge(): boolean {
  const { print_method: method } = getTerminalSettings();
  return method === 'bridge' || method === 'auto';
}

/**
 * How a receipt print attempt ended.
 *
 * - `bridge` + `ok`   — the thermal printer took the job.
 * - `bridge` + !`ok`  — owner forced hardware output and it failed; the caller
 *                       must not fall back to the browser, and should say why.
 * - `browser`         — use the browser print dialog (bridge offline, or the
 *                       owner selected browser printing).
 */
export type ReceiptPrintOutcome =
  | { path: 'bridge'; ok: true; transport: string; target?: string; drawerOpened?: boolean }
  | { path: 'bridge'; ok: false; error: string }
  | { path: 'browser' };

/**
 * Print a sale on the thermal printer if configured to, otherwise the browser.
 *
 * Single entry point for the checkout and reprint flows. Returns which path
 * handled the job so the UI can report it honestly — this never falls back
 * silently when the owner has explicitly asked for hardware-only output.
 */
export async function printSaleReceipt(
  sale: Sale,
  tenant: Tenant,
  opts: { allowDrawerKick?: boolean } = {},
): Promise<ReceiptPrintOutcome> {
  if (shouldUseBridge()) {
    const result = await printSaleToBridge(sale, tenant, opts);
    if (result.ok) {
      return {
        path: 'bridge',
        ok: true,
        transport: result.transport ?? 'unknown',
        target: result.target,
        drawerOpened: result.drawerOpened,
      };
    }
    // Owner explicitly demanded hardware output — don't silently downgrade,
    // but do surface why, so they see a real message instead of nothing.
    if (getTerminalSettings().print_method === 'bridge') {
      return { path: 'bridge', ok: false, error: result.error ?? 'Print failed' };
    }
  }
  return { path: 'browser' };
}
