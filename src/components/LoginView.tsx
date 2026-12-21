import React, { useState } from 'react';
import {
  Building2,
  Eye,
  EyeOff,
  Keyboard,
  Lock,
  RefreshCw,
  ShieldCheck,
  User,
} from 'lucide-react';
import loginBgImage from '../assets/images/pharmacy_login_bg_1797844050458.jpg';
import { AuthUser, PHARMACIES, PharmacyId } from '../types/pharmacies';

interface LoginViewProps {
  adminConfigured: boolean;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

interface MathChallenge {
  a: number;
  b: number;
}

function createMathChallenge(): MathChallenge {
  return {
    a: Math.floor(Math.random() * 8) + 2,
    b: Math.floor(Math.random() * 7) + 1,
  };
}

const MARQUEE_SEGMENT =
  'Daily Expense Sheet Module   •   A project of Nfe Digital Services   •   Powered by nfe.academy   •   Muhammad Asif 0312-6710516 (WhatsApp)';

export const LoginView: React.FC<LoginViewProps> = ({
  adminConfigured,
  onAuthenticated,
}) => {
  const [mode, setMode] = useState<'pharmacy' | 'admin'>('pharmacy');
  const [selectedPharmacyId, setSelectedPharmacyId] = useState<PharmacyId>('er_pharmacy');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [challenge, setChallenge] = useState<MathChallenge>(() => createMathChallenge());
  const [challengeAnswer, setChallengeAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const isFirstRunSetup = !adminConfigured;

  const refreshChallenge = () => {
    setChallenge(createMathChallenge());
    setChallengeAnswer('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const cleanUser = username.trim();
    if (!cleanUser || !password) {
      setErrorMsg('Please enter both username and password.');
      return;
    }

    if (isFirstRunSetup) {
      if (cleanUser.length < 3) {
        setErrorMsg('Username must be at least 3 characters.');
        return;
      }
      if (password.length < 6) {
        setErrorMsg('Password must be at least 6 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Passwords do not match.');
        return;
      }
    } else {
      const parsedAnswer = Number(challengeAnswer.trim());
      if (challengeAnswer.trim() === '' || parsedAnswer !== challenge.a + challenge.b) {
        setErrorMsg(`Please answer the security check correctly (${challenge.a} + ${challenge.b}).`);
        refreshChallenge();
        return;
      }
    }

    try {
      setSubmitting(true);
      const endpoint = isFirstRunSetup ? '/api/auth/setup-admin' : '/api/auth/login';
      const body = isFirstRunSetup
        ? { username: cleanUser, displayName: displayName.trim(), password }
        : mode === 'admin'
          ? { scope: 'admin', username: cleanUser, password }
          : { scope: 'pharmacy', pharmacyId: selectedPharmacyId, username: cleanUser, password };

      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const payload = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setErrorMsg(payload.error || 'Sign-in failed. Please verify your details.');
        if (!isFirstRunSetup) refreshChallenge();
        return;
      }

      if (payload.token && payload.user) {
        setPassword('');
        setConfirmPassword('');
        setChallengeAnswer('');
        onAuthenticated(payload.token as string, payload.user as AuthUser);
      } else {
        setErrorMsg('Unexpected response from server.');
      }
    } catch {
      setErrorMsg('Unable to reach the server. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="h-dvh max-h-dvh w-full relative flex flex-col justify-between bg-[#EDF7F5] overflow-hidden">
      {/* Right-aligned full-bleed clinical backdrop with seamless left fade */}
      <div className="absolute inset-0 pointer-events-none select-none overflow-hidden" aria-hidden="true">
        <img
          src={loginBgImage}
          alt=""
          className="w-full h-full object-cover object-right opacity-30 lg:opacity-100"
        />
        <div
          className="hidden lg:block absolute inset-0"
          style={{
            background:
              'linear-gradient(90deg, #EDF7F5 0%, #EFF8F6 38%, rgba(239, 248, 246, 0.96) 45%, rgba(239, 248, 246, 0.45) 55%, rgba(239, 248, 246, 0) 68%)',
          }}
        />
        <div
          className="lg:hidden absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(237, 247, 245, 0.88) 0%, rgba(237, 247, 245, 0.94) 100%)',
          }}
        />
      </div>

      {/* Main Split Content — strictly centered within remaining viewport height */}
      <main className="relative z-10 flex-1 min-h-0 w-full max-w-[1400px] mx-auto px-4 sm:px-8 lg:px-14 xl:px-20 py-3 sm:py-4 flex items-center overflow-hidden">
        <div className="w-full max-w-[410px] xl:max-w-[430px] mx-auto lg:mx-0">
          {/* Original Pharmacy Brand Header */}
          <div className="flex items-center gap-3 mb-3 sm:mb-4">
            <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-[#0D8A65] text-white flex items-center justify-center shadow-sm shrink-0">
              {isFirstRunSetup ? (
                <ShieldCheck className="w-5 h-5 sm:w-6 sm:h-6" />
              ) : (
                <svg
                  viewBox="0 0 28 28"
                  className="w-6 h-6 sm:w-7 sm:h-7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="4" y="4" width="20" height="20" rx="4" opacity="0.35" />
                  <path d="M14 9v10M9 14h10" />
                </svg>
              )}
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-base sm:text-xl font-bold tracking-tight leading-tight text-[#0B6FA4]">
                Daily Expense Sheet
                <span className="block text-[#0F766E]">Module</span>
              </h1>
              <p className="text-[11px] font-medium text-slate-600 mt-0.5 truncate">
                A project of Nfe Digital Services
              </p>
            </div>
          </div>

          {/* Login Card */}
          <form
            onSubmit={handleSubmit}
            className="bg-white rounded-2xl border border-slate-200/80 shadow-[0_14px_40px_rgba(11,79,74,0.08)] p-4 sm:p-6 space-y-2.5 sm:space-y-3.5"
          >
            <div>
              <h2 className="font-display text-lg sm:text-[22px] font-bold text-slate-900 leading-tight">
                {isFirstRunSetup
                  ? 'Initial Admin Setup'
                  : mode === 'admin'
                    ? 'Administrator Login'
                    : 'Login Please'}
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5">
                {isFirstRunSetup
                  ? 'Create your single administrator account to get started'
                  : mode === 'admin'
                    ? 'Enter your administrator credentials to continue'
                    : 'Select your pharmacy and enter your login details'}
              </p>
            </div>

            {!isFirstRunSetup && mode === 'pharmacy' && (
              <div className="flex items-stretch rounded-lg border border-slate-300 bg-white overflow-hidden focus-within:border-[#0B6FA4] focus-within:ring-2 focus-within:ring-[#0B6FA4]/15 transition-all">
                <span className="w-10 sm:w-11 shrink-0 flex items-center justify-center border-r border-slate-200 text-slate-400 bg-slate-50/60">
                  <Building2 className="w-4 h-4" />
                </span>
                <select
                  id="pharmacy-select"
                  value={selectedPharmacyId}
                  onChange={(e) => {
                    setSelectedPharmacyId(e.target.value as PharmacyId);
                    setErrorMsg('');
                  }}
                  aria-label="Pharmacy Department"
                  className="flex-1 min-w-0 px-3 py-2 sm:py-2.5 text-xs sm:text-sm font-medium text-slate-900 bg-white focus:outline-none cursor-pointer"
                >
                  {PHARMACIES.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {isFirstRunSetup && (
              <div className="flex items-stretch rounded-lg border border-slate-300 bg-[#F3F7FD] overflow-hidden focus-within:border-[#0B6FA4] focus-within:ring-2 focus-within:ring-[#0B6FA4]/15 transition-all">
                <span className="w-10 sm:w-11 shrink-0 flex items-center justify-center border-r border-slate-200 text-slate-400 bg-white/80">
                  <ShieldCheck className="w-4 h-4" />
                </span>
                <input
                  id="admin-display-name"
                  type="text"
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Full name"
                  className="flex-1 min-w-0 px-3 py-2 sm:py-2.5 text-xs sm:text-sm text-slate-900 bg-transparent focus:outline-none placeholder:text-slate-400"
                />
              </div>
            )}

            <div className="flex items-stretch rounded-lg border border-slate-300 bg-[#F3F7FD] overflow-hidden focus-within:border-[#0B6FA4] focus-within:ring-2 focus-within:ring-[#0B6FA4]/15 transition-all">
              <span className="w-10 sm:w-11 shrink-0 flex items-center justify-center border-r border-slate-200 text-slate-400 bg-white/80">
                <User className="w-4 h-4" />
              </span>
              <input
                id="login-username"
                type="text"
                required
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="Username"
                aria-label="Username"
                className="flex-1 min-w-0 px-3 py-2 sm:py-2.5 text-xs sm:text-sm text-slate-900 bg-transparent focus:outline-none placeholder:text-slate-400"
              />
            </div>

            <div className="flex items-stretch rounded-lg border border-slate-300 bg-[#F3F7FD] overflow-hidden focus-within:border-[#0B6FA4] focus-within:ring-2 focus-within:ring-[#0B6FA4]/15 transition-all">
              <span className="w-10 sm:w-11 shrink-0 flex items-center justify-center border-r border-slate-200 text-slate-400 bg-white/80">
                <Lock className="w-4 h-4" />
              </span>
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete={isFirstRunSetup ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="Password"
                aria-label="Password"
                className="flex-1 min-w-0 px-3 py-2 sm:py-2.5 text-xs sm:text-sm text-slate-900 bg-transparent focus:outline-none placeholder:text-slate-400"
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                className="px-2.5 sm:px-3 text-slate-400 hover:text-slate-600 focus:outline-none"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            {isFirstRunSetup ? (
              <div className="flex items-stretch rounded-lg border border-slate-300 bg-[#F3F7FD] overflow-hidden focus-within:border-[#0B6FA4] focus-within:ring-2 focus-within:ring-[#0B6FA4]/15 transition-all">
                <span className="w-10 sm:w-11 shrink-0 flex items-center justify-center border-r border-slate-200 text-slate-400 bg-white/80">
                  <Lock className="w-4 h-4" />
                </span>
                <input
                  id="login-confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm password"
                  aria-label="Confirm password"
                  className="flex-1 min-w-0 px-3 py-2 sm:py-2.5 text-xs sm:text-sm text-slate-900 bg-transparent focus:outline-none placeholder:text-slate-400"
                />
              </div>
            ) : (
              <div className="flex items-stretch rounded-lg border border-slate-300 bg-white overflow-hidden focus-within:border-[#0B6FA4] focus-within:ring-2 focus-within:ring-[#0B6FA4]/15 transition-all">
                <span className="w-10 sm:w-11 shrink-0 flex items-center justify-center border-r border-slate-200 text-slate-400 bg-slate-50/60">
                  <Keyboard className="w-4 h-4" />
                </span>
                <input
                  id="login-captcha"
                  type="text"
                  inputMode="numeric"
                  required
                  autoComplete="off"
                  value={challengeAnswer}
                  onChange={(e) => {
                    setChallengeAnswer(e.target.value.replace(/[^0-9]/g, ''));
                    setErrorMsg('');
                  }}
                  placeholder={`What is ${challenge.a} + ${challenge.b} = ?`}
                  aria-label={`Security check: what is ${challenge.a} plus ${challenge.b}`}
                  className="flex-1 min-w-0 px-3 py-2 sm:py-2.5 text-xs sm:text-sm text-slate-900 bg-white focus:outline-none placeholder:text-slate-500 font-mono tabular-nums"
                />
                <button
                  type="button"
                  onClick={refreshChallenge}
                  className="px-2.5 sm:px-3 text-slate-400 hover:text-teal-700 focus:outline-none"
                  title="New question"
                  aria-label="Refresh security question"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="text-[11px] sm:text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-1.5"
              >
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2 sm:py-2.5 px-4 text-xs sm:text-sm font-semibold text-white bg-[#0D8A65] hover:bg-[#0A7253] disabled:opacity-60 rounded-lg shadow-sm transition-colors cursor-pointer"
            >
              {submitting
                ? 'Please wait...'
                : isFirstRunSetup
                  ? 'Create Admin Account & Continue'
                  : 'Sign in'}
            </button>

            {!isFirstRunSetup && (
              <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] sm:text-xs">
                <span className="text-slate-400 truncate">Powered by nfe.academy</span>
                <button
                  type="button"
                  onClick={() => {
                    setMode((m) => (m === 'pharmacy' ? 'admin' : 'pharmacy'));
                    setErrorMsg('');
                    setPassword('');
                    refreshChallenge();
                  }}
                  className="font-medium text-[#0B6FA4] hover:text-[#08537C] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  {mode === 'pharmacy' ? 'Admin Sign In' : 'Pharmacy Sign In'}
                </button>
              </div>
            )}
          </form>
        </div>
      </main>

      {/* Running Right-to-Left Single-Line Footer Marquee */}
      <footer className="relative z-10 shrink-0 w-full bg-[#0B4F4A] text-white border-t border-[#093E3A] py-2 overflow-hidden whitespace-nowrap nfe-marquee-wrap">
        <div className="nfe-marquee-track text-xs sm:text-[13px] font-medium tracking-wide whitespace-nowrap">
          <span className="px-8 shrink-0">{MARQUEE_SEGMENT}</span>
          <span className="px-8 shrink-0" aria-hidden="true">
            {MARQUEE_SEGMENT}
          </span>
          <span className="px-8 shrink-0" aria-hidden="true">
            {MARQUEE_SEGMENT}
          </span>
          <span className="px-8 shrink-0" aria-hidden="true">
            {MARQUEE_SEGMENT}
          </span>
        </div>
      </footer>
    </div>
  );
};
