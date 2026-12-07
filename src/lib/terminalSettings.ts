/**
 * Terminal (till hardware) settings shared between the Shop Owner dashboard and the Cashier POS.
 *
 * Only the Shop Owner can change these values — the cashier till reads them and reacts live,
 * so a change made in the owner dashboard applies to every open till instantly.
 */
import { useEffect, useState } from 'react';
import { DEFAULT_AUTO_LOCK_MINUTES, normalizeAutoLockMinutes } from './autoLock';

/**
 * How a receipt reaches paper.
 *
 * - `auto`    — prefer the local print bridge (direct thermal output), fall back
 *               to the browser print dialog if the bridge isn't running.
 * - `bridge`  — hardware only; never fall back to the browser.
 * - `browser` — always use the browser print dialog.
 */
export type PrintMethod = 'auto' | 'bridge' | 'browser';

export interface TerminalSettings {
  printer_paper_size: '58mm' | '80mm';
  beep_enabled: boolean;
  auto_print_receipt: boolean;
  till_id: string;
  /**
   * Minutes of Cashier POS inactivity before automatically logging out and
   * requiring the cashier's 5-digit PIN to resume (`0` = Off).
   */
  auto_lock_minutes: number;
  /** Receipt output path. See {@link PrintMethod}. */
  print_method: PrintMethod;
  /**
   * Windows printer name to target. Empty means the bridge picks one —
   * a USB printer if it can find one, otherwise the OS default.
   */
  bridge_printer: string;
  /** Allow sending ESC/POS cash drawer kick pulses (`ESC p`) via the thermal printer. */
  cash_drawer_enabled: boolean;
  /** Automatically pop the cash drawer when completing a cash sale. */
  cash_drawer_on_cash_sale: boolean;
  /** RJ11 drawer kick pin (`0` = Pin 2 standard, `1` = Pin 5 alternate). */
  cash_drawer_pin: 0 | 1;
}

const STORAGE_KEY = 'samtech_terminal_settings_v1';

const DEFAULT_SETTINGS: TerminalSettings = {
  printer_paper_size: '80mm',
  beep_enabled: true,
  auto_print_receipt: true,
  till_id: 'POS-ACCRA-TILL-01',
  auto_lock_minutes: DEFAULT_AUTO_LOCK_MINUTES,
  print_method: 'auto',
  bridge_printer: '',
  cash_drawer_enabled: true,
  cash_drawer_on_cash_sale: true,
  cash_drawer_pin: 0,
};

const listeners = new Set<() => void>();

function readFromStorage(): TerminalSettings {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return { ...DEFAULT_SETTINGS };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<TerminalSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      auto_lock_minutes: normalizeAutoLockMinutes(parsed.auto_lock_minutes),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

let cache: TerminalSettings = readFromStorage();

function notify() {
  listeners.forEach((cb) => cb());
}

export function getTerminalSettings(): TerminalSettings {
  return cache;
}

export function updateTerminalSettings(patch: Partial<TerminalSettings>): TerminalSettings {
  const normalizedPatch: Partial<TerminalSettings> =
    patch.auto_lock_minutes !== undefined
      ? { ...patch, auto_lock_minutes: normalizeAutoLockMinutes(patch.auto_lock_minutes) }
      : patch;
  cache = { ...cache, ...normalizedPatch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore quota / private-mode errors — settings still apply for this session.
  }
  notify();
  return cache;
}

export function subscribeTerminalSettings(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

// Keep tills in sync across browser tabs/windows (e.g. second till screen).
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      cache = readFromStorage();
      notify();
    }
  });
}

/** React hook: live, read-only view of the terminal settings. */
export function useTerminalSettings(): TerminalSettings {
  const [settings, setSettings] = useState<TerminalSettings>(cache);

  useEffect(() => {
    setSettings(cache);
    return subscribeTerminalSettings(() => setSettings(readFromStorage()));
  }, []);

  return settings;
}
