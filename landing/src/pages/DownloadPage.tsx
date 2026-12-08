import {getOsDisplayName} from '../../../src/lib/pwa.ts';
import {PLATFORM_INSTALL_GUIDES} from '../../../src/lib/pwaInstall.ts';
import SmartInstallControl from '../components/SmartInstallControl';
import {useUserOs} from '../components/SmartInstallButton';
import {Reveal} from '../components/Reveal';
import {navigateMarketing} from '../lib/marketingRoute';

interface DownloadPageProps {
  onNavigate?: (path: string) => void;
}

export default function DownloadPage({onNavigate}: DownloadPageProps) {
  const os = useUserOs();
  const isWindows = os === 'windows';
  const go = (path: string) => {
    if (onNavigate) onNavigate(path);
    else navigateMarketing(path);
  };

  const windowsCard = (
    <Reveal delayMs={60}>
      <div className="mt-6 rounded-2xl border border-amber-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <span className="inline-flex items-center rounded-full bg-amber-100 px-3 py-1 text-xs font-bold uppercase tracking-wide text-amber-800">
              Cashier Counter PC · Windows 10 / 11 (.exe)
            </span>
            <h2 className="mt-2.5 text-xl font-extrabold text-navy-900">
              SamTillPOS.exe — Windows Desktop Installer
            </h2>
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-600">
              {isWindows
                ? 'Register and sign in to download the official Windows installer. Built-in ESC/POS receipt printing, automatic cash drawer kick, and secondary customer screen work out of the box — no terminal commands required.'
                : `SamTillPOS.exe requires a Windows 10/11 PC (detected: ${getOsDisplayName(os)}). Open this page on your Windows counter computer to register and download it.`}
            </p>
          </div>
          {isWindows ? (
            <div className="flex flex-wrap gap-3">
              <a
                href="#/register?next=account"
                onClick={() => go('/register?next=account')}
                className="inline-flex shrink-0 items-center justify-center rounded-full bg-amber-700 px-6 py-3 text-sm font-bold text-white transition-colors hover:bg-amber-800"
              >
                Register for .exe
              </a>
              <a
                href="#/account"
                onClick={() => go('/account')}
                className="inline-flex shrink-0 items-center justify-center rounded-full border-2 border-navy-900 px-5 py-3 text-sm font-bold text-navy-900 transition-colors hover:border-amber-700 hover:text-amber-700"
              >
                My Account Download →
              </a>
            </div>
          ) : (
            <div className="shrink-0 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-900">
              Available on Windows PCs Only (.exe)
            </div>
          )}
        </div>
      </div>
    </Reveal>
  );

  const mobilePwaCard = (
    <Reveal delayMs={80}>
      <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex flex-col gap-4 border-b border-slate-100 pb-6 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <span className="inline-flex items-center rounded-full bg-slate-100 px-3 py-1 text-xs font-bold uppercase tracking-wide text-slate-700">
              Shop Owners &amp; Super-Admins · Mobile &amp; Web PWA
            </span>
            <h2 className="mt-2.5 text-xl font-extrabold text-navy-900">
              Install PWA on Phone, Tablet, or Laptop
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Update products, monitor live sales, and manage accounts from your mobile device. Both
              the Windows desktop app and Mobile PWA sync to the exact same store data.
            </p>
          </div>
          <a
            href="/app/login"
            className="inline-flex shrink-0 items-center justify-center rounded-full bg-navy-900 px-6 py-3 text-sm font-bold text-white transition-colors hover:bg-navy-800"
          >
            Open POS / Owner Login
          </a>
        </div>

        <div className="mt-6">
          <SmartInstallControl variant="card" onNavigate={go} showGuideInline />
        </div>
      </div>
    </Reveal>
  );

  return (
    <section className="bg-slate-50 py-16 lg:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal className="max-w-3xl">
          <p className="text-sm font-bold uppercase tracking-widest text-amber-700">
            Desktop &amp; Mobile Install
          </p>
          <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-navy-900 sm:text-5xl">
            Windows (.exe) for Cashiers &amp; Mobile PWA for Owners
          </h1>
          <p className="mt-4 text-lg leading-relaxed text-slate-600">
            Install the Windows desktop app (<span className="font-mono text-base">.exe</span>) on
            your cashier counter PC for built-in USB/LAN thermal printing and cash drawer control,
            or install the Progressive Web App (PWA) on phones and tablets for Owners and
            Super-Admins.
          </p>
        </Reveal>

        <div className="mt-4">
          {isWindows ? (
            <>
              {windowsCard}
              {mobilePwaCard}
            </>
          ) : (
            <>
              {mobilePwaCard}
              {windowsCard}
            </>
          )}
        </div>

        <Reveal delayMs={140} className="mt-14">
          <h2 className="text-2xl font-extrabold tracking-tight text-navy-900">
            Step-by-Step Browser Installation Guides
          </h2>
          <p className="mt-2 text-base text-slate-600">
            Choose your device and browser below if your browser does not show an automatic install
            prompt.
          </p>

          <div className="mt-8 grid gap-6 md:grid-cols-2">
            {PLATFORM_INSTALL_GUIDES.map((guide) => (
              <article
                key={guide.id}
                className="flex h-full flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
              >
                <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-4">
                  <div>
                    <h3 className="text-lg font-extrabold text-navy-900">{guide.label}</h3>
                    <p className="text-xs font-semibold uppercase tracking-wider text-amber-700">
                      {guide.browserName} · {guide.osName}
                    </p>
                  </div>
                </div>

                <ol className="mt-4 flex-1 space-y-3 text-sm leading-relaxed text-slate-700">
                  {guide.steps.map((step, index) => (
                    <li key={step} className="flex items-start gap-3">
                      <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-navy-900 text-xs font-bold text-white">
                        {index + 1}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              </article>
            ))}
          </div>
        </Reveal>
      </div>
    </section>
  );
}
