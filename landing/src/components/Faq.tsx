import {getOsDisplayName} from '../../../src/lib/pwa';
import {Reveal} from './Reveal';
import {useUserOs} from './SmartInstallButton';

const FAQS: Array<{q: string; a: string}> = [
  {
    q: 'What is SamTill?',
    a: 'SamTill is a point-of-sale and retail management application by SamTeck Digital for supermarkets and shops in Ghana. It covers barcode checkout, product and category management, stock movement records, receipt printing, sales reporting and a customer-facing display.',
  },
  {
    q: 'How much does SamTill POS cost?',
    a: 'SamTill POS is offered under one clear 6-Month Subscription plan at GH₵500.00 as a single upfront payment. Everything is included — barcode POS, inventory Stock Book, receipt printing, staff accounts, and reports.',
  },
  {
    q: 'Is there automatic recurring billing?',
    a: 'No. Your GH₵500.00 payment is a single upfront payment covering 6 calendar months from activation. Nothing is deducted automatically after 6 months — you choose when to renew manually.',
  },
  {
    q: 'How do I pay and activate my shop?',
    a: 'Click PAY NOW on the Pricing page, sign in or create your SamTill customer account, and complete checkout securely with Moolre (Mobile Money or card). Once verified, your 6-month subscription activates immediately and you can open SamTill POS.',
  },
  {
    q: 'How do I register and download the Windows (.exe) installer?',
    a: 'Click Register to create your SamTill account, verify your email, and sign in to My Account to download SamTillPOS.exe for your cashier counter PC. USB/LAN thermal receipt printing, RJ11 cash drawer kick, and dual customer display are built in — no separate print-bridge terminal needed.',
  },
  {
    q: 'Can Owners and Super-Admins use SamTill on mobile devices?',
    a: 'Yes. While cashiers run SamTillPOS.exe on Windows counter PCs, Shop Owners and Super-Admins can install the SamTill Mobile/Web PWA on Android, iPhone, iPad, or laptop to update products, manage staff, and monitor live sales from anywhere.',
  },
  {
    q: 'What hardware do I need?',
    a: 'Install SamTillPOS.exe on Windows 10/11 counter PCs for direct USB or LAN thermal receipt printers, RJ11 cash drawers, barcode scanners, and second customer monitors. Owners and admins can monitor everything from any browser or mobile PWA.',
  },
  {
    q: 'What happens to my business data?',
    a: 'Your shop inventory, sales, and customer records live in your isolated multi-tenant workspace backed by PostgreSQL Row-Level Security and real-time cloud sync.',
  },
];

export default function Faq() {
  const os = useUserOs();
  const isWindows = os === 'windows';

  return (
    <section id="faq" className="bg-navy-950 py-20 lg:py-28">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
        <Reveal>
          <p className="text-sm font-bold uppercase tracking-widest text-amber-400">
            Frequently asked questions
          </p>
          <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
            Answers before you get started
          </h2>
        </Reveal>

        <div className="mt-10 grid grid-cols-1 gap-3 md:grid-cols-2">
          {FAQS.map((item, index) => (
            <Reveal key={item.q} delayMs={index * 50}>
              <details className="group h-full rounded-xl border border-navy-700 bg-navy-900/60 transition-colors open:border-amber-500/50">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-base font-semibold text-white [&::-webkit-details-marker]:hidden">
                  {item.q}
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    width="20"
                    height="20"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    className="shrink-0 text-amber-400 transition-transform duration-300 group-open:rotate-45"
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </summary>
                <p className="px-5 pb-5 text-sm leading-relaxed text-navy-200">{item.a}</p>
              </details>
            </Reveal>
          ))}
        </div>

        <Reveal delayMs={150}>
          <div className="mt-10 flex flex-col gap-4 rounded-2xl border border-amber-500/30 bg-navy-900/80 p-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-xs font-bold uppercase tracking-widest text-amber-400">
                Windows Counter PC &amp; Mobile PWA
              </p>
              <h3 className="mt-1 text-lg font-extrabold text-white">
                {isWindows
                  ? 'Register & Download SamTillPOS.exe'
                  : 'Install Mobile PWA or Open Web Workspace'}
              </h3>
              <p className="mt-1 text-sm text-navy-200">
                {isWindows
                  ? 'Create your account to download the Windows (.exe) till installer, or sign in to your account portal.'
                  : `Viewing on ${getOsDisplayName(os)} — install the Mobile App on your phone or sign in online. Open this page on a Windows PC to download SamTillPOS.exe.`}
              </p>
            </div>
            <div className="flex flex-wrap gap-3 shrink-0">
              {isWindows ? (
                <>
                  <a
                    href="#/register"
                    className="inline-flex items-center justify-center rounded-full bg-amber-600 px-6 py-3 text-sm font-bold text-white transition-colors hover:bg-amber-700"
                  >
                    Register to Download .exe
                  </a>
                  <a
                    href="#/account"
                    className="inline-flex items-center justify-center rounded-full border border-navy-500 px-5 py-3 text-sm font-bold text-white transition-colors hover:border-amber-400 hover:text-amber-300"
                  >
                    Download SamTillPOS.exe →
                  </a>
                </>
              ) : (
                <>
                  <a
                    href="#/download"
                    className="inline-flex items-center justify-center rounded-full bg-amber-600 px-6 py-3 text-sm font-bold text-white transition-colors hover:bg-amber-700"
                  >
                    Mobile Install Guide
                  </a>
                  <a
                    href="/app/login"
                    className="inline-flex items-center justify-center rounded-full border border-navy-500 px-5 py-3 text-sm font-bold text-white transition-colors hover:border-amber-400 hover:text-amber-300"
                  >
                    Open Web Login →
                  </a>
                </>
              )}
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
