'use client';

import { Eye, EyeOff, Loader2, Lock, RefreshCw, RotateCcw, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import React, { Suspense, useEffect, useRef, useState } from 'react';
import { SidOmniLogo } from '@/components/brand/sidomni-logo';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/states';
import { getApiUrl } from '@/lib/api-client';
import { getSafeRedirectPath } from '@/lib/auth-redirect';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

const REASON_MESSAGES: Record<string, string> = {
  session_missing: 'Please sign in to access your workspace.',
  session_invalid: 'Your session is no longer valid. Please sign in again.',
  session_expired: 'Your session expired due to timeout. Please sign in again.',
  session_revoked: 'Your session was revoked. Please sign in again.',
  mfa_required: 'Two-factor authentication (MFA) is required for your role.',
  js_required: 'JavaScript is required to complete secure sign-in. Please wait for the page to finish loading and try again.',
};

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const reason = searchParams.get('reason') ?? '';
  const nextPath = getSafeRedirectPath(searchParams.get('next'));
  const [reasonDismissed, setReasonDismissed] = useState(false);
  const reasonMessage = reasonDismissed ? null : (REASON_MESSAGES[reason] ?? null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);
  const [mfaChallengeId, setMfaChallengeId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const totpInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (mfaFactorId) {
      totpInputRef.current?.focus();
    }
  }, [mfaFactorId, mfaChallengeId]);

  const normalizeTotpInput = (raw: string): string => raw.replace(/\D/g, '').slice(0, 6);

  const exchangeSession = async (accessToken: string, refreshToken?: string) => {
    const apiUrl = getApiUrl();
    const csrfRes = await fetch(`${apiUrl}/api/v1/auth/csrf`, { credentials: 'include' });
    if (!csrfRes.ok) {
      throw new Error('Unable to initialize secure session. Please try again.');
    }
    const csrfData = (await csrfRes.json().catch(() => ({}))) as { csrfToken?: string };

    const res = await fetch(`${apiUrl}/api/v1/auth/session`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrfData.csrfToken ? { 'X-CSRF-Token': csrfData.csrfToken } : {}),
      },
      body: JSON.stringify({
        accessToken,
        ...(refreshToken ? { refreshToken } : {}),
      }),
    });

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(errBody.message ?? 'Unable to establish application session');
    }
    setReasonDismissed(true);
    setError(null);
    router.replace(nextPath);
    router.refresh();
  };

  const issueFreshChallenge = async (factorId: string): Promise<string> => {
    const supabase = createSupabaseBrowserClient();
    if (!supabase) {
      throw new Error('Authentication provider unavailable');
    }
    const { data: challenge, error: challengeErr } = await supabase.auth.mfa.challenge({
      factorId,
    });
    if (challengeErr || !challenge.id) {
      throw new Error('Unable to start a fresh verification challenge. Please restart sign-in.');
    }
    setMfaChallengeId(challenge.id);
    return challenge.id;
  };

  const handlePasswordSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setError(null);
    setStatusNote(null);
    setSubmitting(true);

    try {
      const supabase = createSupabaseBrowserClient();
      if (!supabase) {
        throw new Error(
          'Authentication provider is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.',
        );
      }

      // Clear any stale local Supabase client state before establishing a new sign-in session
      await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);

      const apiUrl = getApiUrl();
      const csrfRes = await fetch(`${apiUrl}/api/v1/auth/csrf`, { credentials: 'include' });
      if (!csrfRes.ok) {
        if (csrfRes.status >= 500) {
          throw new Error('Authentication service is temporarily unavailable. Please try again in a moment.');
        }
        throw new Error('Unable to initialize secure sign-in session. Please refresh and try again.');
      }
      const csrfData = (await csrfRes.json().catch(() => ({}))) as { csrfToken?: string };

      const loginRes = await fetch(`${apiUrl}/api/v1/auth/login`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(csrfData.csrfToken ? { 'X-CSRF-Token': csrfData.csrfToken } : {}),
        },
        body: JSON.stringify({ email, password }),
      });

      if (!loginRes.ok) {
        if (loginRes.status >= 500) {
          throw new Error('Authentication service is temporarily unavailable. Please try again in a moment.');
        }
        if (loginRes.status === 429) {
          throw new Error('Too many sign-in attempts. Please wait a moment and try again.');
        }
        const errBody = (await loginRes.json().catch(() => ({}))) as { message?: string };
        throw new Error(
          loginRes.status === 401
            ? (errBody.message ?? 'Invalid email or password')
            : (errBody.message ?? 'Sign-in could not be completed. Please try again.'),
        );
      }

      const { accessToken, refreshToken } = (await loginRes.json()) as {
        accessToken: string;
        refreshToken: string;
      };
      const { error: setSessErr } = await supabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
      if (setSessErr) {
        throw new Error('Unable to establish authentication session');
      }

      const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aalData?.nextLevel === 'aal2' && aalData.currentLevel !== 'aal2') {
        const { data: factors } = await supabase.auth.mfa.listFactors();
        const totp = factors?.totp[0];
        if (!totp) {
          throw new Error('MFA factor required but not enrolled');
        }
        const { data: challenge, error: challengeErr } = await supabase.auth.mfa.challenge({
          factorId: totp.id,
        });
        if (challengeErr || !challenge.id) {
          throw new Error('Failed to start MFA verification challenge');
        }
        setReasonDismissed(true);
        setMfaFactorId(totp.id);
        setMfaChallengeId(challenge.id);
        setTotpCode('');
        return;
      }

      await exchangeSession(accessToken, refreshToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleMfaVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaFactorId || submittingRef.current) return;

    const normalizedCode = normalizeTotpInput(totpCode);
    if (normalizedCode.length !== 6) {
      setError('Enter a valid 6-digit numeric code from your authenticator app.');
      return;
    }

    submittingRef.current = true;
    setError(null);
    setStatusNote(null);
    setSubmitting(true);

    try {
      const supabase = createSupabaseBrowserClient();
      if (!supabase) throw new Error('Authentication provider unavailable');

      const activeChallengeId = mfaChallengeId ?? (await issueFreshChallenge(mfaFactorId));

      const { data: verifyData, error: verifyErr } = await supabase.auth.mfa.verify({
        factorId: mfaFactorId,
        challengeId: activeChallengeId,
        code: normalizedCode,
      });

      if (verifyErr) {
        // Refresh challenge automatically so the user never retries against a stale/consumed challenge ID
        await issueFreshChallenge(mfaFactorId).catch(() => {
          setMfaChallengeId(null);
        });
        setTotpCode('');
        const rawMsg = verifyErr.message.toLowerCase();
        if (rawMsg.includes('expired')) {
          throw new Error(
            'This verification code or challenge has expired. A fresh challenge is ready—enter your latest 6-digit code.',
          );
        }
        if (rawMsg.includes('rate') || rawMsg.includes('too many')) {
          throw new Error('Too many verification attempts. Please wait briefly before trying again.');
        }
        throw new Error(
          'Invalid or expired verification code. Enter the current 6-digit code from your authenticator app.',
        );
      }

      const verifiedPayload = verifyData as
        | { access_token?: string; refresh_token?: string }
        | null
        | undefined;

      let aal2AccessToken = verifiedPayload?.access_token;
      let aal2RefreshToken = verifiedPayload?.refresh_token;

      if (aal2AccessToken && aal2RefreshToken) {
        await supabase.auth.setSession({
          access_token: aal2AccessToken,
          refresh_token: aal2RefreshToken,
        });
      } else {
        const { data: sessionData } = await supabase.auth.getSession();
        aal2AccessToken = aal2AccessToken ?? sessionData.session?.access_token;
        aal2RefreshToken = aal2RefreshToken ?? sessionData.session?.refresh_token;
      }

      if (!aal2AccessToken) {
        throw new Error('Verified AAL2 session unavailable. Please click Retry Verification or Restart Sign-In.');
      }

      await exchangeSession(aal2AccessToken, aal2RefreshToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MFA verification failed');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleRetryVerification = async () => {
    if (!mfaFactorId || submittingRef.current) return;
    submittingRef.current = true;
    setError(null);
    setStatusNote(null);
    setSubmitting(true);
    try {
      await issueFreshChallenge(mfaFactorId);
      setTotpCode('');
      setStatusNote('Fresh verification challenge issued. Enter the latest 6-digit code.');
      totpInputRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to refresh verification challenge');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleRestartSignIn = async () => {
    if (submittingRef.current) return;
    setMfaFactorId(null);
    setMfaChallengeId(null);
    setTotpCode('');
    setPassword('');
    setError(null);
    setStatusNote(null);
    const supabase = createSupabaseBrowserClient();
    await supabase?.auth.signOut({ scope: 'local' }).catch(() => undefined);
  };

  return (
    <div className="flex min-h-screen flex-col justify-between bg-[var(--color-background)] p-4 sm:p-6">
      <header className="mx-auto flex w-full max-w-md items-center justify-between">
        <SidOmniLogo variant="full" surface="light" className="h-8 w-auto dark:hidden" />
        <SidOmniLogo variant="full" surface="dark" className="hidden h-8 w-auto dark:block" />
        <ThemeToggle />
      </header>

      <main className="mx-auto my-8 w-full max-w-md">
        <Card>
          <div className="mb-5 flex items-center justify-between gap-2">
            <div>
              <h1 className="text-[22px] font-semibold leading-[1.2] text-[var(--color-foreground)]">
                {mfaFactorId ? 'Two-Factor Verification' : 'Sign in to SidOmni'}
              </h1>
              <p className="mt-1 text-[13px] text-[var(--color-muted-foreground)]">
                One Platform. Every Channel.
              </p>
            </div>
            <StatusIndicator tone="info" label="Invite-Only" />
          </div>

          {reasonMessage && !error && !statusNote && (
            <div
              role="status"
              className="mb-4 rounded-[8px] border border-[var(--color-info)] bg-[var(--color-info-bg)] px-3 py-2 text-[13px] text-[var(--color-info)]"
            >
              {reasonMessage}
            </div>
          )}

          {statusNote && !error && (
            <div
              role="status"
              className="mb-4 rounded-[8px] border border-[var(--color-primary)] bg-[var(--color-selected-bg)] px-3 py-2 text-[13px] text-[var(--color-foreground)]"
            >
              {statusNote}
            </div>
          )}

          {error && (
            <div className="mb-4">
              <ErrorState title="Authentication Error" message={error} />
            </div>
          )}

          {!mfaFactorId ? (
            <form method="post" action="/api/auth/login" onSubmit={handlePasswordSignIn} className="space-y-4">
              <InputField
                label="Work Email"
                type="email"
                name="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@company.in"
              />
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="login-password"
                  className="text-[12px] font-medium text-[var(--color-foreground)]"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    name="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="min-h-[44px] sm:min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 pr-10 py-2 text-[14px] text-[var(--color-foreground)] placeholder:text-[var(--color-muted-foreground)] transition-colors duration-150"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Mask input' : 'Reveal input'}
                    title={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-[6px] text-[var(--color-muted-foreground)] hover:bg-[var(--color-surface-secondary)] hover:text-[var(--color-foreground)] cursor-pointer"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
              <Button type="submit" disabled={submitting} className="w-full justify-center">
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Lock className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{submitting ? 'Signing in...' : 'Sign in'}</span>
              </Button>
            </form>
          ) : (
            <form method="post" action="/api/auth/login" onSubmit={handleMfaVerify} className="space-y-4">
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="login-totp-code"
                  className="text-[12px] font-medium text-[var(--color-foreground)]"
                >
                  6-Digit Authenticator Code
                </label>
                <input
                  ref={totpInputRef}
                  id="login-totp-code"
                  type="text"
                  name="totpCode"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  required
                  disabled={submitting}
                  placeholder="000000"
                  value={totpCode}
                  onChange={(e) => setTotpCode(normalizeTotpInput(e.target.value))}
                  onPaste={(e) => {
                    e.preventDefault();
                    const pasted = e.clipboardData.getData('text');
                    setTotpCode(normalizeTotpInput(pasted));
                  }}
                  aria-describedby="totp-helper-text"
                  className="min-h-[44px] sm:min-h-[40px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 font-mono text-[18px] tracking-[0.25em] text-[var(--color-foreground)] placeholder:text-[var(--color-muted-foreground)] transition-colors duration-150"
                />
                <p id="totp-helper-text" className="text-[12px] text-[var(--color-muted-foreground)]">
                  Authenticator codes rotate every 30 seconds. If your code just expired, wait for the next 6-digit code or click Retry Verification. Ensure your device clock is set to automatic.
                </p>
              </div>
              <Button type="submit" disabled={submitting || totpCode.length !== 6} className="w-full justify-center">
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{submitting ? 'Verifying...' : 'Verify & Continue'}</span>
              </Button>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={submitting}
                  onClick={handleRetryVerification}
                  className="w-full justify-center"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>Retry Verification</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={submitting}
                  onClick={handleRestartSignIn}
                  className="w-full justify-center"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>Restart Sign-In</span>
                </Button>
              </div>
            </form>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-4 text-[13px]">
            <Link
              href="/forgot-password"
              className="font-medium text-[var(--color-primary)] hover:underline"
            >
              Forgot password?
            </Link>
            <Link
              href="/onboarding"
              className="font-medium text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]"
            >
              First-owner onboarding
            </Link>
          </div>
        </Card>
      </main>

      <footer className="mx-auto w-full max-w-md text-center text-[12px] text-[var(--color-muted-foreground)]">
        Public self-registration is disabled. Access requires organization membership.
      </footer>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[var(--color-background)]" />}>
      <LoginForm />
    </Suspense>
  );
}
