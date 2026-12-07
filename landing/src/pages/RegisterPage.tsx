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
  validateRegistration,
  type FieldErrors,
  type RegistrationInput,
} from '../lib/validation';

const EMPTY: RegistrationInput = {email: '', password: '', fullName: '', phone: ''};

export default function RegisterPage() {
  const {ready: configReady, env: commerceEnv} = useCommerceConfig();
  const availability = accountAvailability(COMMERCE, commerceEnv);
  const route = useHashRoute();
  const {loading, account} = useAccountSession();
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

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setBanner(null);

    const client = getCommerceAuth();
    if (!client) {
      setBanner({tone: 'error', message: 'The account service is not configured on this site yet.'});
      return;
    }

    const clientErrors = validateRegistration(values);
    if (hasErrors(clientErrors)) {
      setErrors(clientErrors);
      return;
    }
    setErrors({});
    setSubmitting(true);

    const verifyUrl = nextParam
      ? `${window.location.origin}/#/verify?next=${encodeURIComponent(nextParam)}`
      : `${window.location.origin}/#/verify`;

    const result: RegisterOutcome = await registerAccount(
      createAuthProvider(client),
      values,
      {emailRedirectTo: verifyUrl},
    );
    setSubmitting(false);

    switch (result.status) {
      case 'invalid_input':
        setErrors(result.errors);
        return;
      case 'pending_verification':
        setValues(EMPTY);
        setBanner({
          tone: 'info',
          message: `${result.message} After confirming your email and approval, you can sign in to download SamTillPOS.exe or manage your 6-Month Subscription.`,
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
          : 'Register to download SamTillPOS.exe for Windows and manage your 6-Month Subscription.'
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
        {/* Left Column: Registration Form with 2-Column Field Grid */}
        <div className="flex flex-col justify-between rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 lg:col-span-7">
          <form onSubmit={handleSubmit} noValidate>
            <div className="border-b border-slate-100 pb-4">
              <h2 className="text-lg font-extrabold tracking-tight text-navy-950">
                Shop owner account details
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Enter your contact and login details below to create your customer account.
              </p>
            </div>

            {banner && (
              <div className="mt-5">
                <StatusBanner tone={banner.tone}>{banner.message}</StatusBanner>
              </div>
            )}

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
                error={errors.password}
              />
            </div>

            <p className="mt-4 text-xs leading-relaxed text-slate-500">
              Owner phone number is required and automatically powers your SamTill POS daily,
              monthly, and shift-closing SMS alerts.
            </p>

            <button
              type="submit"
              disabled={submitting}
              className="mt-6 w-full rounded-full bg-amber-700 px-6 py-3.5 text-sm font-bold text-white shadow-sm transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500 cursor-pointer"
            >
              {submitting ? 'Creating your account…' : 'Create account'}
            </button>

            <p className="mt-4 text-xs leading-relaxed text-slate-500">
              Creating an account does not charge your card or mobile money wallet. Once signed in,
              you can activate your 6-Month Subscription (GH₵500.00) or check your billing status.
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
