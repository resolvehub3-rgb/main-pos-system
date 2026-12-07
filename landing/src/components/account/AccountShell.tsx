import type {ReactNode} from 'react';

/**
 * Shared chrome for the hash-routed account screens: heading, card and a way
 * back to the marketing page. Deliberately plain — no marketing claims are
 * made from these screens.
 */

import {navigateRoute} from '../../lib/navigation';

export default function AccountShell({
  title,
  subtitle,
  children,
  footer,
  size = 'narrow',
  framed = true,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'narrow' | 'wide';
  framed?: boolean;
}) {
  const widthClass = size === 'wide' ? 'max-w-6xl' : 'max-w-xl';

  return (
    <section className="min-h-[calc(100vh-14rem)] bg-gradient-to-b from-[#eef3fa]/75 via-slate-50 to-white py-12 lg:py-16">
      <div className={`mx-auto ${widthClass} px-4 sm:px-6 lg:px-8`}>
        <a
          href="/"
          onClick={(event) => {
            event.preventDefault();
            navigateRoute('/');
          }}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-navy-700 underline-offset-4 transition-colors hover:text-amber-700 hover:underline"
        >
          ← Back to the SamTill website
        </a>

        <div className="mt-5 max-w-2xl">
          <h1 className="text-balance text-3xl font-extrabold tracking-tight text-navy-950 sm:text-4xl">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-2.5 text-base leading-relaxed text-navy-700">{subtitle}</p>
          )}
        </div>

        {framed ? (
          <div className="mt-7 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
            {children}
          </div>
        ) : (
          <div className="mt-8">{children}</div>
        )}

        {footer && <div className="mt-6 text-sm text-navy-700">{footer}</div>}
      </div>
    </section>
  );
}
