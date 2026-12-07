import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  MessageSquare,
  Phone,
  RefreshCw,
  Send,
  ShieldCheck,
} from 'lucide-react';
import {
  fetchOwnerSmsHistory,
  fetchOwnerSmsSettings,
  saveOwnerSmsSettings,
  sendOwnerTestSms,
} from '../lib/smsClient';
import {
  DEFAULT_BUSINESS_TIMEZONE,
  DEFAULT_DAILY_REPORT_TIME,
  normalizeGhanaPhone,
} from '../lib/smsReporting';
import type { SmsDeliveryStatus, SmsReportLog, SmsReportType } from '../types';

interface SmsReportingSettingsProps {
  tenantId: string;
  businessName: string;
  initialTimezone?: string;
  ownerPhone?: string;
}

const TIMEZONE_OPTIONS = [
  { value: 'Africa/Accra', label: 'Africa/Accra (GMT)' },
  { value: 'UTC', label: 'UTC' },
  { value: 'Africa/Lagos', label: 'Africa/Lagos (WAT)' },
  { value: 'Africa/Nairobi', label: 'Africa/Nairobi (EAT)' },
  { value: 'Africa/Johannesburg', label: 'Africa/Johannesburg (SAST)' },
  { value: 'Europe/London', label: 'Europe/London' },
];

const REPORT_TYPE_LABELS: Record<SmsReportType, string> = {
  SHIFT_CLOSING: 'Shift Closing',
  DAILY_SUMMARY: 'Daily Summary',
  MONTHLY_SUMMARY: 'Monthly Report',
  TEST_SMS: 'Test SMS',
};

const STATUS_BADGE: Record<SmsDeliveryStatus, string> = {
  delivered: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  submitted: 'bg-blue-100 text-blue-800 border-blue-200',
  processing: 'bg-amber-100 text-amber-800 border-amber-200',
  pending: 'bg-slate-100 text-slate-700 border-slate-200',
  failed: 'bg-rose-100 text-rose-800 border-rose-200',
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'None yet';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString();
}

