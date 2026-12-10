import {useState, type ReactNode} from 'react';
import signinBackdropUrl from '../../../../src/assets/images/samtill_signin_backdrop_1796660802758.jpg';

/**
 * Shared chrome for the hash-routed account screens: heading, card and a way
 * back to the marketing page.
 */

import {navigateRoute} from '../../lib/navigation';
import {useHashRoute} from '../../lib/useHashRoute';
import {isDesktopApp} from '../../../../src/lib/printBridge';

export default function AccountShell({
  title,
  subtitle,
  children,
  footer,
  size = 'narrow',
  framed = true,
  variant = 'default',
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'narrow' | 'wide';
  framed?: boolean;
  variant?: 'default' | 'showcase';
}) {
  const [backdropFailed, setBackdropFailed] = useState(false);
  const route = useHashRoute();
  // The installed desktop shell has no site Nav/Footer around this section, so
  // the password-recovery screens drop the "back to website" link and fill the
  // window instead of reserving the band those elements used to occupy.
  const bare =
    isDesktopApp() && (route.path === '/forgot-password' || route.path === '/reset-password');
  const widthClass = size === 'wide' ? 'max-w-6xl' : 'max-w-xl';
  const isShowcase = variant === 'showcase';
  const heightClass = bare ? 'min-h-screen' : 'min-h-[calc(100vh-14rem)]';

  return (
    <section
      className={
        isShowcase
          ? `relative isolate ${heightClass} overflow-hidden bg-navy-950 py-14 lg:py-20`
          : `${heightClass} bg-gradient-to-b from-[#eef3fa]/75 via-slate-50 to-white py-12 lg:py-16`
      }
    >
      {isShowcase && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          {!backdropFailed && (
            <img
              src={signinBackdropUrl}
              alt=""
              referrerPolicy="no-referrer"
              onError={() => setBackdropFailed(true)}
              className="h-full w-full object-cover object-center opacity-80"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-br from-navy-950/90 via-navy-950/65 to-navy-900/85" />
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,rgba(249,115,22,0.18),transparent_58%)]" />
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_bottom_left,rgba(29,58,104,0.35),transparent_60%)]" />
          <div
            className="absolute inset-0 opacity-60"
            style={{
              backgroundImage:
                'linear-gradient(to right, rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.03) 1px, transparent 1px)',
              backgroundSize: '48px 48px',
            }}
          />
        </div>
      )}

      <div className={`relative mx-auto ${widthClass} px-4 sm:px-6 lg:px-8`}>
        {!bare && (
          <a
            href="/"
            onClick={(event) => {
              event.preventDefault();
              navigateRoute('/');
            }}
            className={
              isShowcase
                ? 'inline-flex items-center gap-1.5 text-sm font-semibold text-navy-200 underline-offset-4 transition-colors hover:text-amber-300 hover:underline'
                : 'inline-flex items-center gap-1.5 text-sm font-semibold text-navy-700 underline-offset-4 transition-colors hover:text-amber-700 hover:underline'
            }
          >
            ← Back to the SamTill website
          </a>
        )}

        <div className={bare ? 'max-w-2xl' : 'mt-5 max-w-2xl'}>
          <h1
            className={
              isShowcase
                ? 'text-balance text-3xl font-extrabold tracking-tight text-white sm:text-4xl'
                : 'text-balance text-3xl font-extrabold tracking-tight text-navy-950 sm:text-4xl'
            }
          >
            {title}
          </h1>
          {subtitle && (
            <p
              className={
                isShowcase
                  ? 'mt-2.5 text-base leading-relaxed text-navy-100'
                  : 'mt-2.5 text-base leading-relaxed text-navy-700'
              }
            >
              {subtitle}
            </p>
          )}
        </div>

        {framed ? (
          <div
            className={
              isShowcase
                ? 'mt-7 rounded-3xl border border-white/15 bg-white/95 p-6 shadow-2xl shadow-black/45 backdrop-blur-md sm:p-8'
                : 'mt-7 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8'
            }
          >
            {children}
          </div>
        ) : (
          <div className="mt-8">{children}</div>
        )}

        {footer && (
          <div className={isShowcase ? 'mt-6 text-sm text-navy-100' : 'mt-6 text-sm text-navy-700'}>
            {footer}
          </div>
        )}
      </div>
    </section>
  );
}

