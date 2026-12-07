import {useEffect, useState} from 'react';
import {COMMERCE} from '../config/commerce';
import {LICENCE_TERMS, SAMTILL_PLAN, SAMTILL_PLAN_CODE} from '../config/pricing';
import {checkoutAvailability} from '../lib/availability';
import {fetchPublishedPlans, formatMinorAmount, type PublishedPlan} from '../lib/checkoutClient';
import {navigateRoute, navigateTo} from '../lib/navigation';
import {useAccountSession} from '../lib/useAccountSession';
import {useCommerceConfig} from '../lib/useCommerceConfig';
import {Reveal} from './Reveal';

const CHECKOUT_PLAN_KEY = 'samtill_checkout_plan';

const ACTIVATION_STEPS = [
  {
    step: '01.',
    title: 'Sign in or create your shop account',
    detail: 'Use your SamTill customer account so your 6-month licence links directly to your store workspace.',
  },
  {
    step: '02.',
    title: 'Pay GH₵500.00 once via Moolre',
    detail: 'Complete checkout securely with Mobile Money, Visa, or Mastercard — verified automatically.',
  },
  {
    step: '03.',
    title: 'Launch your till & owner SMS alerts',
    detail: 'Add products, set cashier PINs, print receipts, and enable shift, daily, and monthly SMS summaries.',
  },
];

function usePublishedSinglePlan(enabled: boolean, apiBase: string): PublishedPlan | null {
  const [plan, setPlan] = useState<PublishedPlan | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void fetchPublishedPlans({apiBase}).then((result) => {
      if (!active || !result.ok) return;
      const match =
        result.plans.find((item) => item.code === SAMTILL_PLAN_CODE) ?? result.plans[0] ?? null;
      setPlan(match);
    });
    return () => {
      active = false;
    };
  }, [enabled, apiBase]);

  return plan;
}

