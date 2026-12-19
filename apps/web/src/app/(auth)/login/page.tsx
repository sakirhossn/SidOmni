'use client';

import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import React, { Suspense, useState } from 'react';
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
  const reasonMessage = REASON_MESSAGES[reason] ?? null;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);
  const [mfaChallengeId, setMfaChallengeId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const exchangeSession = async (accessToken: string) => {
    const apiUrl = getApiUrl();
    const csrfRes = await fetch(`${apiUrl}/api/v1/auth/csrf`, { credentials: 'include' });
    const csrfData = (await csrfRes.json()) as { csrfToken?: string };

    const res = await fetch(`${apiUrl}/api/v1/auth/session`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrfData.csrfToken ? { 'X-CSRF-Token': csrfData.csrfToken } : {}),
      },
      body: JSON.stringify({ accessToken }),
    });

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(errBody.message ?? 'Unable to establish application session');
    }
    router.push(nextPath);
  };

  const handlePasswordSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const supabase = createSupabaseBrowserClient();
      if (!supabase) {
        throw new Error(
          'Authentication provider is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.',
        );
      }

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
        if (challengeErr) {
          throw new Error('Failed to start MFA verification challenge');
        }
        setMfaFactorId(totp.id);
        setMfaChallengeId(challenge.id);
        return;
      }

      await exchangeSession(accessToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMfaVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaFactorId || !mfaChallengeId) return;
    setError(null);
    setSubmitting(true);

    try {
      const supabase = createSupabaseBrowserClient();
      if (!supabase) throw new Error('Authentication provider unavailable');

      const { error: verifyErr } = await supabase.auth.mfa.verify({
        factorId: mfaFactorId,
        challengeId: mfaChallengeId,
        code: totpCode.trim(),
      });

      if (verifyErr) {
        throw new Error('Invalid verification code');
      }

      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) {
        throw new Error('Verified session unavailable');
      }

      await exchangeSession(sessionData.session.access_token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MFA verification failed');
    } finally {
      setSubmitting(false);
    }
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

          {reasonMessage && !error && (
            <div
              role="status"
              className="mb-4 rounded-[8px] border border-[var(--color-info)] bg-[var(--color-info-bg)] px-3 py-2 text-[13px] text-[var(--color-info)]"
            >
              {reasonMessage}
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
                <Lock className="h-4 w-4" aria-hidden="true" />
                <span>{submitting ? 'Signing in...' : 'Sign in'}</span>
              </Button>
            </form>
          ) : (
            <form method="post" action="/api/auth/login" onSubmit={handleMfaVerify} className="space-y-4">
              <InputField
                label="6-Digit Authenticator Code"
                type="text"
                name="totpCode"
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                hint="Enter the TOTP code from your authenticator app."
              />
              <Button type="submit" disabled={submitting} className="w-full justify-center">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>{submitting ? 'Verifying...' : 'Verify & Continue'}</span>
              </Button>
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
