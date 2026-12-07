import React, { useEffect, useState } from 'react';
import {
  Lock,
  Mail,
  User,
  Phone,
  ArrowRight,
  Eye,
  EyeOff,
  AlertCircle,
  Building,
  MapPin,
  KeyRound,
  UserCheck,
  Delete,
} from 'lucide-react';
import { UserAccount } from '../types';
import { db } from '../lib/supabaseClient';
import { normalizeGhanaPhone } from '../lib/smsReporting';
import { isValidCashierPin } from '../lib/pinAuth';

export interface AutoLockNotice {
  cashierId?: string;
  cashierName?: string;
  minutes: number;
  reason: 'inactivity' | 'manual';
  lockedAt: string;
}

interface AuthPageProps {
  initialTab?: 'login' | 'register';
  autoLockNotice?: AutoLockNotice | null;
  onLoginSuccess: (user: UserAccount) => void;
}

export const AuthPage: React.FC<AuthPageProps> = ({
  initialTab = 'login',
  autoLockNotice = null,
  onLoginSuccess,
}) => {
  const [activeTab, setActiveTab] = useState<'login' | 'register'>(
    autoLockNotice ? 'login' : initialTab
  );
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);

  // Login form state
  const [loginMode, setLoginMode] = useState<'owner' | 'cashier'>(
    autoLockNotice?.cashierId ? 'cashier' : 'owner'
  );
  const [loginEmail, setLoginEmail] = useState<string>('');
  const [loginPassword, setLoginPassword] = useState<string>('');
  const [cashiers, setCashiers] = useState<UserAccount[]>(() =>
    db.getUsers().filter((u) => u.role === 'cashier' && u.is_active)
  );
  const [selectedCashierId, setSelectedCashierId] = useState<string>(() => {
    const active = db.getUsers().filter((u) => u.role === 'cashier' && u.is_active);
    if (autoLockNotice?.cashierId && active.some((c) => c.id === autoLockNotice.cashierId)) {
      return autoLockNotice.cashierId;
    }
    return active[0]?.id ?? '';
  });
  const [cashierPin, setCashierPin] = useState<string>('');
  const [showCashierPin, setShowCashierPin] = useState<boolean>(false);

  // Register form state (supermarket shop registration)
  const [regFullName, setRegFullName] = useState<string>('');
  const [regEmail, setRegEmail] = useState<string>('');
  const [regPhone, setRegPhone] = useState<string>('');
  const [regPassword, setRegPassword] = useState<string>('');
  const [showRegPassword, setShowRegPassword] = useState<boolean>(false);
  const [regShopName, setRegShopName] = useState<string>('');
  const [regShopAddress, setRegShopAddress] = useState<string>('Accra, Ghana');

  useEffect(() => {
    if (!autoLockNotice) return;
    setActiveTab('login');
    setErrorMsg('');
    setCashierPin('');
    if (autoLockNotice.cashierId) {
      setLoginMode('cashier');
      setSelectedCashierId(autoLockNotice.cashierId);
    } else {
      setLoginMode('owner');
    }
  }, [autoLockNotice]);

  useEffect(() => {
    const syncCashiers = () => {
      const activeCashiers = db.getUsers().filter((u) => u.role === 'cashier' && u.is_active);
      setCashiers(activeCashiers);
      setSelectedCashierId((prev) => {
        if (prev && activeCashiers.some((c) => c.id === prev)) return prev;
        if (
          autoLockNotice?.cashierId &&
          activeCashiers.some((c) => c.id === autoLockNotice.cashierId)
        ) {
          return autoLockNotice.cashierId;
        }
        return activeCashiers[0]?.id ?? '';
      });
    };
    syncCashiers();
    return db.subscribe(syncCashiers);
  }, [autoLockNotice?.cashierId]);

  // Handle Owner / Admin Email & Password Login
  const handleLoginSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!loginEmail.trim()) {
      setErrorMsg('Please enter your registered email address.');
      return;
    }

    setLoading(true);
    setTimeout(async () => {
      const result = await db.login(loginEmail, loginPassword);
      setLoading(false);
      if (result.success && result.user) {
        onLoginSuccess(result.user);
      } else {
        setErrorMsg(result.message || 'Login failed. Please check your credentials.');
      }
    }, 200);
  };

  // Handle Cashier 5-Digit PIN Login (POS access only)
  const handleCashierPinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!selectedCashierId) {
      setErrorMsg('Please select a cashier account.');
      return;
    }

    if (!isValidCashierPin(cashierPin)) {
      setErrorMsg('Please enter your 5-digit cashier PIN.');
      return;
    }

    setLoading(true);
    try {
      const result = await db.loginWithPin(selectedCashierId, cashierPin);
      if (result.success && result.user) {
        setCashierPin('');
        onLoginSuccess(result.user);
      } else {
        setErrorMsg(result.message || 'Invalid cashier PIN.');
      }
    } finally {
      setLoading(false);
    }
  };

  const appendPinDigit = (digit: string) => {
    setErrorMsg('');
    setCashierPin((prev) => (prev.length < 5 ? `${prev}${digit}` : prev));
  };

  // Handle Registration
  const handleRegisterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!regShopName.trim()) {
      setErrorMsg('Please enter your supermarket or shop name.');
      return;
    }

    if (!regFullName.trim() || !regEmail.trim()) {
      setErrorMsg('Please complete all required contact fields.');
      return;
    }

    if (!regPhone.trim()) {
      setErrorMsg('Please enter the shop owner phone number for SMS alerts.');
      return;
    }

    const phoneCheck = normalizeGhanaPhone(regPhone);
    if (!phoneCheck.ok) {
      setErrorMsg(phoneCheck.error);
      return;
    }

    if (!regPassword.trim()) {
      setErrorMsg('Please choose a secure account password.');
      return;
    }

    const ownerPhoneE164 = phoneCheck.e164;

    setLoading(true);
    setTimeout(async () => {
      // When a Supabase client is configured, registration goes through the
      // trusted server-side path (auth.signUp + SECURITY DEFINER RPC) so no
      // tenant/profile/membership row is ever inserted directly by the client.
      // With no client (pure-offline till / test harness) it falls back to the
      // device-local path, which never touches the mirror.
      const result = db.getConfig().url
        ? await db.registerOnline({
            full_name: regFullName,
            email: regEmail,
            phone: ownerPhoneE164,
            password: regPassword,
            shop_name: regShopName,
            shop_address: regShopAddress,
          })
        : db.register({
            full_name: regFullName,
            email: regEmail,
            phone: ownerPhoneE164,
            password: regPassword,
            role: 'shop_owner',
            shop_name: regShopName,
            shop_address: regShopAddress,
          });

      setLoading(false);
      if (result.success && result.user) {
        onLoginSuccess(result.user);
      } else {
        setErrorMsg(result.message || 'Registration failed.');
      }
    }, 300);
  };

  return (
    <div className="min-h-screen bg-[#0E1E38] text-slate-100 flex flex-col justify-between selection:bg-[#F28C28] selection:text-white font-['Montserrat',sans-serif]">
      {/* Background ambient decorative shapes */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-40 -left-40 w-96 h-96 bg-[#F28C28]/10 rounded-full blur-3xl" />
        <div className="absolute top-1/2 -right-40 w-96 h-96 bg-blue-600/10 rounded-full blur-3xl" />
        <div className="absolute bottom-10 left-1/4 w-80 h-80 bg-orange-600/10 rounded-full blur-3xl" />
      </div>

      {/* Top Brand Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#102A4C]/70 backdrop-blur-md px-6 py-4 transition-shadow duration-300">
        <div className="max-w-7xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img
              src="/logo.png"
              alt="SamTill"
              className="h-12 w-auto flex-shrink-0 rounded-xl bg-white shadow-lg shadow-black/25"
            />
            <div>
              <p className="text-[11px] text-slate-400">Point of sale for supermarkets in Ghana</p>
            </div>
          </div>

          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>Works online and offline</span>
            </div>
            <a
              href="/"
              className="text-xs font-bold text-orange-300 transition-colors hover:text-orange-200"
            >
              ← Back to home
            </a>
          </div>
        </div>
      </header>

      {/* Main Authentication Section: the auth form (Sign In / Register) */}
      <main className="relative z-10 flex-1 flex items-center justify-center p-4 sm:p-6 md:p-8 lg:p-12 my-2">
        <div className="w-full max-w-2xl mx-auto">
          
          {/* ======================================================== */}
          {/* THE INTERACTIVE AUTH FORM (Sign In / Register) */}
          {/* ======================================================== */}
          <div className="flex flex-col justify-center">
            <div className="w-full bg-white text-slate-900 rounded-3xl shadow-2xl border border-slate-200/80 overflow-hidden flex flex-col">
              
              {/* Form Top Switcher & Header */}
              <div className="bg-[#102A4C] text-white p-6 sm:p-7 relative overflow-hidden">
                <div className="absolute top-0 right-0 translate-x-8 -translate-y-8 w-36 h-36 bg-[#F28C28]/20 rounded-full blur-2xl pointer-events-none" />
                
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div>
                    <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
                      {activeTab === 'login' ? 'Welcome Back' : 'Create an Account'}
                    </h1>
                    <p className="text-xs sm:text-sm text-slate-300 mt-1 font-medium">
                      {activeTab === 'login'
                        ? 'Sign in to access your retail workspace.'
                        : 'Register a new supermarket store workspace.'}
                    </p>
                  </div>

                  {/* Toggle Tabs */}
                  <div className="inline-flex p-1 bg-slate-800/90 rounded-2xl border border-slate-700 self-start sm:self-auto">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('login');
                        setErrorMsg('');
                      }}
                      className={`px-5 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                        activeTab === 'login'
                          ? 'bg-[#F28C28] text-white shadow-md shadow-orange-500/30'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('register');
                        setErrorMsg('');
                      }}
                      className={`px-5 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                        activeTab === 'register'
                          ? 'bg-[#F28C28] text-white shadow-md shadow-orange-500/30'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Register
                    </button>
                  </div>
                </div>
              </div>

              {/* Form Body Container */}
              <div className="p-6 sm:p-8 flex-1">
                {autoLockNotice && activeTab === 'login' && (
                  <div
                    role="status"
                    className="mb-5 p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs flex items-start gap-2.5"
                  >
                    <Lock className="w-4 h-4 flex-shrink-0 text-amber-600 mt-0.5" />
                    <div>
                      <p className="font-bold">
                        {autoLockNotice.reason === 'manual'
                          ? 'Cashier POS Locked'
                          : `Till Auto-Locked After ${autoLockNotice.minutes} Minute${autoLockNotice.minutes === 1 ? '' : 's'} of Inactivity`}
                      </p>
                      <p className="mt-0.5 text-amber-800">
                        {autoLockNotice.cashierId
                          ? `${autoLockNotice.cashierName || 'Cashier'} was logged out automatically. Enter your 5-digit cashier PIN to resume.`
                          : `${autoLockNotice.cashierName || 'Operator'} was logged out automatically. Sign in to resume.`}
                      </p>
                    </div>
                  </div>
                )}

                {errorMsg && (
                  <div className="mb-5 p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs flex items-center gap-2.5">
                    <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-600" />
                    <span className="font-semibold">{errorMsg}</span>
                  </div>
                )}

                {/* ===================== SIGN IN VIEW ===================== */}
                {activeTab === 'login' ? (
                  <div>
                    {/* Mode Switcher: Owner / Admin (Email & Password) vs Cashier (5-Digit PIN) */}
                    <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-2xl mb-5">
                      <button
                        type="button"
                        onClick={() => {
                          setLoginMode('owner');
                          setErrorMsg('');
                        }}
                        className={`py-2.5 px-3 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                          loginMode === 'owner'
                            ? 'bg-white text-[#102A4C] shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Lock className="w-3.5 h-3.5" />
                        <span>Owner / Admin Login</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLoginMode('cashier');
                          setErrorMsg('');
                        }}
                        className={`py-2.5 px-3 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer ${
                          loginMode === 'cashier'
                            ? 'bg-white text-[#102A4C] shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <KeyRound className="w-3.5 h-3.5 text-[#F28C28]" />
                        <span>Cashier 5-Digit PIN</span>
                      </button>
                    </div>

                    {loginMode === 'owner' ? (
                      <form onSubmit={handleLoginSubmit} className="space-y-4">
                        <div>
                          <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                            Email Address
                          </label>
                          <div className="relative">
                            <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              required
                              placeholder="Enter your registered email address"
                              value={loginEmail}
                              onChange={(e) => setLoginEmail(e.target.value)}
                              className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28] focus:bg-white transition"
                            />
                          </div>
                        </div>

                        <div>
                          <div className="flex items-center justify-between mb-1.5">
                            <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                              Password
                            </label>
                            <a
                              href="/#/forgot-password"
                              className="text-xs font-semibold text-[#F28C28] hover:underline"
                            >
                              Forgot password?
                            </a>
                          </div>
                          <div className="relative">
                            <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                            <input
                              type={showPassword ? 'text' : 'password'}
                              required
                              placeholder="Enter your account password"
                              value={loginPassword}
                              onChange={(e) => setLoginPassword(e.target.value)}
                              className="w-full pl-10 pr-10 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28] focus:bg-white transition"
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword(!showPassword)}
                              aria-label={showPassword ? 'Hide password' : 'Show password'}
                              title={showPassword ? 'Hide password' : 'Show password'}
                              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                            >
                              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={loading}
                          className="w-full mt-2 py-3 bg-[#F28C28] hover:bg-orange-600 text-white font-bold text-sm rounded-xl transition shadow-lg shadow-orange-500/25 flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                        >
                          <span>{loading ? 'Authenticating...' : 'Sign In to Workspace'}</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </form>
                    ) : (
                      <form onSubmit={(e) => void handleCashierPinSubmit(e)} className="space-y-4">
                        {cashiers.length === 0 ? (
                          <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs leading-relaxed">
                            <p className="font-bold">No cashiers added to this till yet.</p>
                            <p className="mt-1">
                              Ask the Shop Owner to sign in once on this device and create cashiers
                              under <strong>Staff → Add Cashier</strong> to generate their 5-digit POS PIN.
                            </p>
                          </div>
                        ) : (
                          <>
                            <div>
                              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                                Select Cashier
                              </label>
                              <div className="relative">
                                <UserCheck className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                                <select
                                  value={selectedCashierId}
                                  onChange={(e) => {
                                    setSelectedCashierId(e.target.value);
                                    setErrorMsg('');
                                  }}
                                  className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs sm:text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28] focus:bg-white transition"
                                >
                                  {cashiers.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.full_name}
                                      {c.shop_name ? ` — ${c.shop_name}` : ''}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            <div>
                              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                                Cashier 5-Digit PIN
                              </label>
                              <div className="relative">
                                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                                <input
                                  type={showCashierPin ? 'text' : 'password'}
                                  inputMode="numeric"
                                  maxLength={5}
                                  required
                                  placeholder="•••••"
                                  value={cashierPin}
                                  onChange={(e) => {
                                    const digits = e.target.value.replace(/\D/g, '').slice(0, 5);
                                    setCashierPin(digits);
                                    if (errorMsg) setErrorMsg('');
                                  }}
                                  className="w-full pl-10 pr-10 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-center font-mono text-lg font-black tracking-[0.45em] text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28] focus:bg-white transition"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowCashierPin((v) => !v)}
                                  aria-label={showCashierPin ? 'Hide PIN' : 'Show PIN'}
                                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                                >
                                  {showCashierPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                              </div>
                            </div>

                            {/* Touch-friendly 5-digit POS keypad */}
                            <div className="grid grid-cols-3 gap-2 pt-1">
                              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                                <button
                                  key={digit}
                                  type="button"
                                  onClick={() => appendPinDigit(digit)}
                                  className="py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-slate-900 font-bold text-base transition cursor-pointer"
                                >
                                  {digit}
                                </button>
                              ))}
                              <button
                                type="button"
                                onClick={() => {
                                  setCashierPin('');
                                  setErrorMsg('');
                                }}
                                className="py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-xs transition cursor-pointer"
                              >
                                Clear
                              </button>
                              <button
                                type="button"
                                onClick={() => appendPinDigit('0')}
                                className="py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-slate-900 font-bold text-base transition cursor-pointer"
                              >
                                0
                              </button>
                              <button
                                type="button"
                                aria-label="Backspace"
                                onClick={() => setCashierPin((prev) => prev.slice(0, -1))}
                                className="py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold flex items-center justify-center transition cursor-pointer"
                              >
                                <Delete className="w-4 h-4" />
                              </button>
                            </div>

                            <button
                              type="submit"
                              disabled={loading || cashierPin.length !== 5}
                              className="w-full py-3 bg-[#102A4C] hover:bg-slate-800 text-white font-bold text-sm rounded-xl transition shadow-lg shadow-slate-900/20 flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                            >
                              <span>{loading ? 'Verifying PIN...' : 'Open Cashier POS'}</span>
                              <ArrowRight className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </form>
                    )}

                    <div className="mt-6 text-center pt-4 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('register');
                          setErrorMsg('');
                        }}
                        className="text-xs font-semibold text-[#F28C28] hover:underline cursor-pointer"
                      >
                        Don&apos;t have an account? Register your Supermarket Store &rarr;
                      </button>
                    </div>
                  </div>
                ) : (
                  /* ===================== REGISTRATION VIEW ===================== */
                  /* (Account role selector removed - registers direct store workspace) */
                  <form onSubmit={handleRegisterSubmit} className="space-y-4">
                    {/* Supermarket Store Information */}
                    <div className="p-3.5 bg-orange-50/60 border border-orange-200 rounded-xl space-y-3">
                      <div>
                        <label className="block text-xs font-bold uppercase tracking-wider text-orange-950 mb-1">
                          Supermarket / Shop Name *
                        </label>
                        <div className="relative">
                          <Building className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            required
                            placeholder="e.g. Accra City Supermarket"
                            value={regShopName}
                            onChange={(e) => setRegShopName(e.target.value)}
                            className="w-full pl-10 pr-3 py-2 bg-white border border-orange-300 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28]"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold uppercase tracking-wider text-orange-950 mb-1">
                          Store Location / City
                        </label>
                        <div className="relative">
                          <MapPin className="w-4 h-4 text-orange-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            placeholder="e.g. Oxford Street, Osu, Accra"
                            value={regShopAddress}
                            onChange={(e) => setRegShopAddress(e.target.value)}
                            className="w-full pl-10 pr-3 py-2 bg-white border border-orange-300 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Personal Information */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1">
                          Full Name *
                        </label>
                        <div className="relative">
                          <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            required
                            placeholder="e.g. Yaw Boateng"
                            value={regFullName}
                            onChange={(e) => setRegFullName(e.target.value)}
                            className="w-full pl-10 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28]"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1">
                          Owner Phone (for SMS Alerts) *
                        </label>
                        <div className="relative">
                          <Phone className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="tel"
                            required
                            placeholder="e.g. 024 123 4567 or +233 24 123 4567"
                            value={regPhone}
                            onChange={(e) => setRegPhone(e.target.value)}
                            className="w-full pl-10 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28]"
                          />
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500">
                          Used automatically as your SMS sales &amp; shift-closing alert number.
                        </p>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1">
                        Email Address *
                      </label>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          required
                          placeholder="e.g. owner@example.com"
                          value={regEmail}
                          onChange={(e) => setRegEmail(e.target.value)}
                          className="w-full pl-10 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1">
                        Password *
                      </label>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type={showRegPassword ? 'text' : 'password'}
                          required
                          placeholder="Create a password"
                          value={regPassword}
                          onChange={(e) => setRegPassword(e.target.value)}
                          className="w-full pl-10 pr-10 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#F28C28]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowRegPassword((v) => !v)}
                          aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                          title={showRegPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          {showRegPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full py-3 bg-[#102A4C] hover:bg-slate-800 text-white font-bold text-sm rounded-xl transition shadow-lg shadow-slate-900/20 flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                    >
                      <span>{loading ? 'Creating Supermarket Store...' : 'Complete Registration & Sign In'}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>

                    <div className="mt-3 text-center">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('login');
                          setErrorMsg('');
                        }}
                        className="text-xs font-semibold text-[#F28C28] hover:underline cursor-pointer"
                      >
                        Already have an account? Sign in here &rarr;
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          </div>

        </div>
      </main>

      {/* Footer */}
      <footer className="relative z-10 py-4 text-center text-xs text-slate-400 border-t border-slate-800/80">
        &copy; 2026 SamTill POS
      </footer>
    </div>
  );
};
