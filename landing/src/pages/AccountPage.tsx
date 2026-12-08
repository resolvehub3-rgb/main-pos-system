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
import {ensureProvisionedShop} from '../lib/shopProvisioning';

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
  const [copiedAccountLink, setCopiedAccountLink] = useState(false);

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

  useEffect(() => {
    if (!client || !userId || approval !== 'approved') return;
    void ensureProvisionedShop(client);
  }, [client, userId, approval]);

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
          actionHref="#/login?next=account"
          actionLabel="Sign in"
        />
      </AccountShell>
    );
  }

  const sessionUserEmail = account.email ?? '';
  const userMeta = (session?.user?.user_metadata ?? {}) as Record<string, unknown>;
  const registeredShopName =
    typeof userMeta.shop_name === 'string' && userMeta.shop_name.trim() !== ''
      ? userMeta.shop_name.trim()
      : null;
  const registeredShopAddress =
    typeof userMeta.shop_address === 'string' && userMeta.shop_address.trim() !== ''
      ? userMeta.shop_address.trim()
      : null;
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

  async function handleCopyAccountLoginLink() {
    if (typeof window === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/#/login?next=account`);
      setCopiedAccountLink(true);
      window.setTimeout(() => setCopiedAccountLink(false), 2200);
    } catch {
      // Clipboard blocked in restricted contexts — ignore cleanly.
    }
  }

  // --- Approval-gated screens ---------------------------------------------
  // A pending or rejected account never sees the dashboard or licence area.

  const signOutButton = (
    <button
      type="button"
      onClick={handleSignOut}
      className="mt-6 w-full rounded-full border border-slate-300 bg-white px-6 py-3 text-sm font-bold text-navy-800 transition-colors hover:border-navy-400 hover:bg-slate-50 cursor-pointer"
    >
      Sign out
    </button>
  );

  const verifyReminder = !emailConfirmed && (
    <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm leading-relaxed text-amber-950">
      <p className="font-bold">Email verification pending</p>
      <p className="mt-1 text-amber-900">
        Your email address has not been verified yet. Open the confirmation link we emailed you, or
        request a fresh email below.
      </p>
      <button
        type="button"
        onClick={handleResend}
        disabled={resending}
        className="mt-3.5 inline-flex rounded-full bg-amber-700 px-5 py-2.5 text-xs font-bold text-white transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500 cursor-pointer"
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
        size="wide"
        framed={false}
        footer={
          <a href="#/" className="font-semibold text-navy-700 underline-offset-4 hover:underline">
            Back to the SamTill website
          </a>
        }
      >
        {banner && (
          <div className="mb-6">
            <StatusBanner tone={banner.tone}>{banner.message}</StatusBanner>
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 lg:col-span-5">
            <h2 className="text-base font-extrabold tracking-tight text-navy-950">
              Account overview
            </h2>
            <dl className="mt-4 divide-y divide-slate-100 text-sm">
              {registeredShopName && (
                <div className="py-3 first:pt-0">
                  <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Supermarket / Shop Name
                  </dt>
                  <dd className="mt-1 font-semibold text-navy-900">
                    {registeredShopName}
                    {registeredShopAddress ? ` · ${registeredShopAddress}` : ''}
                  </dd>
                </div>
              )}
              <div className="py-3 first:pt-0">
                <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Email address
                </dt>
                <dd className="mt-1 font-semibold text-navy-900 break-all">
                  {sessionUserEmail || 'Not available'}
                </dd>
              </div>
              <div className="py-3">
                <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Review status
                </dt>
                <dd className="mt-1 font-semibold text-sky-800">Waiting for approval</dd>
              </div>
              <div className="py-3 last:pb-0">
                <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Email verification
                </dt>
                <dd className="mt-1 font-semibold text-navy-900">
                  {emailConfirmed ? 'Verified' : 'Not verified yet'}
                </dd>
              </div>
            </dl>
            {signOutButton}
          </div>

          <div className="space-y-6 lg:col-span-7">
            <div
              role="status"
              className="rounded-3xl border border-sky-200 bg-sky-50/90 p-6 text-sm leading-relaxed text-sky-950 sm:p-8"
            >
              <p className="text-base font-extrabold text-sky-950">
                Your account is waiting for approval.
              </p>
              <p className="mt-2 text-sky-900">
                Thanks for registering. Our super-admin team will review your account shortly and
                send an SMS to your owner number with a My Account login link so you can download{' '}
                SamTill-POS-Setup.exe or open your Owner Dashboard.
              </p>
              <p className="mt-4 text-xs text-sky-800">
                Need help sooner? Contact SamTeck Digital and we will help you get set up.
              </p>
            </div>
            {verifyReminder}
          </div>
        </div>
      </AccountShell>
    );
  }

  if (view === 'rejected') {
    return (
      <AccountShell
        title="My account"
        subtitle="Your SamTill customer account details."
        size="wide"
        framed={false}
        footer={
          <a href="#contact" className="font-semibold text-amber-700 underline-offset-4 hover:underline">
            Contact SamTeck Digital
          </a>
        }
      >
        {banner && (
          <div className="mb-6">
            <StatusBanner tone={banner.tone}>{banner.message}</StatusBanner>
          </div>
        )}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 lg:col-span-5">
            <h2 className="text-base font-extrabold tracking-tight text-navy-950">
              Account overview
            </h2>
            <dl className="mt-4 divide-y divide-slate-100 text-sm">
              <div className="py-3 first:pt-0">
                <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Email address
                </dt>
                <dd className="mt-1 font-semibold text-navy-900 break-all">
                  {sessionUserEmail || 'Not available'}
                </dd>
              </div>
              <div className="py-3 last:pb-0">
                <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Account status
                </dt>
                <dd className="mt-1 font-semibold text-red-700">Not approved</dd>
              </div>
            </dl>
            {signOutButton}
          </div>
          <div
            role="status"
            className="rounded-3xl border border-red-200 bg-red-50 p-6 text-sm leading-relaxed text-red-900 sm:p-8 lg:col-span-7"
          >
            <p className="text-base font-extrabold">Your account was not approved.</p>
            <p className="mt-2">
              This registration could not be approved. If you believe this is a mistake, or you
              would like to discuss a SamTill setup, please contact SamTeck Digital.
            </p>
          </div>
        </div>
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

  // --- Approved: the full two-column customer dashboard ------------------

  const windowsExeCard = (
    <article
      key="exe"
      className="rounded-3xl border border-amber-200/90 bg-gradient-to-br from-white via-[#fffaf4] to-amber-50/70 p-6 shadow-sm sm:p-7"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-amber-200/70 pb-4">
        <h2 className="text-lg font-extrabold tracking-tight text-navy-950">
          SamTillPOS.exe — Windows Desktop Installer
        </h2>
        <span className="text-xs font-bold text-amber-800">
          {isWindows ? 'Recommended for this PC' : 'Windows Counter PC Only'}
        </span>
      </div>

      <p className="mt-4 text-sm leading-relaxed text-navy-700">
        {isWindows
          ? 'Install this on your Windows counter computer. USB/LAN thermal receipt printing, RJ11 cash drawer kick, and dual customer display are built right in — or open this page on your cashier Windows PC, sign in, and download it directly there.'
          : `SamTillPOS.exe runs on a Windows 10/11 cashier computer (detected: ${getOsDisplayName(os)}). Open the website on your cashier Windows PC, sign in to My Account, and click Download to install and run the .exe file.`}
      </p>

      {isWindows ? (
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void handleDownloadWindowsExe()}
            disabled={downloadingExe || !emailConfirmed}
            className="inline-flex items-center justify-center rounded-full bg-amber-700 px-6 py-3 text-sm font-bold text-white transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 cursor-pointer"
          >
            {downloadingExe ? 'Preparing download…' : 'Download SamTill-POS-Setup.exe'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopyAccountLoginLink()}
            className="inline-flex items-center justify-center rounded-full border border-slate-300 bg-white px-4 py-3 text-xs font-bold text-navy-800 transition-colors hover:border-navy-400 hover:bg-slate-50 cursor-pointer"
          >
            {copiedAccountLink ? '✓ My Account link copied' : 'Copy My Account link for cashier PC'}
          </button>
          {!emailConfirmed && (
            <span className="text-xs font-medium text-amber-800">
              Confirm your email address to unlock the installer download.
            </span>
          )}
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-white px-4 py-3 text-xs text-amber-900">
          <span className="font-semibold">
            Open <span className="font-mono">{typeof window !== 'undefined' ? `${window.location.origin}/#/login?next=account` : '#/login?next=account'}</span> on your Windows cashier PC to download and run SamTill-POS-Setup.exe.
          </span>
          <button
            type="button"
            onClick={() => void handleCopyAccountLoginLink()}
            className="shrink-0 rounded-full border border-amber-300 bg-amber-50 px-3.5 py-1.5 font-bold text-amber-900 transition-colors hover:bg-amber-100 cursor-pointer"
          >
            {copiedAccountLink ? '✓ Copied' : 'Copy login link'}
          </button>
        </div>
      )}

      {isWindows && downloadState && (
        <div
          role="status"
          className={`mt-4 rounded-xl border px-4 py-3 text-xs leading-relaxed ${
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
    </article>
  );

  const mobilePwaCard = (
    <article
      key="pwa"
      className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-7"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-4">
        <h2 className="text-lg font-extrabold tracking-tight text-navy-950">
          Mobile App (PWA) — Owners &amp; Super-Admins
        </h2>
        <span className="text-xs font-bold text-slate-600">
          Android &amp; iPhone
        </span>
      </div>

      <p className="mt-4 text-sm leading-relaxed text-navy-700">
        {device === 'mobile'
          ? 'Install the SamTill Mobile App on your phone or tablet to update products, manage staff, and monitor live sales from anywhere.'
          : isWindows
            ? 'The installable PWA app is designed for mobile phones and tablets. On this Windows PC, download SamTillPOS.exe above or open the web workspace.'
            : 'The installable PWA app is designed for mobile phones and tablets. On this computer, open the web workspace or follow the phone install steps below.'}
      </p>

      <div className="mt-5 flex flex-wrap gap-3">
        {device === 'mobile' && pwaStatus === 'installable' && (
          <button
            type="button"
            onClick={() => void promptInstall()}
            className="inline-flex rounded-full bg-amber-700 px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-amber-800 cursor-pointer"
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
          className="inline-flex rounded-full border border-slate-300 bg-white px-5 py-2.5 text-sm font-bold text-navy-800 transition-colors hover:border-navy-400 hover:bg-slate-50"
        >
          Mobile Install Guide
        </a>
      </div>

      <div className="mt-6 grid gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2">
        {MOBILE_PLATFORMS.map((platform) => (
          <div key={platform.id} className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4">
            <p className="text-xs font-extrabold tracking-wide text-navy-950">{platform.title}</p>
            <ol className="mt-2.5 space-y-2 text-xs text-slate-600">
              {platform.steps.map((step, index) => (
                <li key={step} className="flex items-start gap-2">
                  <span className="font-bold tabular-nums text-amber-700">{index + 1}.</span>
                  <span className="leading-relaxed">{step}</span>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </article>
  );

  const orderedInstallerCards = !isWindows
    ? [mobilePwaCard, windowsExeCard]
    : [windowsExeCard, mobilePwaCard];

  return (
    <AccountShell
      title="My account"
      subtitle="Your SamTill customer account details."
      size="wide"
      framed={false}
      footer={
        <a href="#/" className="font-semibold text-navy-700 underline-offset-4 hover:underline">
          Back to the SamTill website
        </a>
      }
    >
      {banner && (
        <div className="mb-6">
          <StatusBanner tone={banner.tone}>{banner.message}</StatusBanner>
        </div>
      )}

      {!emailConfirmed && <div className="mb-6">{verifyReminder}</div>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        {/* Left Column: Customer Profile, Subscription & Setup Support */}
        <div className="space-y-6 lg:col-span-5">
          {/* Customer Details Card */}
          <article className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-7">
            <div className="flex items-baseline justify-between gap-2 border-b border-slate-100 pb-4">
              <h2 className="text-lg font-extrabold tracking-tight text-navy-950">
                Customer details
              </h2>
              <span className="text-xs font-bold text-emerald-700">
                Approved
              </span>
            </div>

            <dl className="mt-4 divide-y divide-slate-100 text-sm">
              {registeredShopName && (
                <div className="py-3.5 first:pt-0">
                  <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Supermarket / Shop Name
                  </dt>
                  <dd className="mt-1 font-semibold text-navy-900">
                    {registeredShopName}
                    {registeredShopAddress ? (
                      <span className="block text-xs font-medium text-slate-500">
                        {registeredShopAddress}
                      </span>
                    ) : null}
                  </dd>
                </div>
              )}
              <div className="py-3.5 first:pt-0">
                <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Email address
                </dt>
                <dd className="mt-1 font-semibold text-navy-900 break-all">
                  {sessionUserEmail || 'Not available'}
                </dd>
              </div>

              <div className="grid grid-cols-2 gap-4 py-3.5">
                <div>
                  <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Verification
                  </dt>
                  <dd className="mt-1 flex items-center gap-1.5 font-semibold">
                    {emailConfirmed ? (
                      <span className="text-emerald-700">✓ Verified</span>
                    ) : (
                      <span className="text-amber-700">Not verified yet</span>
                    )}
                  </dd>
                </div>

                <div>
                  <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Account status
                  </dt>
                  <dd className="mt-1 font-semibold text-emerald-700">Approved</dd>
                </div>
              </div>
            </dl>

            {isAdmin && (
              <div className="mt-3 border-t border-slate-100 pt-4 text-sm">
                <a
                  href="#/admin"
                  className="font-bold text-amber-700 underline-offset-4 hover:underline"
                >
                  Open the admin approval dashboard →
                </a>
              </div>
            )}

            <button
              type="button"
              onClick={handleSignOut}
              className="mt-6 w-full rounded-full border border-slate-300 bg-white px-6 py-3 text-sm font-bold text-navy-800 transition-colors hover:border-navy-400 hover:bg-slate-50 cursor-pointer"
            >
              Sign out
            </button>
          </article>

          {/* Subscription Card */}
          {access?.ok && (access.entitlements.length > 0 || checkout.available) && (
            <article className="rounded-3xl border border-navy-800 bg-gradient-to-br from-navy-950 via-navy-900 to-[#143058] p-6 text-white shadow-xl shadow-navy-950/15 sm:p-7">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/15 pb-4">
                <h2 className="text-lg font-extrabold tracking-tight text-white">
                  Your SamTill POS Subscription
                </h2>
                <span className="text-xs font-bold text-amber-300">
                  6-Month Licence
                </span>
              </div>

              {access.entitlements.length === 0 ? (
                <>
                  <div className="mt-4 flex flex-wrap items-baseline gap-2">
                    <span className="text-3xl font-extrabold tracking-tight tabular-nums text-white">
                      GH₵500.00
                    </span>
                    <span className="text-xs font-medium text-navy-200">
                      single upfront payment · 6 months
                    </span>
                  </div>
                  <p className="mt-3 text-sm leading-relaxed text-navy-100">
                    This account does not have an active 6-Month Subscription yet. Activate now for
                    full desktop, mobile, and SMS reporting access.
                  </p>
                  {checkout.available ? (
                    <button
                      type="button"
                      onClick={() => navigateTo('/checkout?plan=samtill-6m')}
                      className="mt-5 w-full rounded-full bg-amber-600 px-6 py-3 text-sm font-extrabold tracking-wide text-white shadow-lg shadow-amber-600/25 transition-colors hover:bg-amber-500 cursor-pointer"
                    >
                      PAY NOW — GH₵500.00 →
                    </button>
                  ) : (
                    <p className="mt-3 text-xs leading-relaxed text-navy-200">
                      Subscription details are listed on the Pricing page.
                    </p>
                  )}
                </>
              ) : (
                <ul className="mt-4 divide-y divide-white/10">
                  {access.entitlements.map((entitlement) => {
                    const now = Date.now();
                    const withinWindow =
                      entitlement.status === 'active' && Date.parse(entitlement.validTo) > now;
                    const statusText = withinWindow
                      ? {label: 'Active', color: 'text-emerald-300'}
                      : entitlement.status === 'revoked'
                        ? {label: 'Revoked', color: 'text-red-300'}
                        : {label: 'Expired', color: 'text-amber-300'};
                    return (
                      <li
                        key={`${entitlement.planCode ?? entitlement.productCode}-${entitlement.validTo}`}
                        className="py-3 first:pt-0 last:pb-0"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="text-sm font-bold text-white">
                            {planLabel(entitlement.planCode)}
                          </span>
                          <span className={`text-xs font-bold uppercase tracking-wide ${statusText.color}`}>
                            {statusText.label}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-navy-200">
                          {withinWindow
                            ? 'Active subscription valid until '
                            : entitlement.status === 'revoked'
                              ? 'Subscription revoked on '
                              : 'Subscription expired on '}
                          <span className="font-semibold tabular-nums text-white">
                            {new Date(entitlement.validTo).toLocaleDateString('en-GH', {
                              day: 'numeric',
                              month: 'long',
                              year: 'numeric',
                            })}
                          </span>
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
                    className="mt-5 w-full rounded-full bg-amber-600 px-6 py-3 text-sm font-extrabold tracking-wide text-white shadow-lg shadow-amber-600/25 transition-colors hover:bg-amber-500 cursor-pointer"
                  >
                    Renew 6-Month Subscription (GH₵500.00) →
                  </button>
                )}
            </article>
          )}

          {/* Setup Help Card */}
          <article className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-7">
            <h2 className="text-base font-extrabold tracking-tight text-navy-950">
              Request setup
            </h2>
            {hasOpenRequest || setupState === 'done' ? (
              <p className="mt-2 text-sm leading-relaxed text-navy-700">
                Thanks — your setup request has been received. The SamTeck Digital team will be in
                touch to help you get SamTill running.
              </p>
            ) : (
              <>
                <p className="mt-1.5 text-sm text-navy-700">
                  Want a hand getting started? Send us a note and we will help you set up SamTill.
                </p>
                <label htmlFor="setup-note" className="mt-4 block text-xs font-bold text-navy-900">
                  Anything we should know? (optional)
                </label>
                <textarea
                  id="setup-note"
                  rows={3}
                  value={setupNote}
                  onChange={(event) => setSetupNote(event.target.value)}
                  placeholder="e.g. We run a supermarket in Accra and need help adding products."
                  className="mt-1.5 w-full rounded-xl border border-slate-300 bg-slate-50/60 px-3.5 py-2.5 text-sm text-navy-900 placeholder:text-slate-400 focus:border-amber-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-200"
                />
                <button
                  type="button"
                  onClick={() => void handleRequestSetup()}
                  disabled={setupState === 'submitting'}
                  className="mt-4 rounded-full bg-amber-700 px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-amber-800 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500 cursor-pointer"
                >
                  {setupState === 'submitting' ? 'Sending…' : 'Request setup help'}
                </button>
              </>
            )}
          </article>
        </div>

        {/* Right Column: Installers, Workspace Access & Reassurance */}
        <div className="space-y-6 lg:col-span-7">
          {orderedInstallerCards}

          <p className="rounded-2xl border border-slate-200 bg-white px-5 py-4 text-xs leading-relaxed text-slate-500">
            Your account holds your licence and account information. Creating an
            account does not activate a SamTill POS licence and does not commit you to any payment.
          </p>
        </div>
      </div>
    </AccountShell>
  );
}
