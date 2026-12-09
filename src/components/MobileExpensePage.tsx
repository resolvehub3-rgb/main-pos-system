import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Loader2,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Store,
  SwitchCamera,
  AlertTriangle,
} from 'lucide-react';
import { formatGHS } from '../lib/money';

interface VerifiedSessionInfo {
  shopName: string;
  cashierName: string;
  expiresAt: string;
}

const EXPENSE_CATEGORIES = [
  'Utilities',
  'Packaging',
  'Supplies',
  'Maintenance',
  'Staff Meals',
  'Fuel & Delivery',
  'Other',
];

export const MobileExpensePage: React.FC = () => {
  const token =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('token')?.trim() ?? ''
      : '';

  const [verifying, setVerifying] = useState(true);
  const [tokenError, setTokenError] = useState('');
  const [sessionInfo, setSessionInfo] = useState<VerifiedSessionInfo | null>(null);

  // Form fields
  const [category, setCategory] = useState('Utilities');
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'mobile_money' | 'bank_transfer'>('cash');
  const [description, setDescription] = useState('');

  // Live camera capture state (NO file/gallery picker)
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [capturedPhoto, setCapturedPhoto] = useState('');

  // Submit state
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submittedSummary, setSubmittedSummary] = useState<{
    category: string;
    amount: number;
    description: string;
    paymentMethod: string;
    photo: string;
  } | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track cleanup errors
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user' = facingMode) => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setCameraError(
          'Live camera capture is not supported in this browser. Open this link in Chrome or Safari over HTTPS.',
        );
        return;
      }

      stopCamera();
      setCameraError('');
      setCameraStarting(true);

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { exact: mode },
              width: { ideal: 1280 },
              height: { ideal: 960 },
            },
            audio: false,
          });
        } catch {
          // Fallback to non-exact facingMode if device only has one camera
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: mode },
              width: { ideal: 1280 },
              height: { ideal: 960 },
            },
            audio: false,
          });
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCameraActive(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/notallowed|permission/i.test(msg)) {
          setCameraError(
            'Camera permission was denied. Allow camera access in your browser settings and tap Retry Camera — gallery uploads are disabled.',
          );
        } else {
          setCameraError(
            'Could not access your phone camera. Check camera permissions and tap Retry Camera.',
          );
        }
      } finally {
        setCameraStarting(false);
      }
    },
    [facingMode, stopCamera],
  );

  // Verify QR token on load
  useEffect(() => {
    let cancelled = false;

    async function verify() {
      if (!token) {
        setTokenError('No Expense QR token found. Scan the Expense QR code from the cashier till.');
        setVerifying(false);
        return;
      }
      try {
        const res = await fetch(`/api/pos/expenses/submit?token=${encodeURIComponent(token)}`, {
          method: 'GET',
        });
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          shopName?: string;
          cashierName?: string;
          expiresAt?: string;
          message?: string;
        };
        if (cancelled) return;
        if (!res.ok || !body.ok) {
          setTokenError(
            body.message ||
              'This Expense QR link has expired or is invalid. Generate a fresh QR on the till.',
          );
          setVerifying(false);
          return;
        }
        setSessionInfo({
          shopName: body.shopName || 'SamTill Shop',
          cashierName: body.cashierName || 'Cashier',
          expiresAt: body.expiresAt || '',
        });
        setVerifying(false);
      } catch {
        if (cancelled) return;
        setTokenError('Could not reach the server to verify this QR link. Check your connection.');
        setVerifying(false);
      }
    }

    void verify();
    return () => {
      cancelled = true;
    };
  }, [token]);

  // Auto-open live camera once token is verified and no photo is captured yet
  useEffect(() => {
    if (!verifying && sessionInfo && !capturedPhoto && !submittedSummary) {
      void startCamera(facingMode);
    }
    return () => {
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verifying, sessionInfo, submittedSummary]);

  const handleCapturePhoto = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setCameraError('Camera frame is not ready yet. Wait a second and tap Capture again.');
      return;
    }

    const maxDim = 800;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setCameraError('Could not capture camera image.');
      return;
    }
    ctx.drawImage(video, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    setCapturedPhoto(dataUrl);
    setCameraError('');
    setSubmitError('');
    stopCamera();
  };

  const handleRetake = () => {
    setCapturedPhoto('');
    setSubmitError('');
    void startCamera(facingMode);
  };

  const handleSwitchCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    if (!capturedPhoto) {
      void startCamera(next);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');

    const parsedAmount = parseFloat(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setSubmitError('Enter a valid expense amount greater than 0.');
      return;
    }
    if (description.trim().length < 2) {
      setSubmitError('Enter a clear description of this expense.');
      return;
    }
    if (!capturedPhoto) {
      setSubmitError('Take a live photo of the expense receipt with your camera first.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/pos/expenses/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          category,
          amount: parsedAmount,
          paymentMethod,
          description: description.trim(),
          receiptPhotoDataUrl: capturedPhoto,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
      };
      if (!res.ok || !body.ok) {
        setSubmitError(body.message || 'Could not submit expense. Please retry.');
        return;
      }

      setSubmittedSummary({
        category,
        amount: Math.round(parsedAmount * 100) / 100,
        description: description.trim(),
        paymentMethod,
        photo: capturedPhoto,
      });
      stopCamera();
    } catch {
      setSubmitError('Network error while sending expense. Check your phone connection and retry.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogAnother = () => {
    setSubmittedSummary(null);
    setAmount('');
    setDescription('');
    setCapturedPhoto('');
    setSubmitError('');
    void startCamera(facingMode);
  };

  return (
    <div className="min-h-screen bg-[#0D213B] text-slate-900 font-['Montserrat',sans-serif] pb-10">
      {/* Compact Brand Header */}
      <header className="bg-[#102A4C] text-white border-b border-slate-700/70 px-4 py-3.5 sticky top-0 z-20 shadow-md">
        <div className="max-w-md mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/logo.png"
              alt="SamTill"
              className="h-9 w-auto rounded-lg bg-white p-0.5 shadow-sm flex-shrink-0"
            />
            <div className="min-w-0">
              <p className="text-xs font-black text-white truncate">
                {sessionInfo?.shopName || 'SamTill POS'}
              </p>
              <p className="text-[11px] text-orange-300 font-semibold truncate">
                Cashier Live Expense Capture
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[10px] font-bold flex-shrink-0">
            <ShieldCheck className="w-3 h-3" />
            Live Cam
          </span>
        </div>
      </header>

      <main className="max-w-md mx-auto px-4 pt-4">
        {verifying && (
          <div className="bg-white rounded-2xl p-8 text-center shadow-xl space-y-3">
            <Loader2 className="w-8 h-8 animate-spin text-[#F28C28] mx-auto" />
            <p className="text-sm font-bold text-slate-800">Verifying Expense QR Session…</p>
            <p className="text-xs text-slate-500">Connecting securely to your store till.</p>
          </div>
        )}

        {!verifying && tokenError && (
          <div className="bg-white rounded-2xl p-6 text-center shadow-xl space-y-3 border border-rose-200">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h1 className="text-base font-black text-slate-900">QR Link Expired or Invalid</h1>
            <p className="text-xs text-slate-600 leading-relaxed">{tokenError}</p>
          </div>
        )}

        {!verifying && sessionInfo && submittedSummary && (
          <div className="bg-white rounded-2xl p-6 shadow-xl space-y-4 border border-emerald-200">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center flex-shrink-0">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-base font-black text-slate-900">Expense Submitted!</h1>
                <p className="text-xs text-emerald-700 font-semibold">
                  Displayed live on the Owner Expenses Dashboard
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500 font-semibold">Category</span>
                <span className="font-bold text-slate-900">{submittedSummary.category}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 font-semibold">Amount</span>
                <span className="font-black text-rose-600">
                  {formatGHS(submittedSummary.amount)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 font-semibold">Payment Source</span>
                <span className="font-bold text-slate-800 capitalize">
                  {submittedSummary.paymentMethod.replace('_', ' ')}
                </span>
              </div>
              <div className="pt-1.5 border-t border-slate-200">
                <span className="text-slate-500 font-semibold block mb-0.5">Description</span>
                <p className="font-semibold text-slate-800">{submittedSummary.description}</p>
              </div>
            </div>

            <img
              src={submittedSummary.photo}
              alt="Captured expense receipt"
              className="w-full h-44 object-cover rounded-xl border border-slate-200"
            />

            <button
              type="button"
              onClick={handleLogAnother}
              className="w-full py-3 rounded-xl bg-[#F28C28] hover:bg-orange-600 text-white font-extrabold text-sm shadow-lg shadow-orange-500/20 transition cursor-pointer"
            >
              Capture &amp; Submit Another Expense
            </button>
          </div>
        )}

        {!verifying && sessionInfo && !submittedSummary && (
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Cashier / Store Context Card */}
            <div className="bg-slate-800/70 border border-slate-700 rounded-2xl px-4 py-3 text-white flex items-center justify-between text-xs">
              <div className="flex items-center gap-2.5 min-w-0">
                <Store className="w-4 h-4 text-[#F28C28] flex-shrink-0" />
                <div className="min-w-0">
                  <p className="font-bold truncate">{sessionInfo.cashierName}</p>
                  <p className="text-[11px] text-slate-300 truncate">{sessionInfo.shopName}</p>
                </div>
              </div>
              <span className="text-[10px] font-bold text-amber-300 bg-amber-500/15 border border-amber-400/30 px-2 py-0.5 rounded-md flex-shrink-0">
                Photo Required
              </span>
            </div>

            {/* Live Camera Receipt Capture Box — strictly camera-only, zero gallery uploads */}
            <div className="bg-white rounded-2xl p-4 shadow-xl space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
                    <Camera className="w-4 h-4 text-[#F28C28]" />
                    <span>Capture Receipt / Item Photo *</span>
                  </h2>
                  <p className="text-[11px] text-slate-500">
                    Live phone camera only — gallery uploads are disabled.
                  </p>
                </div>
                {!capturedPhoto && (
                  <button
                    type="button"
                    onClick={handleSwitchCamera}
                    title="Switch front/rear camera"
                    className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition"
                  >
                    <SwitchCamera className="w-4 h-4" />
                  </button>
                )}
              </div>

              {capturedPhoto ? (
                <div className="space-y-2.5">
                  <div className="relative rounded-xl overflow-hidden border-2 border-emerald-500 bg-slate-950">
                    <img
                      src={capturedPhoto}
                      alt="Captured receipt preview"
                      className="w-full max-h-64 object-contain mx-auto"
                    />
                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-emerald-600 text-white text-[10px] font-bold shadow">
                      Live Photo Captured
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleRetake}
                    className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Retake Live Photo</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="relative rounded-xl overflow-hidden bg-slate-950 aspect-[4/3] flex items-center justify-center border border-slate-800">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
                    />
                    {!cameraActive && !cameraStarting && (
                      <div className="text-center px-5 space-y-2.5 text-slate-300">
                        <Camera className="w-8 h-8 text-[#F28C28] mx-auto" />
                        <p className="text-xs font-semibold">
                          {cameraError || 'Tap below to open your phone camera.'}
                        </p>
                      </div>
                    )}
                    {cameraStarting && (
                      <div className="text-center space-y-2 text-slate-200">
                        <Loader2 className="w-7 h-7 animate-spin text-[#F28C28] mx-auto" />
                        <p className="text-xs font-semibold">Starting camera…</p>
                      </div>
                    )}
                  </div>

                  {cameraActive ? (
                    <button
                      type="button"
                      onClick={handleCapturePhoto}
                      className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-[#102A4C] hover:bg-slate-800 text-white text-xs font-extrabold shadow-md transition cursor-pointer"
                    >
                      <Camera className="w-4 h-4 text-[#F28C28]" />
                      <span>Capture Receipt Photo</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void startCamera(facingMode)}
                      disabled={cameraStarting}
                      className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-[#102A4C] hover:bg-slate-800 text-white text-xs font-extrabold shadow-md transition cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className="w-4 h-4 text-[#F28C28]" />
                      <span>{cameraError ? 'Retry Camera' : 'Open Live Camera'}</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Expense Form Fields */}
            <div className="bg-white rounded-2xl p-4 shadow-xl space-y-3 text-xs font-medium text-slate-700">
              <div>
                <label className="block font-bold mb-1">Expense Category *</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                >
                  {EXPENSE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold mb-1">Amount (GH₵) *</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0.01"
                    required
                    placeholder="0.00"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-black text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-bold mb-1">Payment Source *</label>
                  <select
                    value={paymentMethod}
                    onChange={(e) =>
                      setPaymentMethod(
                        e.target.value as 'cash' | 'mobile_money' | 'bank_transfer',
                      )
                    }
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                  >
                    <option value="cash">Cash Drawer</option>
                    <option value="mobile_money">Mobile Money</option>
                    <option value="bank_transfer">Bank Transfer</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold mb-1">Description *</label>
                <input
                  type="text"
                  required
                  maxLength={300}
                  placeholder="e.g. ECG electricity credit or delivery fare"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-semibold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                />
              </div>

              {submitError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-bold text-[11px]">
                  {submitError}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || !capturedPhoto}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-[#F28C28] hover:bg-orange-600 disabled:bg-slate-300 disabled:text-slate-500 text-white font-extrabold text-sm shadow-lg shadow-orange-500/20 transition cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Sending to Owner Dashboard…</span>
                  </>
                ) : (
                  <>
                    <Receipt className="w-4 h-4" />
                    <span>
                      {capturedPhoto ? 'Submit Expense Now' : 'Capture Receipt Photo First'}
                    </span>
                  </>
                )}
              </button>
            </div>
          </form>
        )}
      </main>
    </div>
  );
};
