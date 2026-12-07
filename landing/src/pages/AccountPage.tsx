import {useEffect, useState} from 'react';
import AccountShell from '../components/account/AccountShell';
import GateNotice from '../components/account/GateNotice';
import StatusBanner, {type BannerTone} from '../components/account/StatusBanner';
import {COMMERCE} from '../config/commerce';
import {PACKAGES} from '../config/pricing';
import {SITE} from '../config/site';
import {accountAvailability, checkoutAvailability} from '../lib/availability';
import {resendConfirmation} from '../lib/authFlow';
import {
  approvalView,
  canRequestSetup,
  fetchApprovalStatus,
  fetchIsAdmin,
  hasOpenSetupRequest,
  requestSetup,
  subscribeToApproval,
  type ApprovalStatus,
} from '../lib/accountStatus';
import {getCommerceAuth} from '../lib/commerceClient';
import {
  fetchMyAccess,
  requestInstallerDownload,
  type AccessResult,
  type DownloadResult,
} from '../lib/checkoutClient';
import {navigateTo} from '../lib/navigation';
import {createAuthProvider} from '../lib/supabaseAdapter';
import {useAccountSession} from '../lib/useAccountSession';
import {useCommerceConfig} from '../lib/useCommerceConfig';
import {
  MOBILE_PLATFORMS,
  useDeviceCategory,
  usePwaInstallStatus,
  useUserOs,
} from '../components/SmartInstallButton';
import {getOsDisplayName, promptInstall} from '../../../src/lib/pwa';

/**
 * Signed-in customer account screen: identity, email-verification status,
 * the licence this account holds, how to get the app, and sign-out.
 *
 * Verification status is read from the session the provider returned — the
 * screen never states that an address is verified unless the provider says
 * so (`email_confirmed_at` present). Licence state comes from the server's
 * own GET /api/subscription answer, never from anything the browser computed.
 */

function planLabel(planCode: string | null): string {
  const match = planCode ? PACKAGES.find((pkg) => pkg.id === planCode) : undefined;
  return match ? `${match.productName} – ${match.name}` : planCode ?? 'SamTill POS – 6-Month Subscription';
}

