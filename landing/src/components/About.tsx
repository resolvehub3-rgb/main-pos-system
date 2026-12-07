import type {ReactNode} from 'react';
import {SITE} from '../config/site';
import {navigateRoute} from '../lib/navigation';
import {Reveal} from './Reveal';

interface AboutCard {
  title: string;
  kicker: string;
  body: string;
  icon: ReactNode;
  cardClass: string;
  iconClass: string;
  kickerClass: string;
  titleClass: string;
  bodyClass: string;
}

const icon = (path: ReactNode) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    width="22"
    height="22"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {path}
  </svg>
);

const ABOUT_CARDS: AboutCard[] = [
  {
    title: 'Isolated Shop Workspaces',
    kicker: 'Security · Row-level isolation',
    body: 'Every business gets its own multi-tenant database workspace with PostgreSQL row-level data isolation.',
    icon: icon(
      <>
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
        <path d="m9 12 2 2 4-4" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-navy-950 via-navy-900 to-[#143058] border border-navy-700/90 shadow-xl shadow-navy-950/15 hover:border-amber-400/60',
    iconClass: 'bg-amber-500 text-white shadow-md shadow-amber-500/25',
    kickerClass: 'text-amber-300',
    titleClass: 'text-white',
    bodyClass: 'text-navy-100',
  },
  {
    title: 'Cashier & Owner Separation',
    kicker: 'Access · Role-scoped control',
    body: 'Cashiers work cleanly on the fast POS terminal with PIN access, while owners review profit, SMS reports, and stock.',
    icon: icon(
      <>
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-white via-[#fff9f2] to-amber-50/90 border border-amber-200/80 shadow-sm shadow-amber-900/5 hover:border-amber-400/80 hover:shadow-lg hover:shadow-amber-900/10',
    iconClass: 'bg-amber-600 text-white shadow-sm shadow-amber-600/25',
    kickerClass: 'text-amber-700',
    titleClass: 'text-navy-900',
    bodyClass: 'text-slate-600',
  },
  {
    title: 'Works During Internet Drops',
    kicker: 'Resilience · Offline-ready till',
    body: 'Offline-first local storage keeps active carts, till operations, and queued alerts safe if shop Wi-Fi flickers.',
    icon: icon(
      <>
        <path d="M5 12.55a11 11 0 0 1 14.08 0" />
        <path d="M1.42 9a16 16 0 0 1 21.16 0" />
        <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
        <path d="M12 20h.01" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-white via-[#f4fbf8] to-emerald-50/85 border border-emerald-200/80 shadow-sm shadow-emerald-950/5 hover:border-emerald-400/70 hover:shadow-lg hover:shadow-emerald-950/10',
    iconClass: 'bg-emerald-700 text-white shadow-sm shadow-emerald-700/20',
    kickerClass: 'text-emerald-800',
    titleClass: 'text-navy-900',
    bodyClass: 'text-slate-600',
  },
  {
    title: 'Simple 6-Month Pricing',
    kicker: 'Billing · GH₵500 upfront',
    body: 'One straightforward GH₵500.00 upfront payment for 6 full months of POS access and updates — no surprise fees.',
    icon: icon(
      <>
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <path d="M16 2v4M8 2v4M3 10h18" />
        <path d="m9 16 2 2 4-4" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-white via-[#f7fafe] to-navy-50/90 border border-navy-200/80 shadow-sm shadow-navy-900/5 hover:border-navy-400/70 hover:shadow-lg hover:shadow-navy-900/10',
    iconClass: 'bg-navy-900 text-amber-400 shadow-sm shadow-navy-900/20',
    kickerClass: 'text-navy-600',
    titleClass: 'text-navy-900',
    bodyClass: 'text-slate-600',
  },
];

export default function About() {
  return (
    <section
      id="about"
      className="relative border-t border-slate-200/80 bg-gradient-to-b from-white via-[#f5f8fc] to-[#eef3fa] py-20 lg:py-28"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-14">
          <Reveal className="lg:col-span-5">
            <p className="text-sm font-bold uppercase tracking-widest text-amber-700">
              About SamTill
            </p>
            <h2 className="mt-3 text-balance text-3xl font-extrabold tracking-tight text-navy-900 sm:text-4xl">
              Built in Ghana by {SITE.company} for real shop floors
            </h2>
            <p className="mt-5 text-lg leading-relaxed text-slate-600">
              {SITE.brand} is developed by {SITE.company} in Mamprobi, Accra. It is built for
              supermarkets, pharmacies, minimarts, and retail stores that need reliable barcode
              checkout, clear stock visibility, and accurate profit figures at the end of every
              trading day.
            </p>
            <p className="mt-4 text-base leading-relaxed text-slate-600">
              Instead of forcing shop owners onto complicated enterprise software or juggling
              spreadsheets, {SITE.brand} combines a dedicated Cashier Till, Shop Owner Dashboard,
              Stock Book ledger, thermal receipt printing, and automated owner SMS reporting into
              one installable web application.
            </p>

            <dl className="mt-8 grid grid-cols-3 gap-4 border-y border-navy-100 py-5">
              <div>
                <dt className="text-xs font-semibold text-slate-500">Built in</dt>
                <dd className="mt-1 text-base font-extrabold text-navy-900">Accra, GH</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-slate-500">Access plan</dt>
                <dd className="mt-1 text-base font-extrabold tabular-nums text-navy-900">
                  GH₵500 / 6 mo
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-slate-500">Owner alerts</dt>
                <dd className="mt-1 text-base font-extrabold text-amber-700">Shift &amp; Daily SMS</dd>
              </div>
            </dl>

            <div className="mt-8 flex flex-wrap gap-4">
              <a
                href="/pricing"
                onClick={(event) => {
                  event.preventDefault();
                  navigateRoute('/pricing');
                }}
                className="inline-flex items-center justify-center whitespace-nowrap rounded-full bg-amber-700 px-6 py-3 text-sm font-bold text-white shadow-md shadow-amber-700/20 transition-colors hover:bg-amber-800"
              >
                View 6-Month Plan — GH₵500.00
              </a>
              <a
                href="/download"
                onClick={(event) => {
                  event.preventDefault();
                  navigateRoute('/download');
                }}
                className="inline-flex items-center justify-center whitespace-nowrap rounded-full border-2 border-navy-900 px-6 py-3 text-sm font-bold text-navy-900 transition-colors hover:border-amber-600 hover:text-amber-700"
              >
                Install &amp; Download Guide
              </a>
            </div>
          </Reveal>

          <Reveal delayMs={120} className="lg:col-span-7">
            <div className="grid gap-5 sm:grid-cols-2">
              {ABOUT_CARDS.map((card) => (
                <article
                  key={card.title}
                  className={`flex h-full flex-col justify-between rounded-2xl p-7 transition duration-200 hover:-translate-y-0.5 ${card.cardClass}`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <span
                        className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${card.iconClass}`}
                      >
                        {card.icon}
                      </span>
                      <span className={`pt-1 text-right text-xs font-semibold ${card.kickerClass}`}>
                        {card.kicker}
                      </span>
                    </div>
                    <h3 className={`mt-5 text-lg font-extrabold tracking-tight ${card.titleClass}`}>
                      {card.title}
                    </h3>
                    <p className={`mt-2.5 text-sm leading-relaxed ${card.bodyClass}`}>{card.body}</p>
                  </div>
                </article>
              ))}
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
