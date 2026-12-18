'use client';

import { KeyRound } from 'lucide-react';
import Link from 'next/link';
import React, { useEffect, useState } from 'react';
import { SidOmniLogo } from '@/components/brand/sidomni-logo';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export default function ResetPasswordPage() {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [ready, setReady] = useState(false);
  const [sessionValid, setSessionValid] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    if (!supabase) {
      setError('Authentication provider is not configured.');
      setReady(true);
      return;
    }

    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' || session) {
        setSessionValid(true);
        setReady(true);
      }
    });

    void supabase.auth.getSession().then(({ data }) => {
      if (data.session) {
        setSessionValid(true);
      }
      setReady(true);
    });

    return () => {
      authListener.subscription.unsubscribe();
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password.length < 12) {
      setError('New password must be at least 12 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const supabase = createSupabaseBrowserClient();
      if (!supabase) {
        throw new Error('Authentication provider is not configured.');
      }
      const { error: updateErr } = await supabase.auth.updateUser({ password });
      if (updateErr) {
        throw new Error(updateErr.message || 'Unable to update password');
      }
      await supabase.auth.signOut();
      setCompleted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to replace password');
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
          <h1 className="text-[20px] font-semibold text-[var(--color-foreground)]">
            Set New Password
          </h1>
          <p className="mt-1 text-[13px] text-[var(--color-muted-foreground)]">
            Replace your password using a valid recovery link.
          </p>

          {error && (
            <div className="mt-4">
              <ErrorState title="Password Reset Error" message={error} />
            </div>
          )}

          {!ready ? (
            <div className="mt-4">
              <LoadingSkeleton rows={2} />
            </div>
          ) : completed ? (
            <div className="mt-4 space-y-3">
              <StatusIndicator tone="success" label="Password Updated" />
              <p className="text-[13px] text-[var(--color-foreground)]">
                Your password has been replaced. Sign in with your new credentials.
              </p>
              <Link
                href="/login"
                className="inline-flex h-9 items-center justify-center rounded-[8px] bg-[var(--color-primary)] px-4 text-[14px] font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]"
              >
                Continue to Sign in
              </Link>
            </div>
          ) : !sessionValid ? (
            <div className="mt-4 space-y-3">
              <StatusIndicator tone="warning" label="Recovery Link Required" />
              <p className="text-[13px] text-[var(--color-muted-foreground)]">
                This recovery link is missing, expired, or has already been used. Request a new
                reset link to continue.
              </p>
              <Link
                href="/forgot-password"
                className="inline-block text-[13px] font-medium text-[var(--color-primary)] hover:underline"
              >
                Request a new reset link
              </Link>
            </div>
          ) : (
            <form method="post" action="/api/auth/login" onSubmit={handleSubmit} className="mt-4 space-y-4">
              <InputField
                label="New Password"
                type="password"
                name="new-password"
                autoComplete="new-password"
                required
                minLength={12}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                hint="Minimum 12 characters."
              />
              <InputField
                label="Confirm New Password"
                type="password"
                name="confirm-password"
                autoComplete="new-password"
                required
                minLength={12}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
              <Button type="submit" disabled={submitting} className="w-full justify-center">
                <KeyRound className="h-4 w-4" aria-hidden="true" />
                <span>{submitting ? 'Updating password...' : 'Update Password'}</span>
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