export default function Pricing() {
  const {ready: configReady, env: commerceEnv} = useCommerceConfig();
  const checkout = checkoutAvailability(COMMERCE, commerceEnv);
  const published = usePublishedSinglePlan(configReady && checkout.available, commerceEnv.apiBase);
  const {account} = useAccountSession();

  const priceDisplay = published
    ? `${formatMinorAmount(published.amountMinor, published.currency)}${published.amountMinor % 100 === 0 ? '.00' : ''}`
    : `${SAMTILL_PLAN.currency}${SAMTILL_PLAN.price.toFixed(2)}`;

  const durationMonths = published?.intervalMonths ?? SAMTILL_PLAN.intervalMonths;

  function handlePayNow() {
    try {
      window.sessionStorage.setItem(CHECKOUT_PLAN_KEY, SAMTILL_PLAN.id);
    } catch {
      // sessionStorage optional
    }
    if (account) {
      navigateTo(`/checkout?plan=${SAMTILL_PLAN.id}`);
    } else {
      navigateTo(`/login?next=checkout`);
    }
  }

  return (
    <section
      id="pricing"
      className="relative border-t border-navy-100/80 bg-gradient-to-b from-[#eef3fa] via-[#f7f9fc] to-white py-20 lg:py-28"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal className="max-w-3xl">
          <p className="text-sm font-bold uppercase tracking-widest text-amber-700">Pricing</p>
          <h2 className="mt-3 text-balance text-3xl font-extrabold tracking-tight text-navy-900 sm:text-4xl">
            Simple, straightforward 6-month access
          </h2>
          <p className="mt-4 text-lg leading-relaxed text-slate-600">
            One plan with everything included — no tiers, no hidden charges, and no surprise monthly
            auto-debits.
          </p>
        </Reveal>

        <div className="mt-12 grid items-stretch gap-8 lg:grid-cols-2">
          <Reveal delayMs={60} className="h-full">
            <article className="flex h-full flex-col justify-between rounded-3xl border border-navy-700/90 bg-gradient-to-br from-navy-950 via-navy-900 to-[#143058] p-8 text-white shadow-2xl shadow-navy-950/20 sm:p-10">
              <div>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-widest text-amber-300">
                      {SAMTILL_PLAN.productName}
                    </p>
                    <h3 className="mt-1.5 text-2xl font-extrabold tracking-tight text-white">
                      {SAMTILL_PLAN.name}
                    </h3>
                  </div>
                  <span className="pt-1 text-xs font-bold tracking-wide text-amber-300">
                    {durationMonths} Months Access · All-Inclusive
                  </span>
                </div>

                <div className="mt-6 border-y border-white/15 py-6">
                  <div className="flex flex-wrap items-baseline gap-3">
                    <span className="text-5xl font-extrabold tracking-tight tabular-nums text-white">
                      {priceDisplay}
                    </span>
                    <span className="text-sm font-semibold text-navy-200">
                      / {SAMTILL_PLAN.durationLabel}
                    </span>
                  </div>
                  <p className="mt-2.5 text-sm font-semibold text-amber-300">
                    {SAMTILL_PLAN.paymentType} · Valid for {durationMonths} full calendar months
                  </p>
                </div>

                <p className="mt-6 text-base leading-relaxed text-navy-100">
                  {SAMTILL_PLAN.description}
                </p>

                <ul className="mt-6 space-y-3">
                  {SAMTILL_PLAN.features.map((feature) => (
                    <li
                      key={feature.label}
                      className="flex items-start gap-3 text-sm leading-relaxed text-navy-100"
                    >
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 20 20"
                        width="18"
                        height="18"
                        fill="currentColor"
                        className="mt-0.5 shrink-0 text-amber-400"
                      >
                        <path
                          fillRule="evenodd"
                          d="M16.7 5.3a1 1 0 0 1 0 1.4l-7.5 7.5a1 1 0 0 1-1.4 0l-3.5-3.5a1 1 0 1 1 1.4-1.4l2.8 2.8 6.8-6.8a1 1 0 0 1 1.4 0Z"
                          clipRule="evenodd"
                        />
                      </svg>
                      <span>
                        {feature.label}
                        {feature.detail ? ` — ${feature.detail}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-8 pt-2">
                <button
                  type="button"
                  onClick={handlePayNow}
                  className="inline-flex w-full items-center justify-center whitespace-nowrap rounded-full bg-amber-600 px-8 py-4 text-base font-extrabold tracking-wide text-white shadow-lg shadow-amber-600/30 transition-colors hover:bg-amber-500"
                >
                  PAY NOW — {priceDisplay}
                </button>

                <p className="mt-3 text-center text-xs text-navy-200">
                  Pay securely via Moolre (Mobile Money, Visa, Mastercard) · Instant verification
                </p>
              </div>
            </article>
          </Reveal>

          <Reveal delayMs={130} className="h-full">
            <div className="flex h-full flex-col gap-6">
              <article className="rounded-3xl border border-amber-200/80 bg-gradient-to-br from-white via-[#fff9f2] to-amber-50/90 p-7 shadow-sm shadow-amber-900/5 transition duration-200 hover:border-amber-400/75 hover:shadow-md sm:p-8">
                <div className="flex items-start justify-between gap-3">
                  <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-600 text-white shadow-sm shadow-amber-600/25">
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      width="21"
                      height="21"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" />
                    </svg>
                  </span>
                  <span className="pt-1 text-right text-xs font-semibold text-amber-800">
                    Activation · Instant setup
                  </span>
                </div>

                <h3 className="mt-4 text-xl font-extrabold tracking-tight text-navy-900">
                  How 6-month activation works
                </h3>

                <ol className="mt-5 divide-y divide-amber-200/70">
                  {ACTIVATION_STEPS.map((item) => (
                    <li key={item.step} className="py-3.5 first:pt-0 last:pb-0">
                      <p className="text-sm font-extrabold text-navy-900">
                        <span className="mr-1.5 font-mono text-amber-700">{item.step}</span>
                        {item.title}
                      </p>
                      <p className="mt-1 text-sm leading-relaxed text-slate-600">{item.detail}</p>
                    </li>
                  ))}
                </ol>
              </article>

              <article className="flex flex-1 flex-col justify-between rounded-3xl border border-navy-200/80 bg-gradient-to-br from-white via-[#f7fafe] to-navy-50/90 p-7 shadow-sm shadow-navy-900/5 transition duration-200 hover:border-navy-400/70 hover:shadow-md sm:p-8">
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-navy-900 text-amber-400 shadow-sm shadow-navy-900/20">
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        width="21"
                        height="21"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
                        <path d="M14 2v6h6M9 13h6M9 17h4" />
                      </svg>
                    </span>
                    <span className="pt-1 text-right text-xs font-semibold text-navy-600">
                      Billing policy · No auto-debit
                    </span>
                  </div>

                  <h3 className="mt-4 text-xl font-extrabold tracking-tight text-navy-900">
                    Subscription terms
                  </h3>

                  <ul className="mt-4 space-y-3 text-sm leading-relaxed text-slate-600">
                    <li className="flex items-start gap-2.5">
                      <span aria-hidden="true" className="mt-0.5 font-bold text-amber-700">
                        •
                      </span>
                      <span>{LICENCE_TERMS.summary}</span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <span aria-hidden="true" className="mt-0.5 font-bold text-amber-700">
                        •
                      </span>
                      <span>{LICENCE_TERMS.noAutoRenewal}</span>
                    </li>
                    <li className="flex items-start gap-2.5">
                      <span aria-hidden="true" className="mt-0.5 font-bold text-amber-700">
                        •
                      </span>
                      <span>{LICENCE_TERMS.renewalNote}</span>
                    </li>
                  </ul>
                </div>

                <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-navy-200/70 pt-5 text-sm">
                  <span className="font-medium text-slate-600">
                    Questions before paying?
                  </span>
                  <div className="flex flex-wrap items-center gap-4">
                    <a
                      href="/download"
                      onClick={(event) => {
                        event.preventDefault();
                        navigateRoute('/download');
                      }}
                      className="whitespace-nowrap font-bold text-navy-900 underline decoration-navy-300 underline-offset-4 transition-colors hover:text-amber-700 hover:decoration-amber-500"
                    >
                      Install guide
                    </a>
                    <a
                      href="/contact"
                      onClick={(event) => {
                        event.preventDefault();
                        navigateRoute('/contact');
                      }}
                      className="whitespace-nowrap font-bold text-amber-700 underline decoration-amber-400 underline-offset-4 transition-colors hover:text-amber-800"
                    >
                      Talk to SamTeck Digital →
                    </a>
                  </div>
                </div>
              </article>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
