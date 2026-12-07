import {useEffect, useState} from 'react';
import {
  detectDeviceCategory,
  detectInstallPlatform,
  detectNavigatorOs,
  getPwaInstallState,
  onInstallAvailable,
  promptInstall,
  type DeviceCategory,
  type InstallPlatform,
  type NavigatorOsInput,
  type PwaInstallState,
  type UserOs,
} from '../../../src/lib/pwa';
import {SITE} from '../config/site';
import {navigateRoute} from '../lib/navigation';

export const INSTALL_PLATFORMS: Array<{
  id: InstallPlatform;
  title: string;
  shortTitle: string;
  steps: string[];
}> = [
  {
    id: 'chrome-windows',
    title: 'Chrome on Windows',
    shortTitle: 'Chrome · Win',
    steps: [
      'Open SamTill POS at /app/login in Google Chrome.',
      'Click the Install SamTill icon on the right side of the address bar, or open the Chrome menu (⋮) → Cast, save, and share → Install page as app.',
      'Click Install to launch SamTill POS in its own dedicated window.',
    ],
  },
  {
    id: 'edge-windows',
    title: 'Microsoft Edge on Windows',
    shortTitle: 'Edge · Win',
    steps: [
      'Open SamTill POS at /app/login in Microsoft Edge.',
      'Click the App available (+) icon in the address bar, or open Settings and more (…) → Apps → Install this site as an app.',
      'Click Install to pin SamTill POS to your Windows Start menu and taskbar.',
    ],
  },
  {
    id: 'chrome-android',
    title: 'Chrome on Android',
    shortTitle: 'Android',
    steps: [
      'Open SamTill POS at /app/login in Chrome for Android.',
      'Tap the Chrome menu (⋮) in the top-right corner and choose Install app or Add to Home screen.',
      'Confirm Install to open SamTill POS full-screen from your Home screen.',
    ],
  },
  {
    id: 'safari-ios',
    title: 'Safari on iPhone & iPad',
    shortTitle: 'iPhone / iPad',
    steps: [
      'Open SamTill POS at /app/login in Safari (not an in-app browser).',
      'Tap the Share button at the bottom or top toolbar.',
      'Scroll down, tap Add to Home Screen, then tap Add.',
    ],
  },
];

export const MOBILE_PLATFORMS = INSTALL_PLATFORMS.filter(
  (platform) => platform.id === 'chrome-android' || platform.id === 'safari-ios',
);

export function useDeviceCategory(): DeviceCategory {
  const [device, setDevice] = useState<DeviceCategory>(() => {
    if (typeof navigator === 'undefined') return 'desktop';
    return detectDeviceCategory(navigator.userAgent, navigator.maxTouchPoints ?? 0);
  });

  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    setDevice(detectDeviceCategory(navigator.userAgent, navigator.maxTouchPoints ?? 0));
  }, []);

  return device;
}

export function useUserOs(): UserOs {
  const readOs = (): UserOs => {
    if (typeof navigator === 'undefined') return 'unknown';
    return detectNavigatorOs(navigator as NavigatorOsInput);
  };

  const [os, setOs] = useState<UserOs>(readOs);

  useEffect(() => {
    setOs(readOs());
  }, []);

  return os;
}

export function usePwaInstallStatus(): PwaInstallState {
  const [state, setState] = useState<PwaInstallState>(() =>
    typeof window === 'undefined' ? 'unsupported' : getPwaInstallState(),
  );

  useEffect(() => {
    setState(getPwaInstallState());
    return onInstallAvailable(() => {
      setState(getPwaInstallState());
    });
  }, []);

  return state;
}

function PlatformIcon({platform}: {platform: InstallPlatform}) {
  switch (platform) {
    case 'chrome-windows':
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="3.5" width="15" height="10.5" rx="1.75" />
          <path d="M6.5 17h7M10 14v3" />
        </svg>
      );
    case 'edge-windows':
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="6" height="6" rx="1" />
          <rect x="11" y="3" width="6" height="6" rx="1" />
          <rect x="3" y="11" width="6" height="6" rx="1" />
          <rect x="11" y="11" width="6" height="6" rx="1" />
        </svg>
      );
    case 'chrome-android':
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <rect x="5.5" y="2.5" width="9" height="15" rx="2" />
          <path d="M9 14.5h2" />
        </svg>
      );
    case 'safari-ios':
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="10" cy="10" r="7.5" />
          <path d="m12.7 7.3-1.6 4.1-4.1 1.6 1.6-4.1 4.1-1.6Z" />
        </svg>
      );
  }
}

