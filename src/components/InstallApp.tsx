import React, { useEffect, useState } from 'react';
import {
  Check,
  Compass,
  Copy,
  Download,
  HelpCircle,
  LayoutGrid,
  Monitor,
  Smartphone,
  X,
} from 'lucide-react';
import { canPromptInstall, isStandalone, onInstallAvailable, promptInstall } from '../lib/pwa';
import {
  PLATFORM_INSTALL_GUIDES,
  detectInstallPlatform,
  type InstallPlatformId,
} from '../lib/pwaInstall';

function PlatformTabIcon({ id }: { id: InstallPlatformId }) {
  switch (id) {
    case 'chrome-windows':
      return <Monitor className="w-3.5 h-3.5 shrink-0" />;
    case 'edge-windows':
      return <LayoutGrid className="w-3.5 h-3.5 shrink-0" />;
    case 'chrome-android':
      return <Smartphone className="w-3.5 h-3.5 shrink-0" />;
    case 'safari-ios':
      return <Compass className="w-3.5 h-3.5 shrink-0" />;
  }
}

/**
 * "Install SamTill" entry point inside the POS workspace header.
 *
 * Honest behaviour (no fake buttons):
 *  - Chromium browsers (Chrome, Edge) fire `beforeinstallprompt` when the
 *    app is genuinely installable → the button triggers the REAL browser
 *    install dialog.
 *  - Browsers without an install prompt (iOS Safari, Firefox, iframe/older
 *    versions) → the button opens a polished installation guide modal with
 *    accurate per-platform steps.
 *  - Already running installed (standalone) → renders nothing.
 */
