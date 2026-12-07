import { db } from './supabaseClient';
import { flushSync, toUuid } from './sync';
import type { SmsReportingSettings, SmsReportLog } from '../types';

const SMS_OUTBOX_STORAGE_KEY = 'samtill_sms_outbox_v1';

export interface SmsOutboxItem {
  tenantId: string;
  shiftId: string;
  queuedAt: string;
  attempts: number;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

export function readSmsOutbox(): SmsOutboxItem[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(SMS_OUTBOX_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SmsOutboxItem[]) : [];
  } catch {
    return [];
  }
}

function writeSmsOutbox(items: SmsOutboxItem[]): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (items.length === 0) {
      storage.removeItem(SMS_OUTBOX_STORAGE_KEY);
    } else {
      storage.setItem(SMS_OUTBOX_STORAGE_KEY, JSON.stringify(items));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function enqueueSmsShiftOutbox(tenantId: string, shiftId: string): void {
  const canonicalTenant = toUuid(tenantId);
  const canonicalShift = toUuid(shiftId);
  const current = readSmsOutbox();
  if (
    current.some(
      (item) => item.tenantId === canonicalTenant && item.shiftId === canonicalShift,
    )
  ) {
    return;
  }
  current.push({
    tenantId: canonicalTenant,
    shiftId: canonicalShift,
    queuedAt: new Date().toISOString(),
    attempts: 0,
  });
  writeSmsOutbox(current);
}

export function removeSmsShiftOutbox(tenantId: string, shiftId: string): void {
  const canonicalTenant = toUuid(tenantId);
  const canonicalShift = toUuid(shiftId);
  const next = readSmsOutbox().filter(
    (item) => !(item.tenantId === canonicalTenant && item.shiftId === canonicalShift),
  );
  writeSmsOutbox(next);
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await db.getAuthAccessToken();
  if (!token) {
    throw new Error('Sign in with an active online session to manage SMS reporting.');
  }
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

async function parseApiJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    if (text) data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = {};
  }
  if (!res.ok) {
    const message =
      (typeof data.message === 'string' && data.message) ||
      (typeof data.error === 'string' && data.error) ||
      `Request failed with status ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

export async function fetchOwnerSmsSettings(tenantId: string): Promise<SmsReportingSettings> {
  const headers = await authHeaders();
  const res = await fetch(`/api/sms/settings?tenantId=${encodeURIComponent(toUuid(tenantId))}`, {
    method: 'GET',
    headers,
  });
  const data = await parseApiJson<{ settings: SmsReportingSettings }>(res);
  return data.settings;
}

export async function saveOwnerSmsSettings(
  tenantId: string,
  payload: {
    recipient_phone: string;
    shift_closing_enabled: boolean;
    daily_summary_enabled: boolean;
    monthly_summary_enabled: boolean;
    daily_report_time: string;
    timezone: string;
  },
): Promise<SmsReportingSettings> {
  const headers = await authHeaders();
  const res = await fetch('/api/sms/settings', {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      tenantId: toUuid(tenantId),
      ...payload,
    }),
  });
  const data = await parseApiJson<{ settings: SmsReportingSettings }>(res);
  return data.settings;
}

export async function fetchOwnerSmsHistory(
  tenantId: string,
  options: { status?: string; refresh?: boolean; limit?: number } = {},
): Promise<SmsReportLog[]> {
  const headers = await authHeaders();
  const params = new URLSearchParams({
    tenantId: toUuid(tenantId),
    limit: String(options.limit ?? 40),
  });
  if (options.status) params.set('status', options.status);
  if (options.refresh) params.set('refresh', 'true');

  const res = await fetch(`/api/sms/history?${params.toString()}`, {
    method: 'GET',
    headers,
  });
  const data = await parseApiJson<{ logs: SmsReportLog[] }>(res);
  return data.logs ?? [];
}

export async function sendOwnerTestSms(
  tenantId: string,
  recipientPhone?: string,
): Promise<{ ok: boolean; log?: SmsReportLog }> {
  const headers = await authHeaders();
  const res = await fetch('/api/sms/test', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      tenantId: toUuid(tenantId),
      ...(recipientPhone ? { recipient_phone: recipientPhone } : {}),
    }),
  });
  return parseApiJson<{ ok: boolean; log?: SmsReportLog }>(res);
}

async function postShiftClosingOnce(
  tenantId: string,
  shiftId: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ done: boolean; retryLater: boolean }> {
  try {
    const res = await fetchImpl('/api/sms/shift-close', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tenantId: toUuid(tenantId),
        shiftId: toUuid(shiftId),
      }),
    });

    if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429)) {
      return { done: true, retryLater: false };
    }
    return { done: false, retryLater: true };
  } catch {
    return { done: false, retryLater: true };
  }
}

/**
 * Triggers the server-side Shift Closing SMS after a cashier closes their shift.
 *
 * Strictly non-blocking: never throws or delays closing the register or signing out.
 * If the device is offline or Supabase sync hasn't settled, queues the shift ID in
 * `localStorage` so it dispatches automatically once reconnected.
 */
export async function triggerShiftClosingSmsNotification(
  tenantId: string,
  shiftId: string,
): Promise<void> {
  enqueueSmsShiftOutbox(tenantId, shiftId);

  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }

    // Wait for the FIFO Supabase mirror queue to flush the closed shift, sales, and cash movements
    await flushSync();

    const token = await db.getAuthAccessToken();
    if (!token) return;

    const result = await postShiftClosingOnce(tenantId, shiftId, token);
    if (result.done) {
      removeSmsShiftOutbox(tenantId, shiftId);
    }
  } catch {
    // Outbox entry stays queued for reconnect flush
  }
}

let flushingOutbox = false;

export async function flushSmsOutbox(fetchImpl: typeof fetch = fetch): Promise<number> {
  if (flushingOutbox) return 0;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0;

  const items = readSmsOutbox();
  if (items.length === 0) return 0;

  flushingOutbox = true;
  let flushedCount = 0;
  try {
    await flushSync();
    const token = await db.getAuthAccessToken();
    if (!token) return 0;

    const remaining: SmsOutboxItem[] = [];
    for (const item of items) {
      const outcome = await postShiftClosingOnce(item.tenantId, item.shiftId, token, fetchImpl);
      if (outcome.done) {
        flushedCount += 1;
      } else {
        remaining.push({ ...item, attempts: (item.attempts || 0) + 1 });
      }
    }
    writeSmsOutbox(remaining);
  } finally {
    flushingOutbox = false;
  }
  return flushedCount;
}

let autoFlushInitialized = false;

export function initSmsOutboxAutoFlush(): () => void {
  if (typeof window === 'undefined' || autoFlushInitialized) {
    return () => undefined;
  }
  autoFlushInitialized = true;

  const onOnline = () => {
    void flushSmsOutbox();
  };

  window.addEventListener('online', onOnline);
  // Attempt a background flush shortly after boot if anything is queued
  const timer = window.setTimeout(() => {
    void flushSmsOutbox();
  }, 4000);

  return () => {
    autoFlushInitialized = false;
    window.removeEventListener('online', onOnline);
    window.clearTimeout(timer);
  };
}
