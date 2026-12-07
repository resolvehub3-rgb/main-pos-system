/**
 * Pure PWA installation detection & platform guidance helpers.
 *
 * Kept browser-free and dependency-free so every state transition and
 * platform classification can be unit-tested directly under `node:test`.
 */

export type PwaInstallState = 'installed' | 'installable' | 'unsupported';

export type InstallPlatformId =
  | 'chrome-windows'
  | 'edge-windows'
  | 'chrome-android'
  | 'safari-ios';

export interface PlatformInstallGuide {
  id: InstallPlatformId;
  label: string;
  shortLabel: string;
  browserName: string;
  osName: string;
  steps: string[];
}

export const PLATFORM_INSTALL_GUIDES: PlatformInstallGuide[] = [
  {
    id: 'chrome-windows',
    label: 'Chrome on Windows',
    shortLabel: 'Chrome (Windows)',
    browserName: 'Google Chrome',
    osName: 'Windows',
    steps: [
      'Open this website in Google Chrome on your Windows PC.',
      'Click the Install icon at the right side of the address bar, or open the Chrome menu (⋮) → Cast, save, and share → Install page as app.',
      'Click Install to create the SamTill POS desktop app window and taskbar shortcut.',
    ],
  },
  {
    id: 'edge-windows',
    label: 'Microsoft Edge on Windows',
    shortLabel: 'Edge (Windows)',
    browserName: 'Microsoft Edge',
    osName: 'Windows',
    steps: [
      'Open this website in Microsoft Edge on your Windows PC.',
      'Click the App available icon in the address bar, or open Settings and more (⋯) → Apps → Install this site as an app.',
      'Confirm Install — SamTill POS opens in its own standalone till window.',
    ],
  },
  {
    id: 'chrome-android',
    label: 'Chrome on Android',
    shortLabel: 'Chrome (Android)',
    browserName: 'Google Chrome',
    osName: 'Android',
    steps: [
      'Open this website in Google Chrome on your Android phone or tablet.',
      'Tap the ⋮ menu button in the top-right corner.',
      'Tap Install app (or Add to Home screen) and confirm Install.',
    ],
  },
  {
    id: 'safari-ios',
    label: 'Safari on iPhone and iPad',
    shortLabel: 'Safari (iPhone / iPad)',
    browserName: 'Safari',
    osName: 'iPhone & iPad',
    steps: [
      'Open this website in Safari (native WebKit installation requires Safari on iOS/iPadOS).',
      'Tap the Share button (square with an upward arrow) in the Safari toolbar.',
      'Scroll down and tap Add to Home Screen, then tap Add in the top-right corner.',
    ],
  },
];

export const MOBILE_INSTALL_GUIDES: PlatformInstallGuide[] = PLATFORM_INSTALL_GUIDES.filter(
  (guide) => guide.id === 'chrome-android' || guide.id === 'safari-ios',
);

export type DeviceCategory = 'desktop' | 'mobile';

/**
 * Classify the visitor's device as mobile (phones & tablets) or desktop (PCs/laptops).
 * Mobile visitors receive the PWA install flow; desktop visitors are directed to
 * register and download SamTillPOS.exe for Windows counters.
 */
export function detectDeviceCategory(userAgent: string, maxTouchPoints = 0): DeviceCategory {
  const ua = userAgent || '';
  if (/Android|iPhone|iPad|iPod|IEMobile|Opera Mini|Mobile/i.test(ua)) {
    return 'mobile';
  }
  if (maxTouchPoints > 1 && /Macintosh/i.test(ua)) {
    return 'mobile';
  }
  return 'desktop';
}

export type UserOs = 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'unknown';

export interface NavigatorOsInput {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  userAgentData?: {
    platform?: string;
  };
}

/**
 * Detect the visitor's operating system from user-agent, platform, and touch points.
 * Kept pure and DOM-free so UI components can safely gate Windows-only (.exe)
 * download actions across Windows, macOS, Linux, ChromeOS, Android, and iOS/iPadOS.
 */
