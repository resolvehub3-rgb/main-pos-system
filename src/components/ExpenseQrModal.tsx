import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Camera, Loader2, QrCode, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { db } from '../lib/supabaseClient';
import { toUuid } from '../lib/sync';

interface ExpenseQrModalProps {
  tenantId: string;
  shopName: string;
  shiftId?: string;
  userId?: string;
  cashierName: string;
  onClose: () => void;
}

export const ExpenseQrModal: React.FC<ExpenseQrModalProps> = ({
  tenantId,
  shopName,
  shiftId,
  userId,
  cashierName,
  onClose,
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [expiresAt, setExpiresAt] = useState('');

  const generateQr = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const accessToken = await db.getAuthAccessToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SamTill-POS',
      };
      if (accessToken) {
        headers.Authorization = `Bearer ${accessToken}`;
      }

      const res = await fetch('/api/pos/expenses/qr-token', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          tenantId: toUuid(tenantId),
          userId: userId ? toUuid(userId) : undefined,
          shiftId: shiftId ? toUuid(shiftId) : null,
          cashierName,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        token?: string;
        expiresAt?: string;
        message?: string;
      };
      if (!res.ok || !body.token) {
        setError(body.message || 'Could not generate Expense QR code. Check connection and retry.');
        setLoading(false);
        return;
      }

      const mobileUrl = `${window.location.origin}/?view=mobile-expense&token=${encodeURIComponent(
        body.token,
      )}`;
      const dataUrl = await QRCode.toDataURL(mobileUrl, {
        width: 280,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#0D213B',
          light: '#FFFFFF',
        },
      });
      setQrDataUrl(dataUrl);
      setExpiresAt(body.expiresAt || '');
    } catch {
      setError('Could not reach the Expense QR service. Check your internet connection and retry.');
    } finally {
      setLoading(false);
    }
  }, [cashierName, shiftId, tenantId, userId]);

  useEffect(() => {
    void generateQr();
  }, [generateQr]);

  const expiryLabel = expiresAt
    ? new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-orange-500/15 text-[#F28C28] flex items-center justify-center">
              <QrCode className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-black text-slate-900">Cashier Expense QR</h3>
              <p className="text-xs text-slate-500 font-medium">
                {shopName} &bull; {cashierName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Expense QR modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-stretch">
          <div className="rounded-2xl bg-slate-50 border border-slate-200 p-5 flex flex-col items-center justify-center min-h-[260px]">
            {loading && (
              <div className="text-center space-y-2.5 py-8">
                <Loader2 className="w-8 h-8 animate-spin text-[#F28C28] mx-auto" />
                <p className="text-xs font-bold text-slate-600">Generating secure Expense QR…</p>
              </div>
            )}

            {!loading && error && (
              <div className="text-center space-y-3 py-6">
                <p className="text-xs font-bold text-rose-600">{error}</p>
                <button
                  type="button"
                  onClick={() => void generateQr()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#102A4C] hover:bg-slate-800 text-white text-xs font-bold transition cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            )}

            {!loading && !error && qrDataUrl && (
              <div className="text-center space-y-3">
                <div className="inline-block p-3 bg-white rounded-2xl border border-slate-200 shadow-sm">
                  <img
                    src={qrDataUrl}
                    alt="Scan with phone camera to submit store expense"
                    className="w-48 h-48 block"
                  />
                </div>
                <div className="flex items-center justify-center gap-1.5 text-[11px] font-bold text-emerald-700">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>
                    Live Camera Capture Only{expiryLabel ? ` • Valid until ${expiryLabel}` : ''}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-col justify-between gap-3">
            <div className="rounded-2xl bg-amber-50 border border-amber-200/80 p-4 space-y-2.5 text-xs text-amber-950 flex-1">
              <p className="font-extrabold flex items-center gap-1.5">
                <Camera className="w-4 h-4 text-[#F28C28]" />
                <span>How to submit from your phone</span>
              </p>
              <ol className="list-decimal list-inside space-y-1.5 text-amber-900 font-medium leading-relaxed">
                <li>Scan this QR code using your phone camera.</li>
                <li>Take a live photo of the receipt or expense item (gallery disabled).</li>
                <li>Enter category, amount &amp; description and submit.</li>
              </ol>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-[11px] text-slate-600 space-y-1">
              <p className="font-bold text-slate-800">Real-time Owner Sync</p>
              <p>
                Submitted expenses and receipt photos appear automatically in the Owner Expenses dashboard.
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
          <button
            type="button"
            onClick={() => void generateQr()}
            disabled={loading}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold transition disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh QR</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-[#102A4C] hover:bg-slate-800 text-white text-xs font-bold transition cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
