import { MFA_REQUIRED_ROLES, ROLE_PERMISSIONS, ROLES } from '@sidomni/shared';
import React from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Card, CardHeader } from '@/components/ui/card';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';

export default function RolesSettingsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold leading-[1.2]">Roles & Access Control</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Server-side deny-by-default RBAC matrix enforced by NestJS guards and PostgreSQL RLS.
        </p>
      </div>

      <Card>
        <CardHeader
          title="Role & MFA Matrix"
          description="Privileged roles require TOTP MFA (aal2) on every protected request."
        />
        <DataTableWrapper label="SidOmni RBAC role matrix">
          <thead>
            <tr>
              <TableHeadCell>Role Code</TableHeadCell>
              <TableHeadCell>MFA Policy</TableHeadCell>
              <TableHeadCell numeric>Permissions</TableHeadCell>
              <TableHeadCell>Sample Scopes</TableHeadCell>
            </tr>
          </thead>
          <tbody>
            {ROLES.map((role) => {
              const perms = ROLE_PERMISSIONS[role];
              const mfa = MFA_REQUIRED_ROLES.has(role);
              return (
                <tr key={role}>
                  <TableCell mono>{role}</TableCell>
                  <TableCell>
                    <StatusIndicator
                      tone={mfa ? 'automation' : 'neutral'}
                      label={mfa ? 'Mandatory aal2' : 'Standard / Per-Action'}
                    />
                  </TableCell>
                  <TableCell numeric>{perms.length}</TableCell>
                  <TableCell mono>{perms.slice(0, 4).join(', ')}</TableCell>
                </tr>
              );
            })}
          </tbody>
        </DataTableWrapper>
      </Card>
    </div>
  );
}
