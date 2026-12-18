'use client';

import { ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import React, { useCallback, useEffect, useState } from 'react';
import { SidOmniLogo } from '@/components/brand/sidomni-logo';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/states';
import { apiFetch } from '@/lib/api-client';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export default function OnboardingPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [aal, setAal] = useState<'aal1' | 'aal2' | null>(null);
  const [totpFactorId, setTotpFactorId] = useState<string | null>(null);
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [totpUri, setTotpUri] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');

  const [orgName, setOrgName] = useState('');
  const [orgSlug, setOrgSlug] = useState('');
  const [fullName, setFullName] = useState('');
  const [onboardingToken, setOnboardingToken] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const syncAuthState = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    if (!supabase) return;
    const { data: sessionData } = await supabase.auth.getSession();
    const session = sessionData.session;
    if (!session) {
      setAccessToken(null);
      setAal(null);
      return;
    }
    setAccessToken(session.access_token);
    const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    const currentAal = aalData?.currentLevel === 'aal2' ? 'aal2' : 'aal1';
    setAal(currentAal);
    if (currentAal !== 'aal2') {
      const { data: factors } = await supabase.auth.mfa.listFactors();
      const verified = factors?.totp[0];
      if (verified) {
        setTotpFactorId(verified.id);
      }
    }
  }, []);

  useEffect(() => {
    void syncAuthState();
  }, [syncAuthState]);

  const handleSupabaseSignIn = async (e: React.FormEvent) => {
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
      const { error: signInErr } = await supabase.auth.signInWithPassword({ email, password });
      if (signInErr) {
        throw new Error(signInErr.message);
      }
      await syncAuthState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnrollTotp = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const supabase = createSupabaseBrowserClient();
      if (!supabase) throw new Error('Authentication provider is not configured');
      const { data, error: enrollErr } = await supabase.auth.mfa.enroll({ factorType: 'totp' });
      if (enrollErr) {
        throw new Error(enrollErr.message);
      }
      setTotpFactorId(data.id);
      setTotpSecret(data.totp.secret);
      setTotpUri(data.totp.uri);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MFA enrollment failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const supabase = createSupabaseBrowserClient();
      if (!supabase || !totpFactorId) throw new Error('No TOTP factor available');
      const { data: challengeData, error: challengeErr } = await supabase.auth.mfa.challenge({
        factorId: totpFactorId,
      });
      if (challengeErr) {
        throw new Error(challengeErr.message);
      }
      const { error: verifyErr } = await supabase.auth.mfa.verify({
        factorId: totpFactorId,
        challengeId: challengeData.id,
        code: totpCode.trim(),
      });
      if (verifyErr) {
        throw new Error(verifyErr.message);
      }
      setTotpCode('');
      await syncAuthState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MFA verification failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(false);
    if (!accessToken || aal !== 'aal2') {
      setError('Organization Owner onboarding requires an authenticated session with verified TOTP MFA (aal2).');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch('/auth/onboarding', {
        method: 'POST',
        body: JSON.stringify({
          onboardingToken: onboardingToken.trim(),
          accessToken,
          organizationName: orgName.trim(),
          organizationSlug: orgSlug.trim().toLowerCase(),
          fullName: fullName.trim(),
        }),
      });
      await apiFetch('/auth/session', {
        method: 'POST',
        body: JSON.stringify({ accessToken }),
      });
      setSuccess(true);
      router.push('/overview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'First-owner onboarding failed');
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
          <div className="mb-4 flex items-center justify-between gap-2">
            <h1 className="text-[20px] font-semibold text-[var(--color-foreground)]">
              First-Owner Onboarding
            </h1>
            <StatusIndicator
              tone={aal === 'aal2' ? 'success' : 'warning'}
              label={aal === 'aal2' ? 'MFA Verified' : 'Bootstrap Only'}
            />
          </div>
          <p className="mb-4 text-[13px] text-[var(--color-muted-foreground)]">
            Provisions the initial organization and Organization Owner when zero organizations exist. Requires a verified user session with TOTP MFA (aal2) and the server&apos;s bootstrap token.
          </p>

          {error && (
            <div className="mb-4">
              <ErrorState title="Onboarding Error" message={error} />
            </div>
          )}

          {success && (
            <div className="mb-4">
              <StatusIndicator tone="success" label="Organization Provisioned" />
            </div>
          )}

          {!accessToken ? (
            <form method="post" action="/api/auth/login" onSubmit={(e) => void handleSupabaseSignIn(e)} className="space-y-4">
              <InputField
                label="Owner Email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <InputField
                label="Password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <Button type="submit" disabled={submitting} className="w-full justify-center">
                {submitting ? 'Signing in...' : 'Step 1: Sign in to Continue'}
              </Button>
            </form>
          ) : aal !== 'aal2' ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--color-foreground)]">
                <ShieldCheck className="h-4 w-4 text-[var(--color-primary)]" />
                <span>Step 2: Verify TOTP MFA (aal2)</span>
              </div>
              {!totpFactorId ? (
                <Button
                  type="button"
                  onClick={() => void handleEnrollTotp()}
                  disabled={submitting}
                  className="w-full justify-center"
                >
                  {submitting ? 'Enrolling...' : 'Enroll TOTP Authenticator'}
                </Button>
              ) : (
                <form method="post" action="/api/auth/login" onSubmit={(e) => void handleVerifyTotp(e)} className="space-y-3">
                  {totpSecret && (
                    <div className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] p-3 text-[12px]">
                      <p className="font-medium text-[var(--color-foreground)]">
                        Add this TOTP secret to your authenticator app:
                      </p>
                      <p className="mt-1 break-all font-mono text-[var(--color-foreground)]">{totpSecret}</p>
                      {totpUri && (
                        <p className="mt-1 break-all text-[11px] text-[var(--color-muted-foreground)]">{totpUri}</p>
                      )}
                    </div>
                  )}
                  <InputField
                    label="6-Digit TOTP Code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="123456"
                  />
                  <Button type="submit" disabled={submitting} className="w-full justify-center">
                    {submitting ? 'Verifying...' : 'Verify TOTP Code'}
                  </Button>
                </form>
              )}
            </div>
          ) : (
            <form method="post" action="/api/auth/login" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              <InputField
                label="Organization Name"
                required
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                placeholder="Acme Retail India Pvt Ltd"
              />
              <InputField
                label="Organization Slug"
                required
                pattern="[a-z0-9-]{2,64}"
                value={orgSlug}
                onChange={(e) => setOrgSlug(e.target.value)}
                placeholder="acme-retail"
                hint="Lowercase letters, numbers, and hyphens only."
              />
              <InputField
                label="Owner Full Name"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
              <InputField
                label="Bootstrap Onboarding Token"
                type="password"
                required
                value={onboardingToken}
                onChange={(e) => setOnboardingToken(e.target.value)}
              />
              <Button type="submit" disabled={submitting} className="w-full justify-center">
                {submitting ? 'Provisioning...' : 'Provision First Organization'}
              </Button>
            </form>
          )}

          <div className="mt-4 border-t border-[var(--color-border)] pt-3 text-[13px]">
            <Link href="/login" className="font-medium text-[var(--color-primary)] hover:underline">
              Back to Sign in
            </Link>
          </div>
        </Card>
      </main>

      <div />
    </div>
  );
}
