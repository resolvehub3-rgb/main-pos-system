/**
 * Cashier POS Auto-Lock configuration & inactivity evaluation helpers.
 *
 * Pure functions so timeout sanitization, idle deadline evaluation, and
 * countdown warning behavior can be deterministically unit-tested without timers.
 */

export interface AutoLockPreset {
  value: number;
  label: string;
}

export const AUTO_LOCK_PRESETS: readonly AutoLockPreset[] = [
  { value: 0, label: 'Off (Never Auto-Lock)' },
  { value: 1, label: '1 minute' },
  { value: 2, label: '2 minutes' },
  { value: 5, label: '5 minutes (Recommended)' },
  { value: 10, label: '10 minutes' },
  { value: 15, label: '15 minutes' },
  { value: 30, label: '30 minutes' },
] as const;

export const DEFAULT_AUTO_LOCK_MINUTES = 5;
export const MAX_AUTO_LOCK_MINUTES = 240;
export const AUTO_LOCK_WARNING_MS = 15_000;

/**
 * Clamp/normalize an owner-configured auto-lock timeout in minutes.
 * `0` disables Auto-Lock; any invalid/non-finite value falls back to default.
 */
export function normalizeAutoLockMinutes(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_AUTO_LOCK_MINUTES;
  }
  const floored = Math.floor(raw);
  if (floored <= 0) return 0;
  if (floored > MAX_AUTO_LOCK_MINUTES) return MAX_AUTO_LOCK_MINUTES;
  return floored;
}

/** Convert configured minutes into milliseconds (`0` when Auto-Lock is disabled). */
export function autoLockTimeoutMs(minutes: unknown): number {
  const normalized = normalizeAutoLockMinutes(minutes);
  return normalized > 0 ? normalized * 60_000 : 0;
}

export interface InactivityEvaluation {
  expired: boolean;
  remainingMs: number;
  warning: boolean;
}

/**
 * Evaluate whether an active POS session has exceeded its inactivity deadline
 * or entered the pre-lock countdown warning window.
 */
export function evaluateInactivity(
  lastActivityAt: number,
  now: number,
  timeoutMs: number,
): InactivityEvaluation {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { expired: false, remainingMs: 0, warning: false };
  }
  const safeLast = Number.isFinite(lastActivityAt) ? lastActivityAt : now;
  const elapsed = Math.max(0, now - safeLast);
  const remainingMs = Math.max(0, timeoutMs - elapsed);
  const expired = elapsed >= timeoutMs;
  const warningWindowMs = Math.min(AUTO_LOCK_WARNING_MS, Math.max(5_000, Math.floor(timeoutMs / 4)));
  const warning = !expired && remainingMs > 0 && remainingMs <= warningWindowMs;
  return { expired, remainingMs, warning };
}

export function formatAutoLockDuration(minutes: unknown): string {
  const normalized = normalizeAutoLockMinutes(minutes);
  if (normalized === 0) return 'Off';
  return normalized === 1 ? '1 min' : `${normalized} mins`;
}
