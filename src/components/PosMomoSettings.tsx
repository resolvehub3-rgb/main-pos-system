import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Phone,
  RefreshCw,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import {
  fetchPosMomoSettings,
  savePosMomoSettings,
  type PosMomoSettingsSafe,
} from '../lib/posMomoClient';

interface PosMomoSettingsProps {
  tenantId: string;
  businessName: string;
}

export const PosMomoSettings: React.FC<PosMomoSettingsProps> = ({
  tenantId,
  businessName,
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<PosMomoSettingsSafe | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [usePlatformFallback, setUsePlatformFallback] = useState(true);
  const [moolreApiUser, setMoolreApiUser] = useState('');
  const [moolreAccountNumber, setMoolreAccountNumber] = useState('');
  const [moolreApiKey, setMoolreApiKey] = useState('');
  const [moolreWebhookSecret, setMoolreWebhookSecret] = useState('');
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const data = await fetchPosMomoSettings(tenantId);
      setSettings(data);
      setEnabled(data.enabled);
      setUsePlatformFallback(data.usePlatformFallback);
      setMoolreApiUser(data.moolreApiUser || '');
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not load Mobile Money checkout settings.',
      });
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const saved = await savePosMomoSettings(tenantId, {
        enabled,
        usePlatformFallback,
        moolreApiUser: moolreApiUser.trim(),
        ...(moolreApiKey.trim() ? { moolreApiKey: moolreApiKey.trim() } : {}),
        ...(moolreAccountNumber.trim()
          ? { moolreAccountNumber: moolreAccountNumber.trim() }
          : {}),
        ...(moolreWebhookSecret.trim()
          ? { moolreWebhookSecret: moolreWebhookSecret.trim() }
          : {}),
      });
      setSettings(saved);
      setMoolreApiKey('');
      setMoolreAccountNumber('');
      setMoolreWebhookSecret('');
      setFeedback({
        kind: 'success',
        text: 'Mobile Money STK Push settings saved.',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not save Mobile Money settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClearCustom = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const saved = await savePosMomoSettings(tenantId, {
        clearCustomCredentials: true,
        usePlatformFallback: true,
      });
      setSettings(saved);
      setMoolreApiUser('');
      setMoolreApiKey('');
      setMoolreAccountNumber('');
      setMoolreWebhookSecret('');
      setUsePlatformFallback(saved.usePlatformFallback);
      setFeedback({ kind: 'success', text: 'Custom Moolre credentials cleared.' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not clear custom credentials.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCopyWebhook = async () => {
    if (!settings?.webhookUrl || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(settings.webhookUrl);
      setCopiedWebhook(true);
      window.setTimeout(() => setCopiedWebhook(false), 2500);
    } catch {
      // ignore clipboard error
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600 flex-shrink-0">
            <Phone className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-black text-base text-slate-900">
              Instant Mobile Money STK Push (Moolre)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Send PIN prompts straight to customers&apos; phones at {businessName} with auto network detection and zero manual reference typing.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {settings && (
            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                settings.hasCustomCredentials || (settings.usePlatformFallback && settings.platformConfigured)
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-amber-50 text-amber-700 border-amber-200'
              }`}
            >
              {settings.hasCustomCredentials
                ? `Shop Moolre (${settings.mode})`
                : settings.usePlatformFallback && settings.platformConfigured
                  ? `Platform Moolre (${settings.mode})`
                  : 'Setup Needed'}
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadSettings()}
            disabled={loading}
            className="p-2 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-800 hover:bg-slate-50 transition"
            title="Refresh MoMo status"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-xl border text-xs font-bold flex items-center gap-2 ${
            feedback.kind === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          {feedback.kind === 'success' ? (
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-4 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer">
            <div>
              <p className="font-bold text-slate-900">Enable Live MoMo PIN Prompt</p>
              <p className="text-[11px] text-slate-500">
                Cashiers push prompts via Moolre &amp; auto-confirm via webhook
              </p>
            </div>
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="w-5 h-5 accent-[#F28C28] rounded cursor-pointer"
            />
          </label>

          <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer">
            <div>
              <p className="font-bold text-slate-900">Use Platform Gateway Fallback</p>
              <p className="text-[11px] text-slate-500">
                Use server Moolre config when custom shop keys are blank
              </p>
            </div>
            <input
              type="checkbox"
              checked={usePlatformFallback}
              onChange={(e) => setUsePlatformFallback(e.target.checked)}
              className="w-5 h-5 accent-[#F28C28] rounded cursor-pointer"
            />
          </label>
        </div>

        <div className="rounded-xl border border-slate-200 p-4 space-y-3 bg-slate-50/40">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 font-bold text-slate-800">
              <KeyRound className="w-4 h-4 text-[#F28C28]" />
              <span>Your Shop&apos;s Moolre Merchant Credentials (Optional)</span>
            </div>
            {settings?.hasCustomCredentials && (
              <button
                type="button"
                onClick={handleClearCustom}
                disabled={saving}
                className="text-[11px] font-bold text-rose-600 hover:underline"
              >
                Clear custom keys
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-500">
            Enter your own Moolre merchant details so customer MoMo payments settle straight into your shop wallet. Keys stay on the server with owner-only access and are never sent to cashier browsers.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Moolre API Username</label>
              <input
                type="text"
                value={moolreApiUser}
                onChange={(e) => setMoolreApiUser(e.target.value)}
                placeholder="e.g. accracitymart"
                className="w-full p-2.5 bg-white border border-slate-300 rounded-xl font-semibold text-slate-900"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Moolre Account Number{' '}
                {settings?.moolreAccountNumberMasked && (
                  <span className="text-emerald-700 font-mono">
                    ({settings.moolreAccountNumberMasked})
                  </span>
                )}
              </label>
              <input
                type="text"
                value={moolreAccountNumber}
                onChange={(e) => setMoolreAccountNumber(e.target.value)}
                placeholder={
                  settings?.moolreAccountNumberMasked
                    ? 'Leave blank to keep existing account'
                    : 'e.g. 100000012345'
                }
                className="w-full p-2.5 bg-white border border-slate-300 rounded-xl font-mono text-slate-900"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Moolre Public API Key{' '}
                {settings?.hasApiKey && (
                  <span className="text-emerald-700">(Saved)</span>
                )}
              </label>
              <input
                type="password"
                value={moolreApiKey}
                onChange={(e) => setMoolreApiKey(e.target.value)}
                placeholder={settings?.hasApiKey ? '••••••••••••••••' : 'Paste X-API-PUBKEY'}
                className="w-full p-2.5 bg-white border border-slate-300 rounded-xl font-mono text-slate-900"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Moolre Webhook Secret{' '}
                {settings?.hasWebhookSecret && (
                  <span className="text-emerald-700">(Saved)</span>
                )}
              </label>
              <input
                type="password"
                value={moolreWebhookSecret}
                onChange={(e) => setMoolreWebhookSecret(e.target.value)}
                placeholder={
                  settings?.hasWebhookSecret ? '••••••••••••••••' : 'HMAC-SHA256 webhook secret'
                }
                className="w-full p-2.5 bg-white border border-slate-300 rounded-xl font-mono text-slate-900"
              />
            </div>
          </div>

          {settings?.webhookUrl && (
            <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                <span className="text-[11px] font-semibold text-slate-600 truncate">
                  Webhook URL: <code className="font-mono text-slate-900">{settings.webhookUrl}</code>
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyWebhook()}
                className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-bold text-slate-700 inline-flex items-center gap-1"
              >
                {copiedWebhook ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedWebhook ? 'Copied' : 'Copy Webhook URL'}</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || loading}
            className="px-5 py-2.5 rounded-xl bg-[#102A4C] hover:bg-slate-800 disabled:opacity-50 text-white font-extrabold text-xs shadow-sm transition cursor-pointer"
          >
            {saving ? 'Saving…' : 'Save Mobile Money Settings'}
          </button>
        </div>
      </form>
    </div>
  );
};
