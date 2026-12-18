'use client';

import { hasPermission, MFA_REQUIRED_ROLES, ROLE_PERMISSIONS, ROLES, type RoleCode } from '@sidomni/shared';
import { CheckCircle2, History, ShieldCheck, Users } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';
import { formatStatusLabel } from '@/lib/presentation';

interface OrgUserRow {
  membershipId: string;
  userId: string;
  email: string;
  fullName: string;
  mfaEnrolled: boolean;
  roleCode: RoleCode;
  isActive: boolean;
  locationCodes: string[];
  createdAt: string;
}

interface AuditLogRow {
  id: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  actorUserId: string | null;
  correlationId: string | null;
  createdAt: string;
}

export default function RolesSettingsPage() {
  const [role, setRole] = useState<RoleCode | null>(null);
  const [tab, setTab] = useState<'members' | 'matrix' | 'audit'>('members');
  const [users, setUsers] = useState<OrgUserRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [selectedRoles, setSelectedRoles] = useState<Record<string, RoleCode>>({});
  const [loading, setLoading] = useState(true);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const me = await apiFetch<{ role: RoleCode }>('/auth/me');
      setRole(me.role);

      if (hasPermission(me.role, 'user:read')) {
        const userList = await apiFetch<OrgUserRow[]>('/admin/users');
        const safeUsers = Array.isArray(userList) ? userList : [];
        setUsers(safeUsers);
        const roleMap: Record<string, RoleCode> = {};
        for (const u of safeUsers) roleMap[u.userId] = u.roleCode;
        setSelectedRoles(roleMap);
      }

      if (hasPermission(me.role, 'audit:read')) {
        const auditRes = await apiFetch<{ data: AuditLogRow[] }>('/admin/audit-logs?limit=25');
        setAuditLogs(Array.isArray(auditRes.data) ? auditRes.data : []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load access control data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const canAssignRole = role ? hasPermission(role, 'role:assign') : false;
  const canReadAudit = role ? hasPermission(role, 'audit:read') : false;

  const handleRoleUpdate = async (userId: string, email: string) => {
    const nextRole = selectedRoles[userId];
    if (!nextRole) return;
    if (!window.confirm(`Change role for ${email} to ${formatStatusLabel(nextRole)}? This will revoke their active sessions.`)) {
      return;
    }
    setBusyUserId(userId);
    setError(null);
    setStatusMsg(null);
    try {
      await apiFetch(`/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ roleCode: nextRole }),
      });
      setStatusMsg(`Updated role for ${email} to ${formatStatusLabel(nextRole)}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Role update failed (recent MFA step-up may be required)');
    } finally {
      setBusyUserId(null);
    }
  };

  if (loading && users.length === 0) return <LoadingSkeleton rows={5} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-semibold leading-[1.2]">Roles, Users &amp; Access Control</h1>
        <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
          Manage organization member roles, location scopes, RBAC matrix, and immutable audit history.
        </p>
      </div>

      {statusMsg && (
        <div role="status" className="flex items-center gap-2 rounded-[8px] border border-[var(--color-success)] bg-[var(--color-success-bg)] px-4 py-2.5 text-[13px] text-[var(--color-success)]">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{statusMsg}</span>
        </div>
      )}
      {error && <ErrorState message={error} onRetry={() => void load()} />}

      <div className="flex flex-wrap gap-2 border-b border-[var(--color-border)] pb-3">
        <Button size="sm" variant={tab === 'members' ? 'primary' : 'outline'} onClick={() => setTab('members')}>
          <Users className="h-4 w-4" aria-hidden="true" />
          <span>Organization Members ({users.length})</span>
        </Button>
        <Button size="sm" variant={tab === 'matrix' ? 'primary' : 'outline'} onClick={() => setTab('matrix')}>
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          <span>Role &amp; MFA Matrix</span>
        </Button>
        {canReadAudit && (
          <Button size="sm" variant={tab === 'audit' ? 'primary' : 'outline'} onClick={() => setTab('audit')}>
            <History className="h-4 w-4" aria-hidden="true" />
            <span>Audit History</span>
          </Button>
        )}
      </div>

      {tab === 'members' && (
        <Card>
          <CardHeader
            title="Organization Members & Role Assignment"
            description="Role updates require role:assign permission + recent MFA step-up and revoke active sessions of the target user."
          />
          {users.length === 0 ? (
            <EmptyState title="No members visible" description="Requires user:read permission to inspect organization memberships." />
          ) : (
            <DataTableWrapper label="Organization members">
              <thead>
                <tr>
                  <TableHeadCell>Member</TableHeadCell>
                  <TableHeadCell>Role</TableHeadCell>
                  <TableHeadCell>MFA</TableHeadCell>
                  <TableHeadCell>Location Scope</TableHeadCell>
                  <TableHeadCell>Status</TableHeadCell>
                  {canAssignRole && <TableHeadCell>Action</TableHeadCell>}
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.membershipId}>
                    <TableCell>
                      <div className="font-medium">{u.fullName}</div>
                      <div className="font-mono text-[12px] text-[var(--color-muted-foreground)]">{u.email}</div>
                    </TableCell>
                    <TableCell>
                      {canAssignRole ? (
                        <select
                          aria-label={`Role for ${u.email}`}
                          value={selectedRoles[u.userId] ?? u.roleCode}
                          onChange={(e) =>
                            setSelectedRoles((prev) => ({ ...prev, [u.userId]: e.target.value as RoleCode }))
                          }
                          className="min-h-[36px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[13px]"
                        >
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {formatStatusLabel(r)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="font-mono text-[12px]">{formatStatusLabel(u.roleCode)}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusIndicator tone={u.mfaEnrolled ? 'success' : 'warning'} label={u.mfaEnrolled ? 'Enrolled' : 'Pending'} />
                    </TableCell>
                    <TableCell mono>
                      {u.locationCodes.length > 0 ? u.locationCodes.join(', ') : 'All Assigned / Org'}
                    </TableCell>
                    <TableCell>
                      <StatusIndicator tone={u.isActive ? 'success' : 'error'} label={u.isActive ? 'Active' : 'Inactive'} />
                    </TableCell>
                    {canAssignRole && (
                      <TableCell>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busyUserId === u.userId || selectedRoles[u.userId] === u.roleCode}
                          onClick={() => void handleRoleUpdate(u.userId, u.email)}
                        >
                          {busyUserId === u.userId ? 'Saving...' : 'Apply Role'}
                        </Button>
                      </TableCell>
                    )}
                  </tr>
                ))}
              </tbody>
            </DataTableWrapper>
          )}
        </Card>
      )}

      {tab === 'matrix' && (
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
              {ROLES.map((r) => {
                const perms = ROLE_PERMISSIONS[r];
                const mfa = MFA_REQUIRED_ROLES.has(r);
                return (
                  <tr key={r}>
                    <TableCell mono>{r}</TableCell>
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
      )}

      {tab === 'audit' && canReadAudit && (
        <Card>
          <CardHeader
            title="Recent Audit Trail"
            description="Append-only security, settings, and operational audit records."
          />
          {auditLogs.length === 0 ? (
            <EmptyState title="No audit logs yet" description="Administrative and financial actions will appear here." />
          ) : (
            <DataTableWrapper label="Organization audit logs">
              <thead>
                <tr>
                  <TableHeadCell>Timestamp</TableHeadCell>
                  <TableHeadCell>Action</TableHeadCell>
                  <TableHeadCell>Resource</TableHeadCell>
                  <TableHeadCell>Correlation ID</TableHeadCell>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <TableCell>{new Date(log.createdAt).toLocaleString('en-IN')}</TableCell>
                    <TableCell mono>{log.action}</TableCell>
                    <TableCell mono>{log.resourceType}</TableCell>
                    <TableCell mono>{log.correlationId ?? '—'}</TableCell>
                  </tr>
                ))}
              </tbody>
            </DataTableWrapper>
          )}
        </Card>
      )}
    </div>
  );
}
