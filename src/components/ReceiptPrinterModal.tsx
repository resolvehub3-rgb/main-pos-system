import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { formatGHS } from '../lib/money';
import { receiptFooterText } from '../lib/receiptFooter';
import { Sale, Tenant } from '../types';

/**
 * Post-payment receipt printing animation (automatic, zero buttons).
 *
 * Shows a centered confirmation header above a front-view thermal printer with
 * the receipt feeding smoothly out of its paper slot. Once the paper finishes
 * feeding, the status switches to "Receipt Ready!" / "Your receipt has been
 * printed successfully.", triggers `onPrint()`, and dismisses itself so the
 * cashier never has to click Print Receipt or Done.
 */
interface ReceiptPrinterModalProps {
  sale: Sale;
  tenant: Tenant;
  paperSize: '58mm' | '80mm';
  /** Sends the receipt to the printer once the paper has finished feeding. */
  onPrint: () => void;
  /** Dismisses the animation once printing is done. */
  onClose: () => void;
}

/** How many line items are printed on the animated paper (keeps the modal compact). */
const MAX_PRINTED_ITEMS = 8;
/** How long the receipt takes to feed out (matches the CSS animation duration). */
const FEED_DURATION_MS = 2100;
/** Pause on "Receipt Ready!" before handing the receipt to the printer. */
const PRINT_DELAY_MS = 500;
/** Grace after firing the print, so the cashier sees "Receipt Ready!" clearly. */
const DISMISS_DELAY_MS = 1200;

