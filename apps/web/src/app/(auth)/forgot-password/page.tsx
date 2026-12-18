'use client';

import Link from 'next/link';
import React, { useState } from 'react';
import { SidOmniLogo } from '@/components/brand/sidomni-logo';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InputField } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/states';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const supabase = createSupabaseBrowserClient();
      if (!supabase) {
        throw new Error('Authentication provider is not configured.');
      }
      await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      // Always show generic confirmation to prevent account enumeration
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process recovery request');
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
            Account Recovery
          </h1>
          <p className="mt-1 text-[13px] text-[var(--color-muted-foreground)]">
            Request a single-use password reset link.
          </p>

          {error && (
            <div className="mt-4">
              <ErrorState message={error} />
            </div>
          )}

          {submitted ? (
            <div className="mt-4 space-y-3">
              <StatusIndicator tone="success" label="Recovery Request Submitted" />
              <p className="text-[13px] text-[var(--color-foreground)]">
                If an active account matches that email address, a password reset link has been
                dispatched.
              </p>
            </div>
          ) : (
            <form method="post" action="/api/auth/login" onSubmit={handleSubmit} className="mt-4 space-y-4">
              <InputField
                label="Work Email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@company.in"
              />
              <Button type="submit" disabled={submitting} className="w-full justify-center">
                {submitting ? 'Sending...' : 'Send Reset Link'}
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
