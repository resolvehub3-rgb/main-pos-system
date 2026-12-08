import React from 'react';
import {
  X,
  ShoppingCart,
  Store,
  CheckCircle2,
  Tag,
  Phone,
  Delete,
  Loader2,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import {formatGHS} from '../lib/money';
import {
  applyMomoKeypadKey,
  detectGhanaMomoNetwork,
  formatGhanaMomoDisplay,
  normalizeGhanaMomoPhone,
} from '../lib/ghanaMomo';
import type {CustomerDisplayPayment, CustomerDisplayState} from '../types';

interface CustomerDisplayModalProps {
  state: CustomerDisplayState;
  onClose?: () => void;
  linkLive?: boolean;
  onMomoKeypadChange?: (phone: string) => void;
  onMomoSubmit?: (phone: string) => void;
}

const PAYMENT_LABELS: Record<CustomerDisplayPayment['method'], string> = {
  cash: 'Cash',
  mobile_money: 'Mobile Money',
  card: 'Card',
  split: 'Split Payment',
  bank_transfer: 'Bank Transfer',
  other: 'Other',
};

export const CustomerDisplayModal: React.FC<CustomerDisplayModalProps> = ({
  state,
  onClose,
  linkLive,
  onMomoKeypadChange,
  onMomoSubmit,
}) => {
  const {
    tenantName,
    tenantLogo,
    items,
    subtotal,
    discountTotal,
    taxTotal,
    totalAmount,
    payment,
    momoPrompt,
  } = state;

  const detectedNetwork = momoPrompt?.phoneInput
    ? detectGhanaMomoNetwork(momoPrompt.phoneInput)
    : null;
  const phoneValid = momoPrompt?.phoneInput
    ? normalizeGhanaMomoPhone(momoPrompt.phoneInput).ok
    : false;

  const handleKeyPress = (key: string) => {
    if (!momoPrompt || !onMomoKeypadChange) return;
    const next = applyMomoKeypadKey(momoPrompt.phoneInput, key);
    onMomoKeypadChange(next);
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#102A4C] text-white flex flex-col justify-between p-6 sm:p-10">
      {/* Header */}
      <div className="flex items-center justify-between pb-6 border-b border-slate-700/80">
        <div className="flex items-center gap-3">
          {tenantLogo ? (
            <img
              src={tenantLogo}
              alt=""
              className="w-12 h-12 rounded-2xl object-cover bg-[#F28C28] shadow-lg border border-orange-400/30"
            />
          ) : (
            <div className="w-12 h-12 rounded-2xl bg-[#F28C28] flex items-center justify-center text-white shadow-lg">
              <Store className="w-7 h-7" />
            </div>
          )}
          <div>
            <h1 className="text-2xl font-black tracking-tight">{tenantName}</h1>
            <p className="text-xs text-orange-300 font-semibold">Welcome! We appreciate your business.</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {linkLive !== undefined && (
            <span
              className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold border ${
                linkLive
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${linkLive ? 'bg-emerald-400' : 'bg-amber-400'}`} />
              {linkLive ? 'Live' : 'Waiting for the till…'}
            </span>
          )}

          {onClose && (
            <button
              onClick={onClose}
              aria-label="Close Customer Display"
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition"
            >
              <X className="w-6 h-6" />
            </button>
          )}
        </div>
      </div>

      {/* Main area: either Interactive MoMo Counter Screen OR Scanned Items */}
      {!payment && momoPrompt?.active ? (
        <div className="flex-1 my-6 max-w-4xl mx-auto w-full flex items-center justify-center">
          {momoPrompt.phase === 'entering_phone' && (
            <div className="w-full grid grid-cols-1 md:grid-cols-2 gap-6 bg-slate-800/90 border border-slate-700 rounded-3xl p-6 sm:p-8 shadow-2xl">
              <div className="flex flex-col justify-between space-y-5">
                <div>
                  <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 text-xs font-bold">
                    <Phone className="w-3.5 h-3.5" />
                    <span>Mobile Money Checkout</span>
                  </span>
                  <h2 className="text-2xl sm:text-3xl font-black text-white mt-3">
                    Enter Your MoMo Number
                  </h2>
                  <p className="text-sm text-slate-300 mt-1">
                    Tap your 10-digit Ghana Mobile Money number on the keypad to receive an instant PIN prompt.
                  </p>
                </div>

                <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-700 space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-400 font-semibold">
                    <span>Your Phone Number</span>
                    {detectedNetwork ? (
                      <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold">
                        {detectedNetwork.label}
                      </span>
                    ) : momoPrompt.networkLabel ? (
                      <span className="px-2.5 py-0.5 rounded-full bg-slate-700 text-slate-200 font-bold">
                        {momoPrompt.networkLabel}
                      </span>
                    ) : (
                      <span>MTN • Telecel • AT</span>
                    )}
                  </div>
                  <p className="text-3xl sm:text-4xl font-black tracking-wider font-mono text-white min-h-[2.75rem]">
                    {momoPrompt.phoneInput
                      ? formatGhanaMomoDisplay(momoPrompt.phoneInput)
                      : '02X XXX XXXX'}
                  </p>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-700/80">
                  <span className="text-xs uppercase tracking-widest text-slate-400 font-bold">
                    Amount to Pay
                  </span>
                  <span className="text-2xl font-black text-[#F28C28]">
                    {formatGHS(momoPrompt.amount)}
                  </span>
                </div>
              </div>

              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-2.5">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'backspace'].map(
                    (key) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleKeyPress(key)}
                        className={`h-14 rounded-2xl font-black text-xl transition flex items-center justify-center active:scale-95 ${
                          key === 'clear'
                            ? 'bg-slate-700 hover:bg-slate-600 text-xs uppercase tracking-wider text-slate-200'
                            : key === 'backspace'
                              ? 'bg-slate-700 hover:bg-slate-600 text-slate-200'
                              : 'bg-slate-900 hover:bg-slate-700 border border-slate-700 text-white'
                        }`}
                      >
                        {key === 'backspace' ? (
                          <Delete className="w-6 h-6" />
                        ) : key === 'clear' ? (
                          'Clear'
                        ) : (
                          key
                        )}
                      </button>
                    ),
                  )}
                </div>

                {onMomoSubmit && (
                  <button
                    type="button"
                    disabled={!phoneValid}
                    onClick={() => onMomoSubmit(momoPrompt.phoneInput)}
                    className="w-full py-3.5 rounded-2xl bg-[#F28C28] hover:bg-orange-600 disabled:opacity-40 text-white font-black text-base shadow-lg transition cursor-pointer"
                  >
                    Send MoMo Prompt to My Phone →
                  </button>
                )}
              </div>
            </div>
          )}

          {momoPrompt.phase === 'awaiting_otp' && (
            <div className="w-full max-w-xl bg-slate-800/90 border border-amber-500/40 rounded-3xl p-8 text-center shadow-2xl space-y-4">
              <div className="w-16 h-16 rounded-2xl bg-amber-500/20 text-amber-300 flex items-center justify-center mx-auto">
                <ShieldCheck className="w-9 h-9" />
              </div>
              <h2 className="text-2xl font-black text-white">One-Time Verification Code Sent</h2>
              <p className="text-sm text-slate-300">
                Please share the 6-digit SMS code sent to{' '}
                <strong className="text-white font-mono">
                  {formatGhanaMomoDisplay(momoPrompt.phoneInput)}
                </strong>{' '}
                with the cashier to verify this number.
              </p>
              <p className="text-2xl font-black text-[#F28C28]">{formatGHS(momoPrompt.amount)}</p>
            </div>
          )}

          {momoPrompt.phase === 'awaiting_pin' && (
            <div className="w-full max-w-xl bg-slate-800/90 border border-emerald-500/40 rounded-3xl p-8 text-center shadow-2xl space-y-4">
              <div className="w-16 h-16 rounded-2xl bg-emerald-500/20 text-emerald-300 flex items-center justify-center mx-auto">
                <Loader2 className="w-9 h-9 animate-spin" />
              </div>
              <span className="inline-block px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-300 text-xs font-bold border border-emerald-500/30">
                {momoPrompt.networkLabel || detectedNetwork?.label || 'Mobile Money'}
              </span>
              <h2 className="text-2xl sm:text-3xl font-black text-white">
                Check Your Phone Now
              </h2>
              <p className="text-sm sm:text-base text-slate-300">
                A payment prompt for{' '}
                <strong className="text-[#F28C28]">{formatGHS(momoPrompt.amount)}</strong> has been
                sent to{' '}
                <strong className="text-white font-mono">
                  {formatGhanaMomoDisplay(momoPrompt.phoneInput)}
                </strong>
                . Enter your MoMo PIN to approve.
              </p>
              {momoPrompt.reference && (
                <p className="text-xs text-slate-400 font-mono">Ref: {momoPrompt.reference}</p>
              )}
            </div>
          )}

          {momoPrompt.phase === 'failed' && (
            <div className="w-full max-w-xl bg-slate-800/90 border border-rose-500/40 rounded-3xl p-8 text-center shadow-2xl space-y-3">
              <div className="w-16 h-16 rounded-2xl bg-rose-500/20 text-rose-300 flex items-center justify-center mx-auto">
                <AlertCircle className="w-9 h-9" />
              </div>
              <h2 className="text-2xl font-black text-white">MoMo Prompt Not Completed</h2>
              <p className="text-sm text-rose-200">
                {momoPrompt.message || 'The request was declined or timed out. Cashier can resend or switch to Cash.'}
              </p>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 my-6 overflow-y-auto max-w-4xl mx-auto w-full">
          {items.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8">
              <ShoppingCart className="w-16 h-16 text-slate-600 mb-4 animate-bounce" />
              <h2 className="text-xl font-bold text-slate-300">Next Customer, Please</h2>
              <p className="text-sm text-slate-400 mt-1">Items will appear here as they are scanned.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between p-4 rounded-2xl bg-slate-800/80 border border-slate-700/80"
                >
                  <div className="flex items-center gap-4 min-w-0">
                    <img
                      src={item.imageUrl}
                      alt={item.name}
                      className="w-14 h-14 rounded-xl object-cover border border-slate-700 flex-shrink-0"
                    />
                    <div className="min-w-0">
                      <h3 className="text-base font-bold text-white truncate">{item.name}</h3>
                      <p className="text-xs text-slate-400">
                        {item.quantity} &times; {formatGHS(item.unitPrice)}
                      </p>
                      {item.discountPercent > 0 && (
                        <span className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[11px] font-bold">
                          <Tag className="w-3 h-3" />
                          {item.discountPercent}% off
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="text-lg font-black text-[#F28C28] ml-3 whitespace-nowrap">
                    {formatGHS(item.lineTotal)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Totals / payment confirmation bar */}
      {payment ? (
        <div
          role="status"
          aria-live="polite"
          className="max-w-4xl mx-auto w-full p-6 bg-emerald-600/90 rounded-2xl border border-emerald-400/40 flex items-center justify-between shadow-2xl"
        >
          <div className="flex items-center gap-4">
            <CheckCircle2 className="w-12 h-12 text-white" />
            <div>
              <span className="text-xs font-bold uppercase tracking-widest text-emerald-100">
                Payment Received — Thank You!
              </span>
              <p className="text-3xl sm:text-4xl font-black text-white mt-1">
                {formatGHS(payment.amount)}
              </p>
            </div>
          </div>
          <div className="text-right text-white">
            <p className="text-sm font-bold uppercase tracking-wide">
              {PAYMENT_LABELS[payment.method]}
              {payment.reference ? ` • ${payment.reference}` : ''}
            </p>
            {payment.changeDue !== undefined && payment.changeDue > 0 && (
              <p className="text-lg font-black mt-1">Change: {formatGHS(payment.changeDue)}</p>
            )}
          </div>
        </div>
      ) : (
        <div className="max-w-4xl mx-auto w-full p-6 bg-slate-800 rounded-2xl border border-slate-700 flex items-center justify-between shadow-2xl">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-8 text-sm text-slate-300 font-semibold">
              <span>Subtotal</span>
              <span>{formatGHS(subtotal)}</span>
            </div>
            {discountTotal > 0 && (
              <div className="flex items-center justify-between gap-8 text-sm text-amber-300 font-bold">
                <span>Discount</span>
                <span>&minus; {formatGHS(discountTotal)}</span>
              </div>
            )}
            {taxTotal > 0 && (
              <div className="flex items-center justify-between gap-8 text-sm text-slate-300 font-semibold">
                <span>Tax</span>
                <span>{formatGHS(taxTotal)}</span>
              </div>
            )}
            <div className="pt-2 border-t border-slate-700 flex items-center justify-between gap-8">
              <div>
                <span className="text-xs font-bold uppercase tracking-widest text-slate-400">
                  Amount Due
                </span>
                <p className="text-3xl sm:text-4xl font-black text-white mt-1">{formatGHS(totalAmount)}</p>
              </div>
              <div className="text-right">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 text-xs font-bold">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Ready for Payment</span>
                </span>
                <p className="text-[11px] text-slate-400 mt-1">Cash • MoMo • Visa / Mastercard</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
