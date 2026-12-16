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

export default function OnboardingPage() {
  const [orgName, setOrgName] = useState('');
  const [orgSlug, setOrgSlug] = useState('');
  const [fullName, setFullName] = useState('');
  const [onboardingToken, setOnboardingToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(
      'First-owner onboarding requires an authenticated Supabase user access token and OWNER_ONBOARDING_TOKEN configured on the API server.',
    );
    setSuccess(false);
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
            <StatusIndicator tone="warning" label="Bootstrap Only" />
          </div>
          <p className="mb-4 text-[13px] text-[var(--color-muted-foreground)]">
            Provisions the initial organization and Organization Owner when zero organizations exist.
          </p>

          {error && (
            <div className="mb-4">
              <ErrorState title="Onboarding Requirements" message={error} />
            </div>
          )}

          {success && (
            <div className="mb-4">
              <StatusIndicator tone="success" label="Organization Provisioned" />
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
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
            <Button type="submit" className="w-full justify-center">
              Provision First Organization
            </Button>
          </form>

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
