import type {GhanaMomoChannel} from './ghanaMomo';
import {db} from './supabaseClient';
import {toUuid} from './sync';

export type PosMomoTxStatus =
  | 'otp_required'
  | 'pending'
  | 'paid'
  | 'failed'
  | 'cancelled';

export interface PosMomoTransaction {
  id: string;
  tenant_id: string;
  cashier_id: string;
  shift_id: string | null;
  reference: string;
  amount_minor: number;
  currency: string;
  customer_phone: string;
  network_channel: GhanaMomoChannel;
  network_label: string;
  status: PosMomoTxStatus;
  provider: string;
  provider_transaction_id: string | null;
  provider_code: string | null;
  provider_message: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PosMomoSettingsSafe {
  tenantId: string;
  enabled: boolean;
  usePlatformFallback: boolean;
  moolreApiUser: string;
  moolreAccountNumberMasked: string;
  hasCustomCredentials: boolean;
  hasApiKey: boolean;
  hasWebhookSecret: boolean;
  platformConfigured: boolean;
  mode: 'sandbox' | 'live';
  webhookUrl: string;
}

async function momoHeaders(): Promise<Record<string, string>> {
  const token = await db.getAuthAccessToken();
  return {
    'Content-Type': 'application/json',
    'X-Requested-With': 'SamTill-POS',
    ...(token ? {Authorization: `Bearer ${token}`} : {}),
  };
}

async function parseJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    if (text) data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = {};
  }
  if (!res.ok) {
    const msg =
      (typeof data.message === 'string' && data.message) ||
      (typeof data.error === 'string' && data.error) ||
      `Request failed with status ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export async function initiatePosMomoPrompt(input: {
  tenantId: string;
  shiftId?: string | null;
  shopName?: string;
  customerPhone: string;
  amountPesewas: number;
  channel?: GhanaMomoChannel;
  reference?: string;
  otpCode?: string;
}): Promise<PosMomoTransaction> {
  const headers = await momoHeaders();
  const res = await fetch('/api/pos/momo/initiate', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({
      tenantId: toUuid(input.tenantId),
      shiftId: input.shiftId ? toUuid(input.shiftId) : null,
      shopName: input.shopName,
      customerPhone: input.customerPhone,
      amountPesewas: Math.round(input.amountPesewas),
      ...(input.channel ? {channel: input.channel} : {}),
      ...(input.reference ? {reference: input.reference} : {}),
      ...(input.otpCode ? {otpCode: input.otpCode} : {}),
    }),
  });
  const data = await parseJson<{transaction: PosMomoTransaction}>(res);
  return data.transaction;
}

export async function checkPosMomoStatus(
  tenantId: string,
  reference: string,
): Promise<PosMomoTransaction> {
  const headers = await momoHeaders();
  const params = new URLSearchParams({
    tenantId: toUuid(tenantId),
    reference,
  });
  const res = await fetch(`/api/pos/momo/status?${params.toString()}`, {
    method: 'GET',
    credentials: 'include',
    headers,
  });
  const data = await parseJson<{transaction: PosMomoTransaction}>(res);
  return data.transaction;
}

export async function cancelPosMomoPrompt(
  tenantId: string,
  reference: string,
): Promise<void> {
  const headers = await momoHeaders();
  await fetch('/api/pos/momo/cancel', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({
      tenantId: toUuid(tenantId),
      reference,
    }),
  }).catch(() => undefined);
}

export async function fetchPosMomoSettings(
  tenantId: string,
): Promise<PosMomoSettingsSafe> {
  const headers = await momoHeaders();
  const res = await fetch(
    `/api/pos/momo/settings?tenantId=${encodeURIComponent(toUuid(tenantId))}`,
    {
      method: 'GET',
      credentials: 'include',
      headers,
    },
  );
  const data = await parseJson<{settings: PosMomoSettingsSafe}>(res);
  return data.settings;
}

export async function savePosMomoSettings(
  tenantId: string,
  payload: {
    enabled?: boolean;
    usePlatformFallback?: boolean;
    moolreApiUser?: string;
    moolreApiKey?: string;
    moolreAccountNumber?: string;
    moolreWebhookSecret?: string;
    clearCustomCredentials?: boolean;
  },
): Promise<PosMomoSettingsSafe> {
  const headers = await momoHeaders();
  const res = await fetch('/api/pos/momo/settings', {
    method: 'PUT',
    credentials: 'include',
    headers,
    body: JSON.stringify({
      tenantId: toUuid(tenantId),
      ...payload,
    }),
  });
  const data = await parseJson<{settings: PosMomoSettingsSafe}>(res);
  return data.settings;
}

/**
 * Subscribe to real-time webhook updates for an active POS MoMo prompt.
 * Combines Supabase Realtime (`pos_momo_transactions` UPDATE push) with
 * lightweight adaptive server polling so confirmation triggers immediately
 * whether Realtime WebSockets or polling wins first.
 */
export function watchPosMomoTransaction(
  tenantId: string,
  reference: string,
  onUpdate: (tx: PosMomoTransaction) => void,
): () => void {
  let active = true;
  let pollingTimer: number | null = null;
  let channel: {unsubscribe?: () => void} | null = null;

  const client = db.getSupabaseClient();
  if (client && typeof client.channel === 'function') {
    try {
      channel = client
        .channel(`pos-momo-${reference}`)
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'pos_momo_transactions',
            filter: `reference=eq.${reference}`,
          },
          (payload: {new?: PosMomoTransaction}) => {
            if (!active || !payload?.new) return;
            onUpdate(payload.new);
          },
        )
        .subscribe();
    } catch {
      channel = null;
    }
  }

  const poll = async () => {
    if (!active) return;
    try {
      const tx = await checkPosMomoStatus(tenantId, reference);
      if (!active) return;
      onUpdate(tx);
      if (tx.status === 'paid' || tx.status === 'failed' || tx.status === 'cancelled') {
        return;
      }
    } catch {
      // Transient network hiccup — keep retrying until terminal or cancelled
    }
    if (active) {
      pollingTimer = window.setTimeout(() => {
        void poll();
      }, 2000);
    }
  };

  pollingTimer = window.setTimeout(() => {
    void poll();
  }, 1500);

  return () => {
    active = false;
    if (pollingTimer !== null) {
      window.clearTimeout(pollingTimer);
    }
    try {
      channel?.unsubscribe?.();
    } catch {
      // ignore
    }
  };
}
