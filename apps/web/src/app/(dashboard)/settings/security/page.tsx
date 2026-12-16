'use client';

import { KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import React, { useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { InputField } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/states';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export default function SecuritySettingsPage() {
  const [qrUri, setQrUri] = useState<string | null>(null);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [mfaStatus, setMfaStatus] = useState<string | null>(null);
  const [stepUpCode, setStepUpCode] = useState('');
  const [stepUpStatus, setStepUpStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revokeOpen, setRevokeOpen] = useState(false);

  const fetchCsrfToken = async (apiUrl: string): Promise<string | undefined> => {
    const res = await fetch(`${apiUrl}/api/v1/auth/csrf`, { credentials: 'include' });
    const data = (await res.json()) as { csrfToken?: string };
    return data.csrfToken;
  };

  const handleStepUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStepUpStatus(null);
    const supabase = createSupabaseBrowserClient();
    if (!supabase) {
      setError('Supabase client is not configured in environment.');
      return;
    }

    const { data: factors } = await supabase.auth.mfa.listFactors();
    const totp = factors?.totp[0];
    if (!totp) {
      setError('No enrolled TOTP MFA factor found. Enroll an authenticator app first.');
      return;
    }

    const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
    const csrf = await fetchCsrfToken(apiUrl);

    const chalRes = await fetch(`${apiUrl}/api/v1/auth/step-up/challenge`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: JSON.stringify({}),
    });
    if (!chalRes.ok) {
      setError('Unable to initiate server step-up challenge.');
      return;
    }
    const chalData = (await chalRes.json()) as { challengeId: string };

    const res = await fetch(`${apiUrl}/api/v1/auth/step-up`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: JSON.stringify({
        challengeId: chalData.challengeId,
        factorId: totp.id,
        code: stepUpCode.trim(),
      }),
    });

    if (!res.ok) {
      setError('Step-up verification failed on server. Check your 6-digit TOTP code.');
      return;
    }
    setStepUpCode('');
    setStepUpStatus('Recent authentication verified for the next 10 minutes.');
  };

  const startEnrollment = async () => {
    setError(null);
    const supabase = createSupabaseBrowserClient();
    if (!supabase) {
      setError('Supabase client is not configured in environment.');
      return;
    }
    const { data, error: enrollErr } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: 'SidOmni Authenticator',
    });
    if (enrollErr) {
      setError(enrollErr.message);
      return;
    }
    setFactorId(data.id);
    setQrUri(data.totp.uri);
  };

  const confirmEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factorId) return;
    setError(null);
    const supabase = createSupabaseBrowserClient();
    if (!supabase) return;

    const { data: challenge, error: chalErr } = await supabase.auth.mfa.challenge({ factorId });
    if (chalErr) {
      setError(chalErr.message);
      return;
    }
    const { error: verErr } = await supabase.auth.mfa.verify({
      factorId,
      challengeId: challenge.id,
      code: verifyCode.trim(),
    });
    if (verErr) {
      setError('Invalid TOTP code. Please try again.');
      return;
    }
    setMfaStatus('TOTP MFA enrolled and verified (aal2).');
    setQrUri(null);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold leading-[1.2]">Security & MFA</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Manage TOTP two-factor authentication and active session revocation.
        </p>
      </div>

      {error && <ErrorState message={error} />}

      <Card>
        <CardHeader
          title="TOTP Two-Factor Authentication"
          description="Mandatory (aal2) for Organization Owner, Administrator, Operations Manager, and Accountant roles."
          action={<StatusIndicator tone={mfaStatus ? 'success' : 'info'} label={mfaStatus ? 'Enrolled' : 'TOTP Ready'} />}
        />

        {mfaStatus && <p className="mb-4 text-[13px] font-medium text-[var(--color-success)]">{mfaStatus}</p>}

        {!qrUri ? (
          <Button onClick={startEnrollment}>
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>Enroll Authenticator App</span>
          </Button>
        ) : (
          <form onSubmit={confirmEnrollment} className="max-w-md space-y-4">
            <div className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-secondary)] p-3">
              <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">
                Authenticator URI (scan or paste in authenticator app):
              </p>
              <p className="mt-1 break-all font-mono text-[12px]">{qrUri}</p>
            </div>
            <InputField
              label="Verification Code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              value={verifyCode}
              onChange={(e) => setVerifyCode(e.target.value)}
            />
            <Button type="submit">
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              <span>Verify & Activate MFA</span>
            </Button>
          </form>
        )}
      </Card>

      <Card>
        <CardHeader
          title="Step-Up Re-Authentication"
          description="Verify a fresh 6-digit TOTP code to unlock sensitive operations (role changes, global session revocation, credential edits) for 10 minutes."
          action={
            <StatusIndicator
              tone={stepUpStatus ? 'success' : 'neutral'}
              label={stepUpStatus ? 'Recently Verified' : 'Step-Up Ready'}
            />
          }
        />
        {stepUpStatus && (
          <p className="mb-3 text-[13px] font-medium text-[var(--color-success)]">{stepUpStatus}</p>
        )}
        <form onSubmit={handleStepUp} className="flex max-w-sm flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[180px]">
            <InputField
              label="Fresh 6-Digit TOTP Code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              value={stepUpCode}
              onChange={(e) => setStepUpCode(e.target.value)}
            />
          </div>
          <Button type="submit">Verify Step-Up</Button>
        </form>
      </Card>

      <Card>
        <CardHeader
          title="Session Security & Revocation"
          description="Revoking all sessions immediately invalidates active tokens across all devices (requires recent authentication within 10 minutes)."
        />
        <Button variant="destructive" onClick={() => setRevokeOpen(true)}>
          <LogOut className="h-4 w-4" aria-hidden="true" />
          <span>Sign Out All Devices</span>
        </Button>
      </Card>

      <Dialog
        open={revokeOpen}
        onClose={() => setRevokeOpen(false)}
        title="Confirm Global Session Revocation"
        description="This will immediately terminate all active SidOmni sessions for your account across all browsers and devices."
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => setRevokeOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={async () => {
              const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';
              const csrf = await fetchCsrfToken(apiUrl);
              const res = await fetch(`${apiUrl}/api/v1/auth/sessions/revoke-all`, {
                method: 'POST',
                credentials: 'include',
                headers: csrf ? { 'X-CSRF-Token': csrf } : {},
              });
              setRevokeOpen(false);
              if (res.status === 403) {
                setError('Recent authentication required. Complete Step-Up Re-Authentication above first.');
              }
            }}
          >
            Revoke All Sessions
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
