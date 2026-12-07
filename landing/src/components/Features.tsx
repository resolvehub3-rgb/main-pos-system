import type {ReactNode} from 'react';
import {Reveal} from './Reveal';

interface Feature {
  title: string;
  kicker: string;
  body: string;
  icon: ReactNode;
  cardClass: string;
  iconClass: string;
  kickerClass: string;
  titleClass: string;
  bodyClass: string;
  dividerClass: string;
  colSpanClass: string;
  highlights?: Array<{label: string; detail: string}>;
  dark?: boolean;
}

/** Icons drawn inline so the site ships with no icon-font dependency. */
const icon = (path: ReactNode) => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    width="24"
    height="24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {path}
  </svg>
);

const FEATURES: Feature[] = [
  {
    title: 'Automated SMS financial reports',
    kicker: 'Owner alerts · Shift, daily & monthly',
    body: 'Receive verified SMS summaries directly on your phone whenever a cashier closes a shift, at the end of every trading day, and at month-end — including cash drawer surplus or shortage, payment breakdowns, expenses, and net profit.',
    icon: icon(
      <>
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />
        <path d="M8 12h.01M12 12h.01M16 12h.01" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-navy-950 via-navy-900 to-[#143058] border border-navy-700/90 shadow-xl shadow-navy-950/15 hover:border-amber-400/60',
    iconClass: 'bg-amber-500 text-white shadow-md shadow-amber-500/25',
    kickerClass: 'text-amber-300',
    titleClass: 'text-white',
    bodyClass: 'text-navy-100',
    dividerClass: 'border-white/15',
    colSpanClass: 'sm:col-span-2 lg:col-span-2',
    dark: true,
    highlights: [
      {
        label: 'Shift Closing SMS',
        detail: 'Opening cash, net sales, MoMo/card totals, and drawer variance',
      },
      {
        label: 'Daily Financial Summary',
        detail: 'Automated close-of-day revenue, expenses, and gross profit',
      },
      {
        label: 'Monthly Business Report',
        detail: 'Full month sales, expenses, and net profit sent to the owner',
      },
    ],
  },
  {
    title: 'Barcode checkout',
    kicker: 'Till speed · Cash, MoMo & card',
    body: 'Scan a barcode or search by name to ring up a sale, accept cash, MoMo or card, and close the sale in seconds.',
    icon: icon(
      <>
        <path d="M3 5v14M7 5v14M11 5v10M15 5v14M19 5v14" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-white via-[#fff9f2] to-amber-50/90 border border-amber-200/80 shadow-sm shadow-amber-900/5 hover:border-amber-400/80 hover:shadow-lg hover:shadow-amber-900/10',
    iconClass: 'bg-amber-600 text-white shadow-sm shadow-amber-600/25',
    kickerClass: 'text-amber-700',
    titleClass: 'text-navy-900',
    bodyClass: 'text-slate-600',
    dividerClass: 'border-amber-200/70',
    colSpanClass: '',
  },
  {
    title: 'Product management',
    kicker: 'Catalogue · Prices & cost',
    body: 'Keep a clean catalogue of products with prices, categories, units and cost — updated once and used at every till.',
    icon: icon(
      <>
        <path d="M21 8 12 3 3 8v8l9 5 9-5Z" />
        <path d="m3 8 9 5 9-5M12 13v8" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-white via-[#f7fafe] to-navy-50/90 border border-navy-200/80 shadow-sm shadow-navy-900/5 hover:border-navy-400/70 hover:shadow-lg hover:shadow-navy-900/10',
    iconClass: 'bg-navy-900 text-amber-400 shadow-sm shadow-navy-900/20',
    kickerClass: 'text-navy-600',
    titleClass: 'text-navy-900',
    bodyClass: 'text-slate-600',
    dividerClass: 'border-navy-200/70',
    colSpanClass: '',
  },
  {
    title: 'Stock movement records',
    kicker: 'Inventory · Daily Stock Book',
    body: 'A stock book that records opening stock, received, sales, returns and adjustments per product per day.',
    icon: icon(
      <>
        <path d="M4 19V5M4 19h16" />
        <path d="M8 15v-4M12 15V8M16 15v-6" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-white via-[#f4fbf8] to-emerald-50/85 border border-emerald-200/80 shadow-sm shadow-emerald-950/5 hover:border-emerald-400/70 hover:shadow-lg hover:shadow-emerald-950/10',
    iconClass: 'bg-emerald-700 text-white shadow-sm shadow-emerald-700/20',
    kickerClass: 'text-emerald-800',
    titleClass: 'text-navy-900',
    bodyClass: 'text-slate-600',
    dividerClass: 'border-emerald-200/70',
    colSpanClass: '',
  },
  {
    title: 'Receipt printing',
    kicker: 'Counter hardware · Thermal & reprint',
    body: 'Print a customer receipt the moment a sale is completed, with reprints available anytime from sales history.',
    icon: icon(
      <>
        <path d="M6 9V3h12v6" />
        <path d="M6 18H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2" />
        <path d="M6 14h12v7H6z" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-white via-[#f7f8fc] to-indigo-50/80 border border-indigo-200/75 shadow-sm shadow-indigo-950/5 hover:border-indigo-400/70 hover:shadow-lg hover:shadow-indigo-950/10',
    iconClass: 'bg-indigo-700 text-white shadow-sm shadow-indigo-700/20',
    kickerClass: 'text-indigo-800',
    titleClass: 'text-navy-900',
    bodyClass: 'text-slate-600',
    dividerClass: 'border-indigo-200/70',
    colSpanClass: '',
  },
  {
    title: 'Sales & profit reports',
    kicker: 'Analytics · Daily, weekly & monthly',
    body: 'See total sales, orders, gross profit, expenses and top-selling products across any date range — and export cleanly for your records.',
    icon: icon(
      <>
        <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z" />
        <path d="M14 3v6h6M8 17v-3M12 17v-6M16 17v-2" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-white via-[#f6f9fd] to-sky-50/90 border border-sky-200/80 shadow-sm shadow-sky-950/5 hover:border-sky-400/70 hover:shadow-lg hover:shadow-sky-950/10',
    iconClass: 'bg-sky-700 text-white shadow-sm shadow-sky-700/20',
    kickerClass: 'text-sky-800',
    titleClass: 'text-navy-900',
    bodyClass: 'text-slate-600',
    dividerClass: 'border-sky-200/80',
    colSpanClass: 'lg:col-span-2',
    highlights: [
      {
        label: 'Margin Visibility',
        detail: 'Live cost vs selling price profit tracking per product and day',
      },
      {
        label: 'Expense Ledger',
        detail: 'Record store expenses alongside shift cash drawer movements',
      },
      {
        label: 'Clean Exports',
        detail: 'Print-ready and PDF reports for owner review and accounting',
      },
    ],
  },
  {
    title: 'Customer-facing display',
    kicker: 'Dual screen · Live cart sync',
    body: 'Show the customer every scanned item and total due on a second screen while the cashier keeps ringing up.',
    icon: icon(
      <>
        <rect x="2" y="4" width="20" height="13" rx="2" />
        <path d="M8 21h8M12 17v4" />
      </>,
    ),
    cardClass:
      'bg-gradient-to-br from-white via-[#faf9f7] to-stone-100/90 border border-stone-200/90 shadow-sm shadow-stone-900/5 hover:border-amber-500/60 hover:shadow-lg hover:shadow-navy-900/10',
    iconClass: 'bg-navy-800 text-amber-300 shadow-sm shadow-navy-900/20',
    kickerClass: 'text-slate-600',
    titleClass: 'text-navy-900',
    bodyClass: 'text-slate-600',
    dividerClass: 'border-stone-200',
    colSpanClass: '',
  },
];

export default function Features() {
  return (
    <section
      id="features"
      className="relative border-y border-navy-100/80 bg-gradient-to-b from-[#eef3fa] via-[#f7f9fc] to-white py-20 lg:py-28"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal className="max-w-3xl">
          <p className="text-sm font-bold uppercase tracking-widest text-amber-700">Features</p>
          <h2 className="mt-3 text-balance text-3xl font-extrabold tracking-tight text-navy-900 sm:text-4xl">
            Everything a shop needs at the counter and behind it
          </h2>
          <p className="mt-4 text-lg leading-relaxed text-slate-600">
            Each capability below runs directly inside SamTill POS — from barcode checkout and stock
            records to automated SMS financial reports sent to the shop owner.
          </p>
        </Reveal>

        <div className="mt-14 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((feature, index) => (
            <Reveal
              key={feature.title}
              delayMs={index * 60}
              as="article"
              className={`h-full ${feature.colSpanClass}`}
            >
              <div
                className={`flex h-full flex-col justify-between rounded-2xl p-7 transition duration-200 hover:-translate-y-0.5 ${feature.cardClass}`}
              >
                <div>
                  <div className="flex items-start justify-between gap-4">
                    <span
                      className={`inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${feature.iconClass}`}
                    >
                      {feature.icon}
                    </span>
                    <span
                      className={`pt-1 text-right text-xs font-semibold tracking-wide ${feature.kickerClass}`}
                    >
                      {feature.kicker}
                    </span>
                  </div>

                  <h3 className={`mt-5 text-xl font-extrabold tracking-tight ${feature.titleClass}`}>
                    {feature.title}
                  </h3>
                  <p className={`mt-3 text-sm leading-relaxed sm:text-base ${feature.bodyClass}`}>
                    {feature.body}
                  </p>
                </div>

                {feature.highlights && (
                  <dl
                    className={`mt-6 grid gap-4 border-t pt-5 sm:grid-cols-3 ${feature.dividerClass}`}
                  >
                    {feature.highlights.map((item) => (
                      <div key={item.label}>
                        <dt
                          className={`text-xs font-bold tracking-wide ${
                            feature.dark ? 'text-amber-300' : 'text-navy-900'
                          }`}
                        >
                          {item.label}
                        </dt>
                        <dd
                          className={`mt-1 text-xs leading-relaxed ${
                            feature.dark ? 'text-navy-200' : 'text-slate-600'
                          }`}
                        >
                          {item.detail}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