export function detectUserOs(
  userAgent: string,
  platform = '',
  maxTouchPoints = 0,
): UserOs {
  const ua = (userAgent || '').trim();
  const plat = (platform || '').trim();
  const combined = `${ua} ${plat}`.trim();

  if (!combined) return 'unknown';

  // Check Android before Linux because Android UAs almost always contain "Linux".
  if (/Android/i.test(combined)) {
    return 'android';
  }

  // Check iPhone/iPad/iPod and iPadOS desktop-mode Safari (reports Macintosh + multi-touch).
  if (
    /iPhone|iPad|iPod/i.test(combined) ||
    (/Macintosh|MacIntel/i.test(combined) && (maxTouchPoints > 1 || /Mobile/i.test(ua)))
  ) {
    return 'ios';
  }

  if (/Windows|Win32|Win64|WOW64/i.test(combined)) {
    return 'windows';
  }

  if (/Macintosh|Mac OS X|MacIntel|MacPPC|Mac68K|macOS/i.test(combined)) {
    return 'macos';
  }

  if (/CrOS|Linux|X11/i.test(combined)) {
    return 'linux';
  }

  return 'unknown';
}

/** Read OS safely from a browser Navigator-like object. */
export function detectNavigatorOs(nav?: NavigatorOsInput | null): UserOs {
  if (!nav) return 'unknown';
  const platform = nav.userAgentData?.platform || nav.platform || '';
  return detectUserOs(nav.userAgent ?? '', platform, nav.maxTouchPoints ?? 0);
}

/** True only when the visitor is running on a Windows OS. */
export function isWindowsOs(
  userAgent: string,
  platform = '',
  maxTouchPoints = 0,
): boolean {
  return detectUserOs(userAgent, platform, maxTouchPoints) === 'windows';
}

/** Human-friendly label for the detected operating system. */
export function getOsDisplayName(os: UserOs): string {
  switch (os) {
    case 'windows':
      return 'Windows PC';
    case 'macos':
      return 'macOS';
    case 'linux':
      return 'Linux / ChromeOS';
    case 'android':
      return 'Android';
    case 'ios':
      return 'iPhone / iPad';
    default:
      return 'this device';
  }
}

/**
 * Detect which platform guide should be pre-selected for the visitor.
 * Falls back to `'chrome-windows'` when the UA does not match a specific
 * mobile or Edge signature, while all four platform guides remain accessible.
 */
export function detectInstallPlatform(userAgent: string): InstallPlatformId {
  const ua = userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua))) {
    return 'safari-ios';
  }
  if (/Android/i.test(ua)) {
    return 'chrome-android';
  }
  if (/Edg\//i.test(ua)) {
    return 'edge-windows';
  }
  return 'chrome-windows';
}

export interface InstallStateInput {
  /** Running inside a standalone PWA window or navigator.standalone === true. */
  isStandalone: boolean;
  /** `appinstalled` fired or `getInstalledRelatedApps()` confirmed installation. */
  isInstalledConfirmed: boolean;
  /** Browser fired `beforeinstallprompt` and the prompt has not been consumed. */
  hasDeferredPrompt: boolean;
}

/**
 * Resolve the three installation states required by the marketing website:
 *  - `'installed'`   → State B: Show "Open SamTill" (navigates to /app/)
 *  - `'installable'` → State A: Show "Install SamTill" (triggers native prompt)
 *  - `'unsupported'` → State C: Show installation instructions (no broken button)
 *
 * Notice `hasDeferredPrompt` always overrides a stale local installed hint: if
 * Chromium fires `beforeinstallprompt`, the browser is explicitly reporting that
 * the PWA is not currently installed.
 */
export function resolvePwaInstallState(input: InstallStateInput): PwaInstallState {
  if (input.isStandalone) return 'installed';
  if (input.hasDeferredPrompt) return 'installable';
  if (input.isInstalledConfirmed) return 'installed';
  return 'unsupported';
}
