import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import React from 'react';
import { AppShell, type ShellUserSummary } from '@/components/layout/app-shell';
import type { ThemeMode } from '@/components/theme/theme-toggle';
import { getApiUrl } from '@/lib/api-client';

interface AuthMeResponse {
  userId: string;
  email: string;
  activeOrganizationId: string;
  role: string;
  aal: 'aal1' | 'aal2';
  organizations: Array<{ id: string; name: string; slug: string; role: string }>;
}

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const rawTheme = cookieStore.get('sidomni_theme')?.value;
  const theme: ThemeMode =
    rawTheme === 'light' || rawTheme === 'dark' || rawTheme === 'system' ? rawTheme : 'system';

  const accessToken = cookieStore.get('sidomni_access_token')?.value;
  const orgId = cookieStore.get('sidomni_org_id')?.value;

  if (!accessToken || !orgId) {
    redirect('/login?reason=session_missing');
  }

  const apiUrl = getApiUrl();
  let verifiedUser: ShellUserSummary | null = null;
  let failureReason: 'session_invalid' | 'session_expired' | 'session_revoked' = 'session_invalid';

  try {
    const res = await fetch(`${apiUrl}/api/v1/auth/me`, {
      method: 'GET',
      headers: {
        Cookie: `sidomni_access_token=${accessToken}; sidomni_org_id=${orgId}`,
      },
      cache: 'no-store',
    });

    if (res.ok) {
      const me = (await res.json()) as AuthMeResponse;
      const activeOrg = me.organizations.find((o) => o.id === me.activeOrganizationId);
      verifiedUser = {
        email: me.email,
        role: me.role,
        aal: me.aal,
        activeOrganizationId: me.activeOrganizationId,
        organizationName: activeOrg?.name ?? 'Organization',
        organizations: me.organizations,
      };
    } else {
      const errBody = (await res.json().catch(() => ({}))) as { errorCode?: string };
      if (errBody.errorCode === 'SESSION_REVOKED') {
        failureReason = 'session_revoked';
      } else if (errBody.errorCode === 'SESSION_EXPIRED') {
        failureReason = 'session_expired';
      }
    }
  } catch {
    verifiedUser = null;
  }

  if (!verifiedUser) {
    redirect(`/login?reason=${failureReason}`);
  }

  return (
    <AppShell initialTheme={theme} user={verifiedUser}>
      {children}
    </AppShell>
  );
}