export function InstallInstructionsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const os = useUserOs();
  const isWindows = os === 'windows';
  const detectedPlatform =
    typeof navigator === 'undefined' ? 'chrome-android' : detectInstallPlatform(navigator.userAgent);
  const initialMobileTab: InstallPlatform =
    detectedPlatform === 'safari-ios' ? 'safari-ios' : 'chrome-android';
  const [activeTab, setActiveTab] = useState<InstallPlatform>(initialMobileTab);
  const [iconFailed, setIconFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const selectedGuide =
    MOBILE_PLATFORMS.find((item) => item.id === activeTab) ?? MOBILE_PLATFORMS[0];
  const detectedLabel =
    detectedPlatform === 'safari-ios'
      ? 'iPhone / iPad'
      : detectedPlatform === 'chrome-android'
        ? 'Android'
        : 'Mobile Browser';

  async function handleCopyAppLink() {
    if (typeof window === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/app/login`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Clipboard blocked in restricted contexts — ignore cleanly.
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="smart-install-title"
      className="modal-backdrop-in fixed inset-0 z-[70] flex items-center justify-center bg-navy-950/80 p-4 backdrop-blur-md sm:p-6"
      onClick={onClose}
    >
      <div
        className="modal-panel-in max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white shadow-2xl ring-1 ring-black/15"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Brand Header Band */}
        <div className="relative overflow-hidden bg-navy-950 px-6 py-5 text-white sm:px-8 sm:py-6">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-12 -top-12 h-44 w-44 rounded-full bg-amber-500/20 blur-2xl"
          />

          <div className="relative flex items-start justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-1 shadow-lg ring-1 ring-white/25">
                {!iconFailed ? (
                  <img
                    src="/assets/icon-512.png"
                    alt="SamTill app icon"
                    referrerPolicy="no-referrer"
                    onError={() => setIconFailed(true)}
                    className="h-full w-full rounded-lg object-contain"
                  />
                ) : (
                  <span className="text-base font-extrabold tracking-tight text-navy-950">ST</span>
                )}
              </div>
              <div>
                <p className="text-xs font-semibold tracking-wide text-amber-300">
                  SamTill Mobile App (PWA)
                </p>
                <h2
                  id="smart-install-title"
                  className="mt-0.5 text-xl font-extrabold tracking-tight text-white sm:text-2xl"
                >
                  Install SamTill on your phone
                </h2>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close installation guide"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/5 text-navy-100 transition-colors hover:bg-white/15 hover:text-white"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <path d="M5 5l10 10M15 5 5 15" />
              </svg>
            </button>
          </div>
        </div>

        {/* Mobile PWA Guide */}
        <div className="px-6 py-5 sm:px-8 sm:py-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-base font-extrabold text-navy-950">
                Owners &amp; Super-Admins Mobile App
              </h3>
              <p className="mt-0.5 text-xs text-slate-600">
                The PWA is tailored for phones and tablets. For Windows counter PCs, use
                SamTillPOS.exe.
              </p>
            </div>
            <span className="text-xs font-medium text-slate-500">
              Detected: <strong className="font-semibold text-navy-900">{detectedLabel}</strong>
            </span>
          </div>

          {/* Mobile Platform Switcher */}
          <div
            role="tablist"
            aria-label="Choose your mobile browser"
            className="mt-4 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1"
          >
            {MOBILE_PLATFORMS.map((platform) => {
              const active = activeTab === platform.id;
              return (
                <button
                  key={platform.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={platform.title}
                  onClick={() => setActiveTab(platform.id)}
                  className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-bold transition-all ${
                    active
                      ? 'bg-white text-navy-950 shadow-sm'
                      : 'text-slate-600 hover:text-navy-950'
                  }`}
                >
                  <PlatformIcon platform={platform.id} />
                  <span>{platform.title}</span>
                </button>
              );
            })}
          </div>

          {/* Selected Platform Steps */}
          <div className="mt-5">
            <p className="text-xs font-bold text-slate-500">Steps for {selectedGuide.title}</p>
            <ol className="mt-3 divide-y divide-slate-100">
              {selectedGuide.steps.map((step, index) => (
                <li key={step} className="flex items-start gap-3.5 py-3 first:pt-1 last:pb-1">
                  <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-50 text-xs font-extrabold tabular-nums text-amber-800 ring-1 ring-amber-200">
                    {index + 1}
                  </span>
                  <span className="text-sm leading-relaxed text-slate-700">{step}</span>
                </li>
              ))}
            </ol>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
            <span>Full-screen mobile app</span>
            <span aria-hidden="true">·</span>
            <span>Home screen icon</span>
            <span aria-hidden="true">·</span>
            <span>Live shop sync</span>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4 sm:px-8">
          <div className="flex flex-wrap items-center gap-2.5">
            <a
              href="/app/login?install=1"
              className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-navy-900 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition-colors hover:bg-navy-800"
            >
              <span>Open SamTill Mobile App</span>
              <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor">
                <path
                  fillRule="evenodd"
                  d="M3 10a.75.75 0 0 1 .75-.75h10.638L10.23 5.29a.75.75 0 1 1 1.04-1.08l5.5 5.25a.75.75 0 0 1 0 1.08l-5.5 5.25a.75.75 0 1 1-1.04-1.08l4.158-3.96H3.75A.75.75 0 0 1 3 10Z"
                  clipRule="evenodd"
                />
              </svg>
            </a>

            <button
              type="button"
              onClick={() => void handleCopyAppLink()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-700 transition-colors hover:border-navy-900 hover:text-navy-950"
            >
              {copied ? (
                <>
                  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 text-emerald-600" fill="currentColor">
                    <path fillRule="evenodd" d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z" clipRule="evenodd" />
                  </svg>
                  <span className="text-emerald-700">Link copied</span>
                </>
              ) : (
                <>
                  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="7" y="7" width="9" height="9" rx="1.5" />
                    <path d="M4.5 13H4a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 4 3h7a1.5 1.5 0 0 1 1.5 1.5v.5" />
                  </svg>
                  <span>Copy POS link</span>
                </>
              )}
            </button>
          </div>

          {isWindows && (
            <a
              href="#/register?next=account"
              onClick={(event) => {
                event.preventDefault();
                onClose();
                navigateRoute('#/register?next=account');
              }}
              className="whitespace-nowrap text-xs font-bold text-amber-700 underline-offset-4 transition-colors hover:text-amber-800 hover:underline"
            >
              Need Windows .exe? Register →
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

export default function SmartInstallButton({
  variant = 'nav',
  onAction,
}: {
  variant?: 'nav' | 'hero' | 'mobile';
  onAction?: () => void;
}) {
  const device = useDeviceCategory();
  const os = useUserOs();
  const isWindows = os === 'windows';
  const status = usePwaInstallStatus();
  const [modalOpen, setModalOpen] = useState(false);
  const [dismissNote, setDismissNote] = useState(false);

  const className =
    variant === 'hero'
      ? 'inline-flex items-center justify-center whitespace-nowrap rounded-full border-2 border-navy-400 px-8 py-4 text-base font-bold text-white transition-colors hover:border-amber-400 hover:text-amber-300'
      : variant === 'mobile'
        ? 'block w-full rounded-full border border-amber-500 px-5 py-3 text-center text-base font-bold text-amber-300 transition-colors hover:bg-amber-500/10'
        : 'inline-flex items-center whitespace-nowrap rounded-full border border-amber-500 px-4 py-2 text-sm font-bold text-amber-300 transition-colors hover:bg-amber-500/10 hover:text-amber-200';

  // Only show the Windows (.exe) registration CTA on Windows desktops;
  // non-Windows desktops (macOS/Linux) open the mobile install guide without .exe confusion.
  if (device === 'desktop' && isWindows) {
    const label = variant === 'nav' ? 'Register for .exe' : 'Register & Download .exe';
    return (
      <a
        href="#/register?next=account"
        onClick={(event) => {
          event.preventDefault();
          onAction?.();
          navigateRoute('#/register?next=account');
        }}
        className={className}
      >
        {label}
      </a>
    );
  }

  if (device === 'desktop') {
    return (
      <>
        <button
          type="button"
          onClick={() => {
            onAction?.();
            setModalOpen(true);
          }}
          className={className}
        >
          Mobile App Guide
        </button>
        <InstallInstructionsModal open={modalOpen} onClose={() => setModalOpen(false)} />
      </>
    );
  }

  // On mobile devices, expose the Mobile App (PWA) install / open flow.
  if (status === 'installed') {
    return (
      <a href={SITE.webAppUrl} onClick={onAction} className={className}>
        Open SamTill App
      </a>
    );
  }

  async function handleMobileClick() {
    onAction?.();
    if (status === 'installable') {
      const outcome = await promptInstall();
      if (outcome === 'dismissed') {
        setDismissNote(true);
      } else if (outcome === 'unavailable') {
        setModalOpen(true);
      }
      return;
    }
    setModalOpen(true);
  }

  return (
    <>
      <button type="button" onClick={() => void handleMobileClick()} className={className}>
        Install Mobile App
      </button>
      {dismissNote && variant === 'hero' && (
        <span className="self-center text-xs text-navy-200">
          Install dismissed — you can install anytime from Download.
        </span>
      )}
      <InstallInstructionsModal open={modalOpen} onClose={() => setModalOpen(false)} />
    </>
  );
}