export default function AccountPage() {
  const {ready: configReady, env: commerceEnv} = useCommerceConfig();
  const availability = accountAvailability(COMMERCE, commerceEnv);
  const checkout = checkoutAvailability(COMMERCE, commerceEnv);
  const {loading, account, session, signOut} = useAccountSession();
  const device = useDeviceCategory();
  const os = useUserOs();
  const isWindows = os === 'windows';
  const pwaStatus = usePwaInstallStatus();
  const [banner, setBanner] = useState<{tone: BannerTone; message: string} | null>(null);
  const [resending, setResending] = useState(false);
  const [access, setAccess] = useState<AccessResult | null>(null);

  const client = configReady ? getCommerceAuth() : null;
  const userId = account?.userId ?? '';
  // null = still loading; drives the waiting / approved / rejected screens.
  const [approval, setApproval] = useState<ApprovalStatus | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [setupState, setSetupState] = useState<'idle' | 'submitting' | 'done' | 'error'>('idle');
  const [setupNote, setSetupNote] = useState('');
  const [hasOpenRequest, setHasOpenRequest] = useState<boolean | null>(null);
  const [downloadingExe, setDownloadingExe] = useState(false);
  const [downloadState, setDownloadState] = useState<DownloadResult | null>(null);

  const accessToken = account?.accessToken ?? '';
  const apiBase = commerceEnv.apiBase;

  // Load the customer's approval status, then watch it live so the dashboard
  // unlocks (or a rejection appears) the instant an admin decides — no reload.
  useEffect(() => {
    if (!client || !userId) {
      setApproval(null);
      setIsAdmin(false);
      return;
    }
    let active = true;

    void fetchApprovalStatus(client, userId).then((result) => {
      if (!active) return;
      setApproval(result.ok ? result.status : 'unknown');
    });
    void fetchIsAdmin(client).then((value) => {
      if (active) setIsAdmin(value);
    });
    void hasOpenSetupRequest(client).then((value) => {
      if (active) setHasOpenRequest(value);
    });

    const unsubscribe = subscribeToApproval(client, userId, (status) => {
      if (active) setApproval(status);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, userId]);

  useEffect(() => {
    if (!accessToken) {
      setAccess(null);
      return;
    }
    let active = true;
    void fetchMyAccess({apiBase, accessToken}).then((result) => {
      if (active) setAccess(result);
    });
    return () => {
      active = false;
    };
  }, [accessToken, apiBase]);

  if (!configReady) {
    return (
      <AccountShell title="My account" subtitle="Customer accounts">
        <p className="text-sm text-navy-700">Loading account service…</p>
      </AccountShell>
    );
  }

  if (!availability.available) {
    return (
      <AccountShell title="My account" subtitle="Customer accounts">
        <GateNotice notice={availability.notice} actionHref="#/" actionLabel="Back to the website" />
      </AccountShell>
    );
  }

  if (loading) {
    return (
      <AccountShell title="My account" subtitle="Customer accounts">
        <p className="text-sm text-navy-700">Checking your session…</p>
      </AccountShell>
    );
  }

  if (!account) {
    return (
      <AccountShell
        title="My account"
        subtitle="Sign in to see your SamTill account."
        footer={
          <a href="#/register" className="font-semibold text-amber-700 underline-offset-4 hover:underline">
            Create an account →
          </a>
        }
      >
        <GateNotice
          notice="Sign in with your SamTill account to open this page."
          actionHref="#/login"
          actionLabel="Sign in"
        />
      </AccountShell>
    );
  }

  const sessionUserEmail = account.email ?? '';
  // The provider only sets email_confirmed_at once verification succeeded.
  const emailConfirmed = Boolean(session?.user?.email_confirmed_at);
  const view = approvalView(approval);

  async function handleResend() {
    if (!client || !sessionUserEmail) return;
    setResending(true);
    const result = await resendConfirmation(createAuthProvider(client), sessionUserEmail, {
      redirectTo: `${window.location.origin}/#/verify`,
    });
    setResending(false);
    setBanner({
      tone: result.status === 'sent' ? 'success' : 'error',
      message: result.message,
    });
  }

  async function handleSignOut() {
    await signOut();
    setBanner({tone: 'info', message: 'You have been signed out.'});
  }

  async function handleRequestSetup() {
    if (!client) return;
    setSetupState('submitting');
    const result = await requestSetup(client, setupNote);
    if (result.ok) {
      setSetupState('done');
      setHasOpenRequest(true);
    } else {
      setSetupState('error');
      setBanner({tone: 'error', message: result.message});
    }
  }

  async function handleDownloadWindowsExe() {
    if (!isWindows || !accessToken || downloadingExe) return;
    setDownloadingExe(true);
    setDownloadState(null);
    const result = await requestInstallerDownload({apiBase, accessToken});
    setDownloadingExe(false);
    setDownloadState(result);

    if (result.ok && typeof document !== 'undefined') {
      const link = document.createElement('a');
      link.href = result.downloadUrl;
      link.download = result.fileName;
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  }

  // --- Approval-gated screens ---------------------------------------------
  // A pending or rejected account never sees the dashboard or licence area.

  const signOutButton = (
    <button
      type="button"
      onClick={handleSignOut}
      className="mt-6 w-full rounded-full border border-slate-300 px-6 py-3 text-sm font-bold text-navy-800 transition-colors hover:border-navy-400 hover:bg-slate-50"
    >
      Sign out
    </button>
  );

  const verifyReminder = !emailConfirmed && (
    <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm leading-relaxed text-amber-900">
      Your email address has not been verified yet. Open the confirmation link we emailed you, or
      send it again.
      <button
        type="button"
        onClick={handleResend}
        disabled={resending}
        className="mt-3 block rounded-full bg-amber-700 px-5 py-2 text-xs font-bold text-white transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
      >
        {resending ? 'Sending…' : 'Resend confirmation email'}
      </button>
    </div>
  );

  if (view === 'loading') {
    return (
      <AccountShell title="My account" subtitle="Your SamTill customer account details.">
        {banner && <StatusBanner tone={banner.tone}>{banner.message}</StatusBanner>}
        <p className="text-sm text-navy-700">Checking your account status…</p>
        {signOutButton}
      </AccountShell>
    );
  }

  if (view === 'waiting') {
    return (
      <AccountShell
        title="My account"
        subtitle="Your SamTill customer account details."
        footer={
          <a href="#/" className="font-semibold text-navy-700 underline-offset-4 hover:underline">
            Back to the SamTill website
          </a>
        }
      >
        {banner && <StatusBanner tone={banner.tone}>{banner.message}</StatusBanner>}
        <dl className="mt-2 space-y-4 text-sm">
          <div>
            <dt className="font-bold text-navy-900">Email address</dt>
            <dd className="mt-0.5 text-navy-700">{sessionUserEmail || 'Not available'}</dd>
          </div>
        </dl>

        <div
          role="status"
          className="mt-5 rounded-xl border border-sky-300 bg-sky-50 p-5 text-sm leading-relaxed text-sky-900"
        >
          <p className="font-bold">Your account is waiting for approval.</p>
          <p className="mt-1">
            Thanks for registering. A member of the SamTeck Digital team will review your account
            shortly. You will receive an email the moment it is approved — this page updates
            automatically, so you can keep it open.
          </p>
        </div>

        {verifyReminder}

        <p className="mt-5 text-xs leading-relaxed text-slate-500">
          Need help sooner? Contact SamTeck Digital and we will help you get set up.
        </p>

        {signOutButton}
      </AccountShell>
    );
  }

  if (view === 'rejected') {
    return (
      <AccountShell
        title="My account"
        subtitle="Your SamTill customer account details."
        footer={
          <a href="#contact" className="font-semibold text-amber-700 underline-offset-4 hover:underline">
            Contact SamTeck Digital
          </a>
        }
      >
        {banner && <StatusBanner tone={banner.tone}>{banner.message}</StatusBanner>}
        <div
          role="status"
          className="mt-2 rounded-xl border border-red-300 bg-red-50 p-5 text-sm leading-relaxed text-red-900"
        >
          <p className="font-bold">Your account was not approved.</p>
          <p className="mt-1">
            This registration could not be approved. If you believe this is a mistake, or you would
            like to discuss a SamTill setup, please contact SamTeck Digital.
          </p>
        </div>
        {signOutButton}
      </AccountShell>
    );
  }

  if (view === 'unknown') {
    return (
      <AccountShell title="My account" subtitle="Your SamTill customer account details.">
        <GateNotice
          notice="We could not confirm your account status. Please contact SamTeck Digital and we will look into it."
          actionHref="#contact"
          actionLabel="Contact us"
        />
        {signOutButton}
      </AccountShell>
    );
  }

  // --- Approved: the full dashboard ---------------------------------------

  return (
    <AccountShell
      title="My account"
      subtitle="Your SamTill customer account details."
      footer={
        <a href="#/" className="font-semibold text-navy-700 underline-offset-4 hover:underline">
          Back to the SamTill website
        </a>
      }
    >
      {banner && <StatusBanner tone={banner.tone}>{banner.message}</StatusBanner>}

      <dl className="mt-2 space-y-4 text-sm">
        <div>
          <dt className="font-bold text-navy-900">Email address</dt>
          <dd className="mt-0.5 text-navy-700">{sessionUserEmail || 'Not available'}</dd>
        </div>
        <div>
          <dt className="font-bold text-navy-900">Email verification</dt>
          <dd className="mt-0.5">
            {emailConfirmed ? (
              <span className="inline-flex items-center rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold uppercase tracking-wide text-emerald-800">
                Verified
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-amber-100 px-3 py-1 text-xs font-bold uppercase tracking-wide text-amber-800">
                Not verified yet
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt className="font-bold text-navy-900">Account status</dt>
          <dd className="mt-0.5">
            <span className="inline-flex items-center rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold uppercase tracking-wide text-emerald-800">
              Approved
            </span>
          </dd>
        </div>
      </dl>

      {isAdmin && (
        <p className="mt-4 text-sm">
          <a href="#/admin" className="font-semibold text-amber-700 underline-offset-4 hover:underline">
            Open the admin approval dashboard →
          </a>
        </p>
      )}

      {!emailConfirmed && (
        <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm leading-relaxed text-amber-900">
          Your email address has not been verified yet. Check your inbox for the confirmation
          link, or send it again.
          <button
            type="button"
            onClick={handleResend}
            disabled={resending}
            className="mt-3 block rounded-full bg-amber-700 px-5 py-2 text-xs font-bold text-white transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
          >
            {resending ? 'Sending…' : 'Resend confirmation email'}
          </button>
        </div>
      )}

      {access?.ok && (access.entitlements.length > 0 || checkout.available) && (
        <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-5">
          <h2 className="text-sm font-bold text-navy-900">Your SamTill POS Subscription</h2>
          {access.entitlements.length === 0 ? (
            <>
              <p className="mt-1 text-sm text-navy-700">
                This account does not have an active 6-Month Subscription yet. Activate now for
                GH₵500.00 (single upfront payment for 6 months).
              </p>
              {checkout.available ? (
                <button
                  type="button"
                  onClick={() => navigateTo('/checkout?plan=samtill-6m')}
                  className="mt-3 rounded-full bg-amber-700 px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-amber-800"
                >
                  PAY NOW — GH₵500.00 →
                </button>
              ) : (
                <p className="mt-2 text-xs leading-relaxed text-slate-500">
                  Subscription details are listed on the Pricing page.
                </p>
              )}
            </>
          ) : (
            <ul className="mt-3 space-y-4">
              {access.entitlements.map((entitlement) => {
                const now = Date.now();
                const withinWindow =
                  entitlement.status === 'active' && Date.parse(entitlement.validTo) > now;
                const badge = withinWindow
                  ? {label: 'Active', classes: 'bg-emerald-100 text-emerald-800'}
                  : entitlement.status === 'revoked'
                    ? {label: 'Revoked', classes: 'bg-red-100 text-red-800'}
                    : {label: 'Expired', classes: 'bg-slate-200 text-slate-700'};
                return (
                  <li key={`${entitlement.planCode ?? entitlement.productCode}-${entitlement.validTo}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-bold text-navy-900">
                        {planLabel(entitlement.planCode)}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide ${badge.classes}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">
                      {withinWindow
                        ? 'Active subscription valid until '
                        : entitlement.status === 'revoked'
                          ? 'Subscription revoked on '
                          : 'Subscription expired on '}
                      {new Date(entitlement.validTo).toLocaleDateString('en-GH', {
                        day: 'numeric',
                        month: 'long',
                        year: 'numeric',
                      })}
                      .
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
          {access.ok &&
            access.entitlements.length > 0 &&
            access.entitlements.every(
              (entitlement) =>
                entitlement.status !== 'active' ||
                Date.parse(entitlement.validTo) <= Date.now(),
            ) &&
            checkout.available && (
              <button
                type="button"
                onClick={() => navigateTo('/checkout?plan=samtill-6m')}
                className="mt-4 rounded-full bg-amber-700 px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-amber-800"
              >
                Renew 6-Month Subscription (GH₵500.00) →
              </button>
            )}
        </div>
      )}

      {(() => {
        const windowsExeCard = (
          <div key="exe" className="mt-6 rounded-xl border border-amber-200 bg-amber-50/60 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-navy-900">
                SamTillPOS.exe — Windows Desktop Installer
              </h2>
              <span className="text-xs font-semibold text-amber-800">
                {isWindows ? 'Recommended for this PC' : 'Windows Counter PC Only'}
              </span>
            </div>
            <p className="mt-1.5 text-sm leading-relaxed text-navy-700">
              {isWindows
                ? 'Install this on your Windows counter computer. USB/LAN thermal receipt printing, RJ11 cash drawer kick, and dual customer display are built right in — no print-bridge command or Node.js setup needed.'
                : `SamTillPOS.exe requires a Windows 10/11 counter PC (detected: ${getOsDisplayName(os)}). Sign in on your shop Windows computer to download and install it.`}
            </p>

            {isWindows ? (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleDownloadWindowsExe()}
                  disabled={downloadingExe || !emailConfirmed}
                  className="inline-flex items-center justify-center rounded-full bg-amber-700 px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
                >
                  {downloadingExe ? 'Preparing download…' : 'Download SamTillPOS.exe'}
                </button>
                {!emailConfirmed && (
                  <span className="text-xs font-medium text-amber-800">
                    Confirm your email address above to unlock the installer download.
                  </span>
                )}
              </div>
            ) : (
              <p className="mt-4 rounded-lg border border-amber-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-amber-900">
                Windows PC Required — the .exe download button is hidden on {getOsDisplayName(os)} to avoid confusion.
              </p>
            )}

            {isWindows && downloadState && (
              <div
                role="status"
                className={`mt-4 rounded-lg border px-4 py-3 text-xs leading-relaxed ${
                  downloadState.ok
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                    : 'border-amber-300 bg-white text-amber-900'
                }`}
              >
                {downloadState.ok ? (
                  <div className="space-y-1.5">
                    <p className="font-bold">
                      Download ready: {downloadState.fileName} (v{downloadState.version})
                    </p>
                    <p>
                      If your download did not start automatically,{' '}
                      <a
                        href={downloadState.downloadUrl}
                        download={downloadState.fileName}
                        rel="noopener noreferrer"
                        className="font-bold underline"
                      >
                        click here to save SamTill-POS-Setup.exe
                      </a>
                      .
                    </p>
                  </div>
                ) : (
                  <p className="font-medium">{downloadState.message}</p>
                )}
              </div>
            )}
          </div>
        );

        const mobilePwaCard = (
          <div key="pwa" className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-navy-900">
                Mobile App (PWA) — Owners &amp; Super-Admins
              </h2>
              <span className="text-xs font-semibold text-slate-600">
                Mobile Devices Only (Android / iPhone)
              </span>
            </div>
            <p className="mt-1.5 text-sm text-navy-700">
              {device === 'mobile'
                ? 'Install the SamTill Mobile App on your phone or tablet to update products, manage staff, and monitor live sales from anywhere.'
                : isWindows
                  ? 'The installable PWA app is designed for mobile phones and tablets. On this Windows PC, download SamTillPOS.exe above or open the web workspace.'
                  : 'The installable PWA app is designed for mobile phones and tablets. On this computer, open the web workspace or follow the phone install steps below.'}
            </p>
            <div className="mt-3 flex flex-wrap gap-3">
              {device === 'mobile' && pwaStatus === 'installable' && (
                <button
                  type="button"
                  onClick={() => void promptInstall()}
                  className="inline-flex rounded-full bg-amber-700 px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-amber-800"
                >
                  Install Mobile App
                </button>
              )}
              <a
                href={SITE.webAppUrl}
                className="inline-flex rounded-full bg-navy-900 px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-navy-800"
              >
                Open Owner / Admin Workspace →
              </a>
              <a
                href="#/download"
                className="inline-flex rounded-full border border-slate-300 bg-white px-5 py-2.5 text-sm font-bold text-navy-800 transition-colors hover:border-navy-400"
              >
                Mobile Install Guide
              </a>
            </div>

            <div className="mt-4 grid gap-3 border-t border-slate-200 pt-4 sm:grid-cols-2">
              {MOBILE_PLATFORMS.map((platform) => (
                <div key={platform.id} className="rounded-lg border border-slate-200 bg-white p-3.5">
                  <p className="text-xs font-extrabold text-navy-900">{platform.title}</p>
                  <ol className="mt-2 space-y-1.5 text-xs text-slate-600">
                    {platform.steps.map((step, index) => (
                      <li key={step} className="flex items-start gap-2">
                        <span className="font-bold text-amber-700">{index + 1}.</span>
                        <span className="leading-relaxed">{step}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          </div>
        );

        return !isWindows
          ? [mobilePwaCard, windowsExeCard]
          : [windowsExeCard, mobilePwaCard];
      })()}

      <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-5">
        <h2 className="text-sm font-bold text-navy-900">Request setup</h2>
        {hasOpenRequest || setupState === 'done' ? (
          <p className="mt-1 text-sm leading-relaxed text-navy-700">
            Thanks — your setup request has been received. The SamTeck Digital team will be in
            touch to help you get SamTill running.
          </p>
        ) : (
          <>
            <p className="mt-1 text-sm text-navy-700">
              Want a hand getting started? Send us a note and we will help you set up SamTill.
            </p>
            <label htmlFor="setup-note" className="mt-3 block text-xs font-bold text-navy-800">
              Anything we should know? (optional)
            </label>
            <textarea
              id="setup-note"
              rows={3}
              value={setupNote}
              onChange={(event) => setSetupNote(event.target.value)}
              placeholder="e.g. We run a supermarket in Accra and need help adding products."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-navy-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
            />
            <button
              type="button"
              onClick={() => void handleRequestSetup()}
              disabled={setupState === 'submitting'}
              className="mt-3 rounded-full bg-amber-700 px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
            >
              {setupState === 'submitting' ? 'Sending…' : 'Request setup help'}
            </button>
          </>
        )}
      </div>

      <p className="mt-6 rounded-xl border border-slate-200 bg-white p-4 text-xs leading-relaxed text-slate-500">
        Your account holds your licence and account information. Creating an
        account does not activate a SamTill POS licence and does not commit you to any payment.
      </p>

      <button
        type="button"
        onClick={handleSignOut}
        className="mt-6 w-full rounded-full border border-slate-300 px-6 py-3 text-sm font-bold text-navy-800 transition-colors hover:border-navy-400 hover:bg-slate-50"
      >
        Sign out
      </button>
    </AccountShell>
  );
}