export const InstallApp: React.FC = () => {
  const [installed] = useState<boolean>(() => isStandalone());
  const [installable, setInstallable] = useState<boolean>(() => canPromptInstall());
  const [showHelp, setShowHelp] = useState<boolean>(false);
  const detectedPlatform: InstallPlatformId =
    typeof navigator !== 'undefined' ? detectInstallPlatform(navigator.userAgent) : 'chrome-windows';
  const [selectedPlatform, setSelectedPlatform] = useState<InstallPlatformId>(detectedPlatform);
  const [iconFailed, setIconFailed] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    return onInstallAvailable(() => setInstallable(canPromptInstall()));
  }, []);

  useEffect(() => {
    if (!showHelp) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowHelp(false);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showHelp]);

  if (installed) return null;

  const handleInstall = async () => {
    if (!installable) {
      setShowHelp(true);
      return;
    }
    const result = await promptInstall();
    if (result === 'unavailable') {
      setInstallable(false);
      setShowHelp(true);
    }
  };

  const handleCopyUrl = async () => {
    if (typeof window === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/app/login`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Clipboard blocked in restricted contexts — ignore cleanly.
    }
  };

  const activeGuide =
    PLATFORM_INSTALL_GUIDES.find((g) => g.id === selectedPlatform) ?? PLATFORM_INSTALL_GUIDES[0];
  const detectedGuide =
    PLATFORM_INSTALL_GUIDES.find((g) => g.id === detectedPlatform) ?? PLATFORM_INSTALL_GUIDES[0];

  return (
    <>
      <button
        onClick={handleInstall}
        title={installable ? 'Install SamTill on this device' : 'How to install SamTill'}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-[#F28C28]/15 text-[#F28C28] border border-[#F28C28]/40 hover:bg-[#F28C28]/25 transition cursor-pointer whitespace-nowrap shrink-0"
      >
        {installable ? <Download className="w-3.5 h-3.5" /> : <HelpCircle className="w-3.5 h-3.5" />}
        <span className="hidden sm:inline">Install app</span>
      </button>

      {showHelp && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="install-app-modal-title"
          className="modal-backdrop-in fixed inset-0 z-50 bg-[#071527]/80 backdrop-blur-md flex items-center justify-center p-4 sm:p-6"
          onClick={() => setShowHelp(false)}
        >
          <div
            className="modal-panel-in bg-white text-slate-900 rounded-2xl shadow-2xl ring-1 ring-black/15 max-w-xl w-full max-h-[92vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Brand Header */}
            <div className="relative overflow-hidden bg-[#0B1F3A] text-white px-6 py-5 sm:px-7 sm:py-6">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -right-10 -top-10 h-36 w-36 rounded-full bg-[#F28C28]/20 blur-2xl"
              />
              <div className="relative flex items-start justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div className="h-11 w-11 rounded-xl bg-white p-1 shadow-md ring-1 ring-white/25 flex items-center justify-center shrink-0 overflow-hidden">
                    {!iconFailed ? (
                      <img
                        src="/icon-192.png"
                        alt="SamTill app icon"
                        referrerPolicy="no-referrer"
                        onError={() => setIconFailed(true)}
                        className="h-full w-full rounded-lg object-contain"
                      />
                    ) : (
                      <span className="text-sm font-extrabold text-[#0B1F3A]">ST</span>
                    )}
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-[#F28C28]">SamTill POS</p>
                    <h2
                      id="install-app-modal-title"
                      className="text-lg sm:text-xl font-extrabold tracking-tight text-white"
                    >
                      Install SamTill on this device
                    </h2>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowHelp(false)}
                  aria-label="Close installation guide"
                  className="h-10 w-10 rounded-xl border border-white/15 bg-white/5 text-slate-200 hover:bg-white/15 hover:text-white flex items-center justify-center transition cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="px-6 py-5 sm:px-7 sm:py-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm text-slate-600">
                  Run SamTill in its own standalone window with a taskbar or home screen icon.
                </p>
                <span className="text-xs text-slate-500">
                  Detected: <strong className="font-semibold text-[#0B1F3A]">{detectedGuide.shortLabel}</strong>
                </span>
              </div>

              {/* Platform Switcher */}
              <div
                role="tablist"
                aria-label="Select platform installation instructions"
                className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1"
              >
                {PLATFORM_INSTALL_GUIDES.map((guide) => {
                  const active = guide.id === selectedPlatform;
                  return (
                    <button
                      key={guide.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      aria-label={guide.label}
                      onClick={() => setSelectedPlatform(guide.id)}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-white text-[#0B1F3A] shadow-sm'
                          : 'text-slate-600 hover:text-[#0B1F3A]'
                      }`}
                    >
                      <PlatformTabIcon id={guide.id} />
                      <span className="truncate">
                        {guide.id === 'chrome-windows'
                          ? 'Chrome · Win'
                          : guide.id === 'edge-windows'
                            ? 'Edge · Win'
                            : guide.id === 'chrome-android'
                              ? 'Android'
                              : 'iPhone / iPad'}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Steps */}
              <div className="mt-5">
                <p className="text-xs font-bold text-slate-500">Steps for {activeGuide.label}</p>
                <ol className="mt-2.5 divide-y divide-slate-100">
                  {activeGuide.steps.map((step, index) => (
                    <li key={step} className="flex items-start gap-3 py-3 first:pt-1 last:pb-1">
                      <span className="mt-0.5 h-6 w-6 rounded-full bg-orange-50 text-amber-800 ring-1 ring-orange-200 text-xs font-extrabold tabular-nums flex items-center justify-center shrink-0">
                        {index + 1}
                      </span>
                      <span className="text-sm leading-relaxed text-slate-700">{step}</span>
                    </li>
                  ))}
                </ol>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
                <span>No browser tabs</span>
                <span aria-hidden="true">·</span>
                <span>Works identically to web POS</span>
                <span aria-hidden="true">·</span>
                <span>Sign in required each session</span>
              </div>
            </div>

            {/* Footer */}
            <div className="border-t border-slate-200 bg-slate-50 px-6 py-4 sm:px-7 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleCopyUrl}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:border-[#0B1F3A] hover:text-[#0B1F3A] transition cursor-pointer whitespace-nowrap"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700">POS link copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-slate-500" />
                    <span>Copy POS URL</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setShowHelp(false)}
                className="inline-flex items-center justify-center rounded-xl bg-[#0B1F3A] px-5 py-2 text-xs font-bold text-white hover:bg-[#142c50] transition cursor-pointer whitespace-nowrap"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