export const SmsReportingSettings: React.FC<SmsReportingSettingsProps> = ({
  tenantId,
  businessName,
  initialTimezone,
  ownerPhone,
}) => {
  const ownerPhoneCheck = ownerPhone ? normalizeGhanaPhone(ownerPhone) : null;
  const defaultOwnerPhone = ownerPhoneCheck?.ok
    ? ownerPhoneCheck.e164
    : (ownerPhone ?? '').trim();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [refreshingLogs, setRefreshingLogs] = useState(false);

  const [recipientPhone, setRecipientPhone] = useState(defaultOwnerPhone);
  const [shiftEnabled, setShiftEnabled] = useState(false);
  const [dailyEnabled, setDailyEnabled] = useState(false);
  const [monthlyEnabled, setMonthlyEnabled] = useState(false);
  const [dailyReportTime, setDailyReportTime] = useState(DEFAULT_DAILY_REPORT_TIME);
  const [timezone, setTimezone] = useState(initialTimezone || DEFAULT_BUSINESS_TIMEZONE);
  const [lastSuccessAt, setLastSuccessAt] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<'all' | 'failed' | 'delivered' | 'submitted'>('all');
  const [logs, setLogs] = useState<SmsReportLog[]>([]);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);

  const loadData = useCallback(
    async (refreshPending = false) => {
      try {
        if (refreshPending) setRefreshingLogs(true);
        else setLoading(true);

        const [settings, history] = await Promise.all([
          fetchOwnerSmsSettings(tenantId),
          fetchOwnerSmsHistory(tenantId, {
            status: statusFilter === 'all' ? undefined : statusFilter,
            refresh: refreshPending,
            limit: 40,
          }),
        ]);

        setRecipientPhone(settings.recipient_phone || defaultOwnerPhone);
        setShiftEnabled(settings.shift_closing_enabled);
        setDailyEnabled(settings.daily_summary_enabled);
        setMonthlyEnabled(settings.monthly_summary_enabled);
        setDailyReportTime(settings.daily_report_time || DEFAULT_DAILY_REPORT_TIME);
        setTimezone(settings.timezone || initialTimezone || DEFAULT_BUSINESS_TIMEZONE);
        setLastSuccessAt(settings.last_successful_report_at ?? null);
        setLogs(history);
      } catch (err) {
        setRecipientPhone((prev) => prev || defaultOwnerPhone);
        setBanner({
          ok: false,
          text:
            err instanceof Error
              ? err.message
              : 'Could not load SMS reporting configuration.',
        });
      } finally {
        setLoading(false);
        setRefreshingLogs(false);
      }
    },
    [tenantId, statusFilter, initialTimezone, defaultOwnerPhone],
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const phoneTrimmed = recipientPhone.trim();
  const phoneCheck = phoneTrimmed ? normalizeGhanaPhone(phoneTrimmed) : null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);

    if (phoneTrimmed && phoneCheck && !phoneCheck.ok) {
      setBanner({ ok: false, text: phoneCheck.error });
      return;
    }
    if ((shiftEnabled || dailyEnabled || monthlyEnabled) && !phoneTrimmed) {
      setBanner({
        ok: false,
        text: 'Enter a valid Ghanaian recipient phone number before enabling automated SMS reports.',
      });
      return;
    }

    setSaving(true);
    try {
      const saved = await saveOwnerSmsSettings(tenantId, {
        recipient_phone: phoneCheck?.ok ? phoneCheck.e164 : '',
        shift_closing_enabled: shiftEnabled,
        daily_summary_enabled: dailyEnabled,
        monthly_summary_enabled: monthlyEnabled,
        daily_report_time: dailyReportTime,
        timezone,
      });
      setRecipientPhone(saved.recipient_phone || '');
      setLastSuccessAt(saved.last_successful_report_at ?? null);
      setBanner({ ok: true, text: 'Automated SMS reporting settings saved.' });
    } catch (err) {
      setBanner({
        ok: false,
        text: err instanceof Error ? err.message : 'Could not save SMS reporting settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async () => {
    setBanner(null);
    const check = normalizeGhanaPhone(recipientPhone);
    if (!check.ok) {
      setBanner({ ok: false, text: check.error });
      return;
    }

    setTesting(true);
    try {
      await sendOwnerTestSms(tenantId, check.e164);
      setBanner({
        ok: true,
        text: `Test SMS submitted to ${check.e164} via SasuSync.`,
      });
      await loadData(false);
    } catch (err) {
      setBanner({
        ok: false,
        text: err instanceof Error ? err.message : 'Test SMS delivery failed.',
      });
      await loadData(false);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="lg:col-span-2 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-[#F28C28]" />
            <h3 className="text-lg font-black text-slate-900">
              Automated SMS Financial Reporting
            </h3>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#102A4C] text-white">
              <ShieldCheck className="w-3 h-3 text-[#F28C28]" />
              Owner Only
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Remote SasuSync SMS summaries calculated directly from recorded sales, shifts, cash
            movements, and expenses for <strong>{businessName}</strong>.
          </p>
        </div>

        <div className="text-xs bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 flex items-center gap-2">
          <Clock className="w-4 h-4 text-[#F28C28] flex-shrink-0" />
          <div>
            <p className="text-[10px] uppercase tracking-wider font-bold text-slate-400">
              Last Successful Report
            </p>
            <p className="font-bold text-slate-800">{formatDateTime(lastSuccessAt)}</p>
          </div>
        </div>
      </div>

      {banner && (
        <div
          role="status"
          className={`p-3 rounded-xl border text-xs font-bold flex items-center gap-2 ${
            banner.ok
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {banner.ok ? (
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {loading ? (
        <div className="py-8 text-center text-xs font-semibold text-slate-500">
          Loading SMS reporting configuration…
        </div>
      ) : (
        <form onSubmit={handleSave} className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
          {/* Left column: Recipient, Schedule & Timezone */}
          <div className="space-y-4">
            <div>
              <label className="block font-bold text-slate-800 mb-1">
                Business Owner Recipient Phone (Ghana)
              </label>
              <div className="relative">
                <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="tel"
                  value={recipientPhone}
                  onChange={(e) => setRecipientPhone(e.target.value)}
                  placeholder="+233241234567 or 0241234567"
                  className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                />
              </div>
              {phoneTrimmed && phoneCheck && (
                <p
                  className={`mt-1 text-[11px] font-semibold ${
                    phoneCheck.ok ? 'text-emerald-600' : 'text-rose-600'
                  }`}
                >
                  {phoneCheck.ok
                    ? `Normalized SMS alert recipient: ${phoneCheck.e164}${
                        defaultOwnerPhone && phoneCheck.e164 === defaultOwnerPhone
                          ? ' (from registered owner phone)'
                          : ''
                      }`
                    : phoneCheck.error}
                </p>
              )}
              {!phoneTrimmed && (
                <p className="mt-1 text-[11px] text-slate-500">
                  Accepts Ghanaian MTN, Telecel, AT numbers (+233…, 233…, or 0…).
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-800 mb-1">
                  Daily Report Time
                </label>
                <input
                  type="time"
                  value={dailyReportTime}
                  onChange={(e) => setDailyReportTime(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-500">Local business time (24h)</p>
              </div>

              <div>
                <label className="block font-bold text-slate-800 mb-1">
                  Business Timezone
                </label>
                <select
                  value={
                    TIMEZONE_OPTIONS.some((t) => t.value === timezone) ? timezone : 'Africa/Accra'
                  }
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:ring-2 focus:ring-[#F28C28] focus:outline-none"
                >
                  {TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 bg-[#F28C28] hover:bg-orange-600 disabled:opacity-60 text-white rounded-xl font-extrabold transition"
              >
                {saving ? 'Saving…' : 'Save SMS Settings'}
              </button>

              <button
                type="button"
                disabled={testing || !phoneTrimmed}
                onClick={() => void handleSendTest()}
                className="px-4 py-2.5 bg-[#102A4C] hover:bg-slate-800 disabled:opacity-50 text-white rounded-xl font-bold transition inline-flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{testing ? 'Sending Test…' : 'Send Test SMS'}</span>
              </button>
            </div>
          </div>

          {/* Right column: Report Type Toggles */}
          <div className="space-y-3">
            <label className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer hover:bg-slate-50 transition">
              <div>
                <p className="font-bold text-slate-900">Cashier Shift Closing SMS</p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Automatically sends shift sales breakdown, cash in/out, expected vs counted
                  cash, and shortage/surplus whenever a cashier closes their shift.
                </p>
              </div>
              <input
                type="checkbox"
                checked={shiftEnabled}
                onChange={(e) => setShiftEnabled(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[#F28C28] rounded"
              />
            </label>

            <label className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer hover:bg-slate-50 transition">
              <div>
                <p className="font-bold text-slate-900">Daily Business Summary SMS</p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  End-of-day gross/net sales, discounts, refunds, payment totals, expenses, and
                  gross profit when product cost data is complete.
                </p>
              </div>
              <input
                type="checkbox"
                checked={dailyEnabled}
                onChange={(e) => setDailyEnabled(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[#F28C28] rounded"
              />
            </label>

            <label className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer hover:bg-slate-50 transition">
              <div>
                <p className="font-bold text-slate-900">Monthly Financial Report SMS</p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Delivered after month-end covering monthly sales, expenses, COGS, profit, cash
                  shortages/surpluses, and best-performing day.
                </p>
              </div>
              <input
                type="checkbox"
                checked={monthlyEnabled}
                onChange={(e) => setMonthlyEnabled(e.target.checked)}
                className="mt-1 h-4 w-4 accent-[#F28C28] rounded"
              />
            </label>
          </div>
        </form>
      )}

      {/* Delivery History & Failed Notification Logs */}
      <div className="pt-4 border-t border-slate-200 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-black text-slate-900">
              SMS Delivery History &amp; Failed Alerts
            </h4>
            <p className="text-[11px] text-slate-500">
              Idempotent report log with SasuSync delivery tracking and automatic retry counts.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {(['all', 'failed', 'delivered', 'submitted'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-2.5 py-1 rounded-lg font-bold capitalize border transition ${
                  statusFilter === tab
                    ? 'bg-[#102A4C] text-white border-[#102A4C]'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {tab}
              </button>
            ))}

            <button
              type="button"
              disabled={refreshingLogs}
              onClick={() => void loadData(true)}
              className="px-2.5 py-1 rounded-lg border border-slate-300 font-bold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${refreshingLogs ? 'animate-spin' : ''}`} />
              <span>Sync Status</span>
            </button>
          </div>
        </div>

        {logs.length === 0 ? (
          <div className="p-6 rounded-xl bg-slate-50 border border-slate-200 text-center text-xs text-slate-500">
            No SMS notification records matching the selected filter yet.
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                  <th className="py-2.5 px-3">Report</th>
                  <th className="py-2.5 px-3">Period</th>
                  <th className="py-2.5 px-3">Recipient</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Retries</th>
                  <th className="py-2.5 px-3">Timestamp</th>
                  <th className="py-2.5 px-3 text-right">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((log) => (
                  <React.Fragment key={log.id}>
                    <tr className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3 font-bold text-slate-900">
                        {REPORT_TYPE_LABELS[log.report_type] || log.report_type}
                        {log.message_parts > 1 && (
                          <span className="ml-1 text-[10px] text-slate-500 font-semibold">
                            ({log.message_parts} parts)
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600">
                        {log.period_key.length > 22
                          ? `${log.period_key.slice(0, 22)}…`
                          : log.period_key}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 font-medium">
                        {log.recipient_phone}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${
                            STATUS_BADGE[log.status] || STATUS_BADGE.pending
                          }`}
                        >
                          {log.status}
                        </span>
                        {log.failure_reason && (
                          <p className="text-[11px] text-rose-600 mt-0.5 max-w-xs">
                            {log.failure_reason}
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 font-semibold">
                        {log.retry_count}
                      </td>
                      <td className="py-2.5 px-3 text-slate-500 text-[11px]">
                        {formatDateTime(log.delivered_at || log.sent_at || log.created_at)}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedLogId((prev) => (prev === log.id ? null : log.id))
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                        >
                          <Eye className="w-3 h-3" />
                          <span>{expandedLogId === log.id ? 'Hide' : 'View'}</span>
                        </button>
                      </td>
                    </tr>
                    {expandedLogId === log.id && (
                      <tr className="bg-slate-50/80">
                        <td colSpan={7} className="p-3">
                          <pre className="whitespace-pre-wrap font-mono text-[11px] text-slate-800 bg-white p-3 rounded-lg border border-slate-200">
                            {log.message_body}
                          </pre>
                          {(log.provider_task_id || log.provider_message_id) && (
                            <p className="mt-1.5 text-[10px] text-slate-500 font-mono">
                              {log.provider_task_id ? `Task ID: ${log.provider_task_id} ` : ''}
                              {log.provider_message_id
                                ? `• Msg ID: ${log.provider_message_id}`
                                : ''}
                            </p>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
