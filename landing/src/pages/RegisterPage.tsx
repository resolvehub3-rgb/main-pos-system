import {useEffect, useState, type ChangeEvent, type FormEvent} from 'react';
import AccountShell from '../components/account/AccountShell';
import GateNotice from '../components/account/GateNotice';
import StatusBanner, {type BannerTone} from '../components/account/StatusBanner';
import TextField from '../components/account/TextField';
import {COMMERCE} from '../config/commerce';
import {accountAvailability} from '../lib/availability';
import {registerAccount, type RegisterOutcome} from '../lib/authFlow';
import {getCommerceAuth} from '../lib/commerceClient';
import {nextRouteAfterSignIn} from '../lib/hashRoute';
import {loginHref, navigateTo} from '../lib/navigation';
import {createAuthProvider} from '../lib/supabaseAdapter';
import {useAccountSession} from '../lib/useAccountSession';
import {useCommerceConfig} from '../lib/useCommerceConfig';
import {useHashRoute} from '../lib/useHashRoute';
import {
  hasErrors,
  isOwnerStepComplete,
  validateOwnerStep,
  validateRegistration,
  validateShopStep,
  type FieldErrors,
  type RegistrationInput,
} from '../lib/validation';
import {notifySuperAdminOfRegistration} from '../lib/authFlow';

const EMPTY: RegistrationInput = {
  email: '',
  password: '',
  fullName: '',
  phone: '',
  shopName: '',
  shopAddress: '',
};