export const ReceiptPrinterModal: React.FC<ReceiptPrinterModalProps> = ({
  sale,
  tenant,
  paperSize,
  onPrint,
  onClose,
}) => {
  const contentRef = useRef<HTMLDivElement>(null);
  const [paperHeight, setPaperHeight] = useState(0);
  const [ready, setReady] = useState(false);

  // Keep the latest callbacks without re-arming the automatic sequence.
  const onPrintRef = useRef(onPrint);
  const onCloseRef = useRef(onClose);
  onPrintRef.current = onPrint;
  onCloseRef.current = onClose;

  const paperWidth = paperSize === '58mm' ? 196 : 226;
  const storeName = (tenant.name || 'SAMTILL').toUpperCase();
  /** Owner-edited receipt footer, already trimmed; falls back to thank-you line. */
  const footerNote = receiptFooterText(tenant).trim() || 'Thank you for shopping with us!';
  const items = sale.items ?? [];
  const printedItems = items.slice(0, MAX_PRINTED_ITEMS);
  const hiddenItems = items.length - printedItems.length;

  const amountPaid = sale.payment_details?.cash_tendered ?? sale.total_amount;
  const changeDue = sale.payment_details?.change_due ?? 0;

  const saleDate = new Date(sale.created_at);
  const dateLabel = saleDate.toLocaleDateString('en-GB');
  const timeLabel = saleDate.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  // Measure the printed receipt so the paper clip animates to its exact height.
  useLayoutEffect(() => {
    if (contentRef.current) {
      setPaperHeight(contentRef.current.offsetHeight);
    }
  }, [sale.id, paperWidth, printedItems.length]);

  // Flip the status to "Receipt Ready!" once the paper has finished feeding.
  useEffect(() => {
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const timer = window.setTimeout(() => setReady(true), reduced ? 400 : FEED_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, []);

  // Fully automatic: once the paper has fed out, hand the receipt to the printer,
  // then dismiss the animation so nothing stacks on the cashier's screen.
  useEffect(() => {
    if (!ready) return;
    const printTimer = window.setTimeout(() => onPrintRef.current(), PRINT_DELAY_MS);
    const dismissTimer = window.setTimeout(
      () => onCloseRef.current(),
      PRINT_DELAY_MS + DISMISS_DELAY_MS
    );
    return () => {
      window.clearTimeout(printTimer);
      window.clearTimeout(dismissTimer);
    };
  }, [ready]);

  // Deterministic decorative barcode derived from the real invoice number.
  const barcodeBars = Array.from({ length: 42 }, (_, i) => {
    const code = (sale.invoice_number || '000000').charCodeAt(i % (sale.invoice_number?.length || 1));
    return ((code + i * 5) % 3) + 1;
  });

  const receiptStyles: React.CSSProperties = {
    width: paperWidth,
    maxWidth: '62vw',
    fontSize: '9.5px',
    lineHeight: 1.4,
  };

  const clipStyles = {
    ...receiptStyles,
    height: paperHeight,
    ['--rpm-paper-h' as keyof React.CSSProperties]: `${paperHeight}px`,
  } as React.CSSProperties;

  return (
    <div
      className="fixed inset-0 z-[60] bg-[#0B192E]/70 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Receipt printing"
    >
      <div className="rpm-modal relative bg-white w-full max-w-[380px] rounded-2xl border border-slate-200/90 shadow-2xl px-6 pt-7 pb-8 max-h-[94vh] overflow-y-auto">
        {/* Subtle accessible dismiss icon (not a Done button) */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close receipt printing status"
          className="absolute top-3.5 right-3.5 w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-600 flex items-center justify-center transition cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Centered Top Checkmark + Status */}
        <div className="flex flex-col items-center text-center">
          <div className="rpm-check w-12 h-12 rounded-full bg-emerald-600 text-white shadow-lg shadow-emerald-600/25 flex items-center justify-center">
            <Check className="w-6 h-6" strokeWidth={3} />
          </div>

          <h3 className="mt-3.5 text-2xl font-extrabold text-[#102A4C] tracking-tight leading-tight">
            {ready ? 'Receipt Ready!' : 'Printing Receipt...'}
          </h3>

          <p
            aria-live="polite"
            className={`mt-1 text-sm transition-colors ${
              ready ? 'text-slate-600 font-medium' : 'text-slate-500 font-medium'
            }`}
          >
            {ready
              ? 'Your receipt has been printed successfully.'
              : 'Feeding your thermal receipt...'}
          </p>
        </div>

        {/* Thermal printer illustration with animated receipt paper emerging upward */}
        <div className="mt-5 flex justify-center">
          <div className="relative flex flex-col items-center">
            {/* Stage: paper grows upward out of the printer slot */}
            <div
              className="relative w-full flex justify-center"
              style={{ height: paperHeight }}
            >
              <div
                className={`absolute left-1/2 -translate-x-1/2 overflow-hidden ${paperHeight > 0 ? 'rpm-paper' : ''}`}
                style={{ ...clipStyles, bottom: -8 }}
              >
                {/* Thermal paper anchored at top so the header exits the slot first */}
                <div
                  ref={contentRef}
                  className="absolute top-0 inset-x-0 bg-white text-slate-800 border-t border-x border-slate-200 shadow-[0_-4px_14px_rgba(15,23,42,0.08)] px-3.5 pt-3 pb-3"
                  style={{ width: paperWidth, maxWidth: '62vw' }}
                >
                  {/* Store header */}
                  <div className="text-center">
                    <p className="font-black uppercase tracking-tight text-[11.5px] text-[#0F1F35]">
                      {storeName}
                    </p>
                    <p className="font-extrabold uppercase tracking-[0.08em] text-[8.5px] text-slate-700 mt-0.5">
                      SUPERMARKET
                    </p>
                  </div>

                  {/* Receipt No & Date/Time */}
                  <div className="mt-2 space-y-0.5 text-[8.5px] text-slate-700">
                    <div className="flex justify-center gap-1.5">
                      <span>Receipt No:</span>
                      <span className="font-bold text-slate-900 truncate">{sale.invoice_number}</span>
                    </div>
                    <div className="flex justify-between gap-2 pt-0.5 tabular-nums">
                      <span>Date: {dateLabel}</span>
                      <span>{timeLabel}</span>
                    </div>
                  </div>

                  <div className="my-1.5 border-t border-dashed border-slate-300" />

                  {/* 3-column table header */}
                  <div className="grid grid-cols-[1fr_auto_auto] gap-2 text-[8.5px] font-bold text-slate-700 pb-1">
                    <span>Item</span>
                    <span className="w-6 text-center">Qty</span>
                    <span className="w-14 text-right">Price</span>
                  </div>

                  {/* Line items */}
                  <div className="space-y-0.5 text-[8.5px] text-slate-800 tabular-nums">
                    {printedItems.map((item) => (
                      <div
                        key={item.id}
                        className="grid grid-cols-[1fr_auto_auto] gap-2 items-baseline"
                      >
                        <span className="truncate">{item.product_name}</span>
                        <span className="w-6 text-center">{item.quantity}</span>
                        <span className="w-14 text-right font-medium">
                          {formatGHS(item.total_amount)}
                        </span>
                      </div>
                    ))}
                    {hiddenItems > 0 && (
                      <div className="text-center text-[8px] text-slate-500 pt-0.5">
                        + {hiddenItems} more item{hiddenItems > 1 ? 's' : ''}
                      </div>
                    )}
                  </div>

                  <div className="my-1.5 border-t border-dashed border-slate-300" />

                  {/* Totals */}
                  <div className="space-y-0.5 text-[8.5px] text-slate-800 tabular-nums">
                    <div className="flex justify-between">
                      <span>Subtotal</span>
                      <span>{formatGHS(sale.subtotal)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Discount</span>
                      <span>{formatGHS(sale.discount_amount || 0)}</span>
                    </div>
                    <div className="flex justify-between text-[9.5px] font-black text-slate-950 pt-0.5">
                      <span>Total</span>
                      <span>{formatGHS(sale.total_amount)}</span>
                    </div>
                  </div>

                  <div className="my-1.5 border-t border-dashed border-slate-300" />

                  {/* Amount Paid & Change */}
                  <div className="space-y-0.5 text-[8.5px] text-slate-800 tabular-nums">
                    <div className="flex justify-between">
                      <span>Amount Paid</span>
                      <span>{formatGHS(amountPaid)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Change</span>
                      <span>{formatGHS(changeDue)}</span>
                    </div>
                  </div>

                  {/* Footer + Barcode */}
                  <div className="mt-2 text-center">
                    <p className="text-[8.5px] font-medium text-slate-700">{footerNote}</p>
                    <div className="mt-1.5 flex items-end justify-center gap-[1.5px] h-7 px-2">
                      {barcodeBars.map((w, i) => (
                        <span
                          key={i}
                          className="bg-slate-900"
                          style={{ width: `${w}px`, height: i % 5 === 0 ? '26px' : '23px' }}
                        />
                      ))}
                    </div>
                    <p className="text-[8px] font-bold tracking-[0.14em] text-slate-800 mt-0.5 tabular-nums">
                      {sale.invoice_number}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Sleek front-view thermal printer matching reference hardware */}
            <div className="relative z-10 w-[256px] sm:w-[276px]">
              {/* Top angled bevel + recessed paper slot */}
              <div className="relative z-20 mx-1.5 h-5 rounded-t-xl bg-gradient-to-b from-[#334761] to-[#23344A] border border-[#121F30] border-b-0 shadow-[0_-2px_8px_rgba(15,23,42,0.12)]">
                {/* Dark recessed slot opening where the receipt feeds out */}
                <div className="absolute inset-x-4 top-[5px] h-[6px] rounded-full bg-[#070E1A] shadow-inner" />
              </div>

              {/* Front face of the thermal printer */}
              <div className="relative z-20 -mt-[1px] h-[64px] rounded-b-xl rounded-t-[2px] bg-gradient-to-b from-[#25364C] to-[#162335] border border-[#0E1929] shadow-[0_14px_24px_rgba(15,23,42,0.28)] px-4 flex flex-col justify-between py-2.5">
                {/* Top row: orange indicator bar + subtle green status LED */}
                <div className="relative flex items-center justify-center">
                  <div className="w-[46%] h-[4px] rounded-full bg-gradient-to-r from-[#F97316] via-[#FB923C] to-[#F97316] shadow-[0_0_8px_rgba(249,115,22,0.55)]" />
                  <span
                    className={`absolute right-1 w-2 h-2 rounded-full ${
                      ready
                        ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]'
                        : 'bg-emerald-400 animate-pulse shadow-[0_0_6px_rgba(52,211,153,0.8)]'
                    }`}
                  />
                </div>

                {/* Centered SamTill wordmark on printer chassis */}
                <div className="flex items-center justify-center gap-1.5 pb-0.5">
                  <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border border-slate-400/50 text-[7px] font-black text-slate-300/80">
                    S
                  </span>
                  <span className="text-[11px] font-bold tracking-tight text-slate-300/80">
                    SamTill
                  </span>
                </div>
              </div>

              {/* Subtle soft floor shadow */}
              <div className="mx-auto -mt-0.5 h-2 w-[92%] rounded-full bg-slate-900/20 blur-[2px]" />
            </div>
          </div>
        </div>

        {/* No Print Receipt or Done buttons: runs automatically on sale completion */}
      </div>
    </div>
  );
};

