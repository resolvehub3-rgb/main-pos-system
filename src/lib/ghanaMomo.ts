/**
 * Ghana Mobile Money helpers: phone normalization, carrier prefix auto-detection,
 * formatting, and Customer Display keypad helpers.
 *
 * Prefix map (Ghana NCA / Mobile Money networks):
 *  - MTN Mobile Money (`MTN`):    024, 053, 054, 055, 059
 *  - Telecel Cash (`TELECEL`):    020, 050
 *  - AT Money (`AT`):             026, 027, 056, 057
 */

export type GhanaMomoChannel = 'MTN' | 'TELECEL' | 'AT';

export interface GhanaMomoNetworkInfo {
  channel: GhanaMomoChannel;
  label: string;
  shortLabel: string;
  prefixes: readonly string[];
}

export const GHANA_MOMO_NETWORKS: Record<GhanaMomoChannel, GhanaMomoNetworkInfo> = {
  MTN: {
    channel: 'MTN',
    label: 'MTN Mobile Money',
    shortLabel: 'MTN MoMo',
    prefixes: ['024', '053', '054', '055', '059'],
  },
  TELECEL: {
    channel: 'TELECEL',
    label: 'Telecel Cash',
    shortLabel: 'Telecel',
    prefixes: ['020', '050'],
  },
  AT: {
    channel: 'AT',
    label: 'AT Money',
    shortLabel: 'AT Money',
    prefixes: ['026', '027', '056', '057'],
  },
};

const PREFIX_TO_CHANNEL: Record<string, GhanaMomoChannel> = {
  '024': 'MTN',
  '053': 'MTN',
  '054': 'MTN',
  '055': 'MTN',
  '059': 'MTN',
  '020': 'TELECEL',
  '050': 'TELECEL',
  '026': 'AT',
  '027': 'AT',
  '056': 'AT',
  '057': 'AT',
};

/**
 * Strip formatting and convert `+233` / `233` international prefixes into
 * local `0`-prefixed Ghana digits (capped at 10 digits for typing).
 */
export function toLocalGhanaDigits(raw: string | null | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('233')) {
    return ('0' + digits.slice(3)).slice(0, 10);
  }
  return digits.slice(0, 10);
}

/** Format up to 10 local Ghana digits cleanly for display (`024 123 4567`). */
export function formatGhanaMomoDisplay(raw: string | null | undefined): string {
  const d = toLocalGhanaDigits(raw);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)} ${d.slice(3)}`;
  return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6, 10)}`;
}

/**
 * Auto-detect the Ghana MoMo carrier from the first 3 local digits.
 * Handles `024...`, `+23324...`, `23324...`, and spaces/hyphens.
 */
export function detectGhanaMomoNetwork(
  phone: string | null | undefined,
): GhanaMomoNetworkInfo | null {
  const local = toLocalGhanaDigits(phone);
  if (local.length < 3) return null;
  const prefix = local.slice(0, 3);
  const channel = PREFIX_TO_CHANNEL[prefix];
  return channel ? GHANA_MOMO_NETWORKS[channel] : null;
}

export type GhanaMomoPhoneValidation =
  | {
      ok: true;
      local10: string;
      e164: string;
      display: string;
      prefix: string;
      detectedNetwork: GhanaMomoNetworkInfo | null;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Validate a customer MoMo mobile number for STK Push / Request-to-Pay.
 * Requires 10 local Ghana mobile digits (`02x` or `05x`, or `+2332x`/`+2335x`).
 */
export function normalizeGhanaMomoPhone(
  raw: string | null | undefined,
): GhanaMomoPhoneValidation {
  const input = (raw ?? '').trim();
  if (!input) {
    return {ok: false, error: 'Enter the customer MoMo phone number.'};
  }
  if (!/^\+?[\d\s()-]+$/.test(input)) {
    return {ok: false, error: 'Phone number can only contain digits.'};
  }

  const rawDigits = input.replace(/\D/g, '');
  let local10 = '';
  if (rawDigits.startsWith('233') && rawDigits.length === 12) {
    local10 = `0${rawDigits.slice(3)}`;
  } else if (rawDigits.startsWith('0') && rawDigits.length === 10) {
    local10 = rawDigits;
  } else {
    return {
      ok: false,
      error: 'Enter a valid 10-digit Ghana MoMo number (e.g. 024 123 4567).',
    };
  }

  if (!/^0[25]\d{8}$/.test(local10)) {
    return {
      ok: false,
      error: 'MoMo numbers must start with 02x or 05x (MTN, Telecel, or AT).',
    };
  }

  const prefix = local10.slice(0, 3);
  return {
    ok: true,
    local10,
    e164: `+233${local10.slice(1)}`,
    display: formatGhanaMomoDisplay(local10),
    prefix,
    detectedNetwork: PREFIX_TO_CHANNEL[prefix]
      ? GHANA_MOMO_NETWORKS[PREFIX_TO_CHANNEL[prefix]]
      : null,
  };
}

/**
 * Apply one customer-display numeric keypad press (`0`-`9`, `backspace`, `clear`).
 */
export function applyMomoKeypadKey(
  currentPhone: string,
  key: string,
): string {
  const current = toLocalGhanaDigits(currentPhone);
  if (key === 'clear') return '';
  if (key === 'backspace') return current.slice(0, -1);
  if (/^\d$/.test(key)) {
    if (current.length >= 10) return current;
    return `${current}${key}`;
  }
  return current;
}