export default function RegisterPage() {
  const {ready: configReady, env: commerceEnv} = useCommerceConfig();
  const availability = accountAvailability(COMMERCE, commerceEnv);
  const route = useHashRoute();
  const {loading, account} = useAccountSession();
  const [step, setStep] = useState<1 | 2>(1);
  const [values, setValues] = useState<RegistrationInput>(EMPTY);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [banner, setBanner] = useState<{tone: BannerTone; message: string} | null>(null);

  const nextParam = route.params.get('next');
  const nextRoute = nextRouteAfterSignIn(route.params);

  useEffect(() => {
    if (!loading && account) {
      navigateTo(nextRoute);
    }
  }, [loading, account, nextRoute]);

  if (!configReady) {
    return (
      <AccountShell title="Create your SamTill account" subtitle="Customer registration">
        <p className="text-sm text-navy-700">Loading account service…</p>
      </AccountShell>
    );
  }

  if (!availability.available) {
    return (
      <AccountShell title="Create your SamTill account" subtitle="Customer registration">
        <GateNotice notice={availability.notice} actionHref="#/" actionLabel="Back to the website" />
      </AccountShell>
    );
  }

  const set = (field: keyof RegistrationInput) =>
    (event: ChangeEvent<HTMLInputElement>) => {
      const next = {...values, [field]: event.target.value};
      setValues(next);
      if (errors[field]) {
        const revalidated = validateRegistration(next);
        setErrors((current) => ({...current, [field]: revalidated[field]}));
      }
    };

  const handleOwnerFieldBlur = (field: 'fullName' | 'phone' | 'email' | 'password') => () => {
    const ownerErrors = validateOwnerStep(values);
    const val = values[field];
    if ((typeof val === 'string' && val.trim() !== '') || errors[field]) {
      setErrors((current) => ({...current, [field]: ownerErrors[field]}));
    }
  };

  const ownerDetailsComplete = isOwnerStepComplete(values);

  function handleContinueToShop() {
    if (!ownerDetailsComplete) return;
    setBanner(null);
    const ownerErrors = validateOwnerStep(values);
    if (hasErrors(ownerErrors)) {
      setErrors(ownerErrors);
      return;
    }
    setErrors({});
    setStep(2);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (step === 1) {
      handleContinueToShop();
      return;
    }

    setBanner(null);

    const client = getCommerceAuth();
    if (!client) {
      setBanner({tone: 'error', message: 'The account service is not configured on this site yet.'});
      return;
    }

    const ownerErrors = validateOwnerStep(values);
    if (hasErrors(ownerErrors)) {
      setErrors(ownerErrors);
      setStep(1);
      return;
    }

    const shopErrors = validateShopStep(values);
    if (hasErrors(shopErrors)) {
      setErrors(shopErrors);
      return;
    }

    setErrors({});
    setSubmitting(true);

    const normalizedShopLocation = (values.shopAddress ?? '').trim() || 'Accra, Ghana';
    const submission: RegistrationInput = {
      ...values,
      shopName: (values.shopName ?? '').trim(),
      shopAddress: normalizedShopLocation,
    };

    const verifyUrl = nextParam
      ? `${window.location.origin}/#/verify?next=${encodeURIComponent(nextParam)}`
      : `${window.location.origin}/#/verify`;

    const result: RegisterOutcome = await registerAccount(
      createAuthProvider(client),
      submission,
      {emailRedirectTo: verifyUrl},
    );

    if (result.status === 'pending_verification' || result.status === 'signed_in') {
      await notifySuperAdminOfRegistration({
        apiBase: commerceEnv.apiBase,
        userId: result.userId,
        email: submission.email,
        fullName: submission.fullName,
        phone: submission.phone,
        shopName: submission.shopName ?? '',
        shopAddress: submission.shopAddress,
      });
    }

    setSubmitting(false);

    switch (result.status) {
      case 'invalid_input': {
        setErrors(result.errors);
        if (result.errors.fullName || result.errors.phone || result.errors.email || result.errors.password) {
          setStep(1);
        }
        return;
      }
      case 'pending_verification':
        setValues(EMPTY);
        setStep(1);
        setBanner({
          tone: 'info',
          message: `${result.message} After your account is approved, you will receive an SMS with your My Account login link to download SamTill-POS-Setup.exe or open your Owner Dashboard.`,
        });
        return;
      case 'signed_in':
        setBanner({tone: 'success', message: result.message});
        window.setTimeout(() => navigateTo(nextRoute), 500);
        return;
      case 'duplicate_email':
        setBanner({tone: 'info', message: result.message});
        return;
      case 'error':
        setBanner({tone: 'error', message: result.message});
        return;
    }
  }

  return (
    <AccountShell
      title="Create your SamTill account"
      subtitle={
        nextParam === 'checkout'
          ? 'Register to activate your SamTill POS 6-Month Subscription.'
          : 'Register to download SamTillPOS.exe for Windows and manage your supermarket workspace.'
      }
      size="wide"
      framed={false}
      footer={
        <p>
          Already registered?{' '}
          <a
            href={
              nextParam === 'checkout'
                ? loginHref('/checkout')
                : nextParam === 'account'
                  ? loginHref('/account')
                  : '#/login'
            }
            className="font-bold text-amber-700 underline-offset-4 hover:underline"
          >
            Sign in →
          </a>
        </p>
      }
    >
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-stretch">
        {/* Left Column: 2-Section Registration Form */}
        <div className="flex flex-col justify-between rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 lg:col-span-7">
          <form onSubmit={handleSubmit} noValidate>
            {/* Section Progress Header */}
            <div className="mb-5 grid grid-cols-2 gap-2 rounded-2xl bg-slate-100 p-1.5 text-xs font-bold">
              <button
                type="button"
                onClick={() => {
                  if (step === 2) {
                    setErrors({});
                    setStep(1);
                  }
                }}
                className={`rounded-xl px-3 py-2 text-left transition-colors ${
                  step === 1
                    ? 'bg-white text-navy-950 shadow-sm cursor-default'
                    : 'text-slate-600 hover:text-navy-950 cursor-pointer'
                }`}
              >
                <span className="text-[11px] font-mono text-amber-700">1.</span> Shop Owner Details
              </button>
              <button
                type="button"
                disabled={step === 1}
                aria-disabled={step === 1}
                className={`rounded-xl px-3 py-2 text-left transition-colors ${
                  step === 2
                    ? 'bg-white text-navy-950 shadow-sm'
                    : 'cursor-not-allowed text-slate-400 opacity-80'
                }`}
              >
                <span className={`text-[11px] font-mono ${step === 2 ? 'text-amber-700' : 'text-slate-400'}`}>
                  2.
                </span>{' '}
                Setup Shop
              </button>
            </div>

            {banner && (
              <div className="mb-5">
                <StatusBanner tone={banner.tone}>{banner.message}</StatusBanner>
              </div>
            )}

            {step === 1 ? (
              <>
                <div className="border-b border-slate-100 pb-4">
                  <h2 className="text-lg font-extrabold tracking-tight text-navy-950">
                    Shop owner account details
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Enter your personal details and login credentials first.
                  </p>
                </div>

                <div className="mt-6 grid grid-cols-1 gap-x-5 gap-y-5 sm:grid-cols-2">
                  <TextField
                    id="register-name"
                    label="Full name"
                    type="text"
                    autoComplete="name"
                    required
                    placeholder="e.g. Yaw Boateng"
                    wrapperClassName="mt-0"
                    value={values.fullName}
                    onChange={set('fullName')}
                    onBlur={handleOwnerFieldBlur('fullName')}
                    error={errors.fullName}
                  />
                  <TextField
                    id="register-phone"
                    label="Owner phone number (for SMS alerts)"
                    type="tel"
                    autoComplete="tel"
                    required
                    placeholder="024 123 4567 or +233 24 123 4567"
                    wrapperClassName="mt-0"
                    value={values.phone}
                    onChange={set('phone')}
                    onBlur={handleOwnerFieldBlur('phone')}
                    error={errors.phone}
                  />
                  <TextField
                    id="register-email"
                    label="Email address"
                    type="email"
                    autoComplete="email"
                    required
                    placeholder="owner@supermarket.com"
                    wrapperClassName="mt-0"
                    value={values.email}
                    onChange={set('email')}
                    onBlur={handleOwnerFieldBlur('email')}
                    error={errors.email}
                  />
                  <TextField
                    id="register-password"
                    label="Password (at least 8 characters)"
                    type="password"
                    autoComplete="new-password"
                    required
                    placeholder="Create a strong password"
                    wrapperClassName="mt-0"
                    value={values.password}
                    onChange={set('password')}
                    onBlur={handleOwnerFieldBlur('password')}
                    error={errors.password}
                  />
                </div>

                <p className="mt-4 text-xs leading-relaxed text-slate-500">
                  Your owner phone number receives your approval SMS login link as well as daily,
                  monthly, and shift-closing sales alerts.
                </p>

                <button
                  type="button"
                  disabled={!ownerDetailsComplete}
                  onClick={handleContinueToShop}
                  className="mt-6 w-full rounded-full bg-amber-700 px-6 py-3.5 text-sm font-bold text-white shadow-sm transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500 cursor-pointer"
                >
                  Continue to Setup Shop →
                </button>
              </>
            ) : (
              <>
                <div className="border-b border-slate-100 pb-4">
                  <h2 className="text-lg font-extrabold tracking-tight text-navy-950">
                    Setup your supermarket / shop
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Add your store name and city to complete registration.
                  </p>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
                  <div className="text-navy-900">
                    <span className="font-bold">{values.fullName}</span>
                    <span className="mx-1.5 text-slate-400">·</span>
                    <span className="text-slate-600">{values.phone}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setErrors({});
                      setStep(1);
                    }}
                    className="font-bold text-amber-700 underline-offset-4 hover:underline cursor-pointer"
                  >
                    Edit personal details
                  </button>
                </div>

                <div className="mt-6 grid grid-cols-1 gap-5">
                  <TextField
                    id="register-shop-name"
                    label="Supermarket / Shop Name *"
                    type="text"
                    required
                    placeholder="e.g. Accra City Supermarket"
                    wrapperClassName="mt-0"
                    value={values.shopName ?? ''}
                    onChange={set('shopName')}
                    error={errors.shopName}
                  />
                  <TextField
                    id="register-shop-address"
                    label="Store Location / City"
                    type="text"
                    placeholder="Accra, Ghana"
                    wrapperClassName="mt-0"
                    value={values.shopAddress ?? ''}
                    onChange={set('shopAddress')}
                    error={errors.shopAddress}
                  />
                </div>

                <p className="mt-4 text-xs leading-relaxed text-slate-500">
                  Once submitted, our super-admin team will review and approve your registration,
                  and send an SMS with your My Account sign-in link to download{' '}
                  <span className="font-semibold text-navy-900">SamTill-POS-Setup.exe</span> or
                  access your Owner Dashboard.
                </p>

                <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setErrors({});
                      setStep(1);
                    }}
                    className="rounded-full border border-slate-300 bg-white px-6 py-3.5 text-sm font-bold text-navy-800 transition-colors hover:border-navy-400 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                  >
                    ← Back
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex-1 rounded-full bg-amber-700 px-6 py-3.5 text-sm font-bold text-white shadow-sm transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500 cursor-pointer"
                  >
                    {submitting ? 'Creating your account…' : 'Complete Registration'}
                  </button>
                </div>
              </>
            )}

            <p className="mt-4 text-xs leading-relaxed text-slate-500">
              Creating an account does not charge your card or mobile money wallet. Once signed in,
              you can download SamTill-POS-Setup.exe or manage your 6-Month Subscription.
            </p>
          </form>
        </div>

        {/* Right Column: Onboarding Overview & What Happens Next */}
        <aside className="flex flex-col justify-between rounded-3xl border border-navy-800 bg-gradient-to-br from-navy-950 via-navy-900 to-[#143058] p-7 text-white shadow-xl shadow-navy-950/15 sm:p-8 lg:col-span-5">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-amber-300">
              SamTill POS Account
            </p>
            <h2 className="mt-2 text-balance text-2xl font-extrabold tracking-tight text-white">
              What happens after you register
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-navy-100">
              Your customer account connects your store licence, Windows counter installer, mobile
              management app, and owner SMS sales reports in one place.
            </p>

            <ol className="mt-6 divide-y divide-white/15 border-t border-white/15">
              <li className="py-4">
                <p className="text-sm font-bold text-white">
                  <span className="mr-2 font-mono text-amber-400">01.</span>
                  Confirm your email address
                </p>
                <p className="mt-1 text-xs leading-relaxed text-navy-200">
                  Open the verification link sent to your inbox so only you can manage your shop
                  licence and downloads.
                </p>
              </li>
              <li className="py-4">
                <p className="text-sm font-bold text-white">
                  <span className="mr-2 font-mono text-amber-400">02.</span>
                  Install on desktop or mobile
                </p>
                <p className="mt-1 text-xs leading-relaxed text-navy-200">
                  Download SamTillPOS.exe on your Windows counter PC for thermal printing and cash
                  drawers, or install the Mobile App (PWA) on Android and iPhone.
                </p>
              </li>
              <li className="py-4 pb-0">
                <p className="text-sm font-bold text-white">
                  <span className="mr-2 font-mono text-amber-400">03.</span>
                  Activate 6-month access when ready
                </p>
                <p className="mt-1 text-xs leading-relaxed text-navy-200">
                  GH₵500.00 single upfront payment via Moolre Mobile Money, Visa, or Mastercard — no
                  automatic renewals or surprise charges.
                </p>
              </li>
            </ol>
          </div>

          <div className="mt-8 border-t border-white/15 pt-5 text-xs text-navy-200">
            <p className="font-semibold text-white">Built for Ghanaian supermarkets &amp; retail</p>
            <p className="mt-1 leading-relaxed">
              Offline-ready checkout, unique 5-digit cashier PINs, and automated owner SMS closing
              summaries.
            </p>
          </div>
        </aside>
      </div>
    </AccountShell>
  );
}
