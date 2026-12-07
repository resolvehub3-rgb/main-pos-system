import {useState} from 'react';
import {
  detectInstallPlatform,
  getOsDisplayName,
  promptInstall,
  type InstallPlatform,
} from '../../../src/lib/pwa';
import {SITE} from '../config/site';
import {Reveal} from './Reveal';
import {
  MOBILE_PLATFORMS,
  useDeviceCategory,
  usePwaInstallStatus,
  useUserOs,
} from './SmartInstallButton';

export default function DownloadSection() {
  const device = useDeviceCategory();
  const os = useUserOs();
  const isWindows = os === 'windows';
  const status = usePwaInstallStatus();
  const [selectedPlatform, setSelectedPlatform] = useState<InstallPlatform>(() => {
    if (typeof navigator === 'undefined') return 'chrome-android';
    const detected = detectInstallPlatform(navigator.userAgent);
    return detected === 'safari-ios' ? 'safari-ios' : 'chrome-android';
  });
  const [promptMessage, setPromptMessage] = useState<string | null>(null);

  async function handleMobileInstallClick() {
    setPromptMessage(null);
    if (status === 'installable') {
      const outcome = await promptInstall();
      if (outcome === 'dismissed') {
        setPromptMessage(
          'Installation was cancelled. Whenever you are ready, tap Install Mobile App again or follow the mobile steps below.',
        );
      } else if (outcome === 'unavailable') {
        setPromptMessage(
          'Automatic prompt is not active in this browser view. Follow your phone instructions below or tap Open SamTill Mobile App.',
        );
      }
      return;
    }
    setPromptMessage(
      'Follow the mobile browser instructions below to add SamTill to your home screen.',
    );
  }

  const windowsCard = (
    <Reveal delayMs={60}>
      <div className="rounded-2xl border border-amber-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex flex-col justify-between gap-6 md:flex-row md:items-center">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
              {isWindows
                ? 'Detected: Windows PC · Recommended Installer'
                : 'Windows Counter PC Only (.exe)'}
            </p>
            <h2 className="mt-2 text-xl font-extrabold text-navy-950">
              Download SamTillPOS.exe (Windows Desktop Installer)
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-slate-600">
              {isWindows
                ? 'Register your account to unlock and download the official Windows counter installer with built-in USB/LAN thermal receipt printing, RJ11 cash drawer kick, and dual customer display.'
                : `SamTillPOS.exe requires a Windows 10/11 counter PC (detected: ${getOsDisplayName(os)}). Open this page on your shop Windows PC to download and install it.`}
            </p>
          </div>
          {isWindows ? (
            <div className="flex flex-wrap gap-3 shrink-0">
              <a
                href="#/register?next=account"
                className="inline-flex items-center justify-center whitespace-nowrap rounded-full bg-amber-700 px-7 py-3.5 text-sm font-bold text-white transition-colors hover:bg-amber-800"
              >
                Register to Download .exe
              </a>
              <a
                href="#/login?next=account"
                className="inline-flex items-center justify-center whitespace-nowrap rounded-full border-2 border-navy-900 px-6 py-3.5 text-sm font-bold text-navy-900 transition-colors hover:border-amber-600 hover:text-amber-700"
              >
                Sign In to Download →
              </a>
            </div>
          ) : (
            <div className="shrink-0 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-900">
              Windows PC Required (.exe)
            </div>
          )}
        </div>
      </div>
    </Reveal>
  );

  const mobilePwaCard = (
    <Reveal delayMs={90}>
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex flex-col justify-between gap-6 md:flex-row md:items-center">
          <div>
            <p
              className={`text-xs font-bold uppercase tracking-wider ${
                status === 'installed' ? 'text-emerald-700' : 'text-navy-600'
              }`}
            >
              {device === 'mobile'
                ? status === 'installed'
                  ? 'Mobile App Installed on this device'
                  : 'Detected: Mobile Device · Mobile PWA'
                : 'Mobile Devices Only · Android & iPhone / iPad'}
            </p>
            <h2 className="mt-2 text-xl font-extrabold text-navy-950">
              {status === 'installed'
                ? 'SamTill Mobile App is installed and ready'
                : 'SamTill Mobile App (PWA) for Owners & Admins'}
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-slate-600">
              {device === 'mobile'
                ? 'Install SamTill on your phone or tablet so Shop Owners and Super-Admins can update products and monitor live shop sales anywhere.'
                : isWindows
                  ? 'The PWA app experience is dedicated to mobile phones and tablets. Visit this page on Android or iPhone to install it — Windows counter PCs use SamTillPOS.exe above.'
                  : 'Use the Web Login below on this computer, or visit this page on Android or iPhone to install the Mobile PWA using the steps below.'}
            </p>
          </div>

          <div className="flex flex-wrap gap-3 shrink-0">
            {device === 'mobile' ? (
              status === 'installed' ? (
                <a
                  href={SITE.webAppUrl}
                  className="inline-flex items-center justify-center whitespace-nowrap rounded-full bg-navy-900 px-7 py-3.5 text-sm font-bold text-white transition-colors hover:bg-navy-800"
                >
                  Open SamTill Mobile App
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleMobileInstallClick()}
                  className="inline-flex items-center justify-center whitespace-nowrap rounded-full bg-navy-900 px-7 py-3.5 text-sm font-bold text-white transition-colors hover:bg-navy-800"
                >
                  Install Mobile App
                </button>
              )
            ) : null}
            <a
              href="/app/login"
              className="inline-flex items-center justify-center whitespace-nowrap rounded-full border-2 border-navy-900 px-6 py-3.5 text-sm font-bold text-navy-900 transition-colors hover:border-amber-600 hover:text-amber-700"
            >
              Open Web Login →
            </a>
          </div>
        </div>

        {promptMessage && device === 'mobile' && (
          <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
            {promptMessage}
          </p>
        )}
      </div>
    </Reveal>
  );

  return (
    <section id="download" className="bg-slate-50 py-20 lg:py-28">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <Reveal>
          <p className="text-sm font-bold uppercase tracking-widest text-amber-700">
            Install &amp; Download
          </p>
          <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-navy-900 sm:text-4xl">
            {device === 'mobile'
              ? 'Install SamTill Mobile App on Your Phone'
              : isWindows
                ? 'Register to Download SamTillPOS.exe for Windows'
                : 'SamTill Web Login & Mobile App Install'}
          </h1>
          <p className="mt-4 max-w-3xl text-lg leading-relaxed text-slate-600">
            {device === 'mobile'
              ? 'Install the Progressive Web App (PWA) on Android or iPhone for Shop Owners and Super-Admins. Windows cashier counters use the dedicated SamTillPOS.exe desktop installer.'
              : isWindows
                ? 'Create your SamTill account and sign in to download the Windows desktop installer (.exe) for cashier counters. Mobile phones and tablets can install the Mobile App (PWA).'
                : `You are viewing SamTill on ${getOsDisplayName(os)}. Sign in to the web workspace or install the Mobile App (PWA) on Android or iPhone. SamTillPOS.exe is only available on Windows PCs.`}
          </p>
        </Reveal>

        <div className="mt-10 space-y-6">
          {!isWindows ? (
            <>
              {mobilePwaCard}
              {windowsCard}
            </>
          ) : (
            <>
              {windowsCard}
              {mobilePwaCard}
            </>
          )}
        </div>

        <Reveal delayMs={140}>
          <div className="mt-12">
            <h2 className="text-xl font-extrabold text-navy-900">
              Mobile PWA installation instructions
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              For Shop Owners and Super-Admins installing SamTill on mobile phones or tablets.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {MOBILE_PLATFORMS.map((platform) => (
                <button
                  key={platform.id}
                  type="button"
                  onClick={() => setSelectedPlatform(platform.id)}
                  className={`rounded-lg px-4 py-2 text-xs font-bold transition-colors ${
                    selectedPlatform === platform.id
                      ? 'bg-navy-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {platform.title}
                </button>
              ))}
            </div>

            <div className="mt-6 grid gap-6 md:grid-cols-2">
              {MOBILE_PLATFORMS.map((platform) => {
                const highlighted = platform.id === selectedPlatform;
                return (
                  <article
                    key={platform.id}
                    className={`rounded-2xl border bg-white p-6 transition-shadow ${
                      highlighted ? 'border-amber-500 shadow-md' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-base font-extrabold text-navy-900">{platform.title}</h3>
                      {highlighted && device === 'mobile' && (
                        <span className="text-xs font-semibold text-amber-800">
                          Detected for your phone
                        </span>
                      )}
                    </div>
                    <ol className="mt-4 space-y-2.5 text-sm text-slate-600">
                      {platform.steps.map((step, index) => (
                        <li key={step} className="flex items-start gap-2.5">
                          <span className="font-bold text-amber-700">{index + 1}.</span>
                          <span className="leading-relaxed">{step}</span>
                        </li>
                      ))}
                    </ol>
                  </article>
                );
              })}
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
