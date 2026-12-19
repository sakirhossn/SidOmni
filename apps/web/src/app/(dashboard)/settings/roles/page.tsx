'use client';

import { hasPermission, MFA_REQUIRED_ROLES, ROLE_PERMISSIONS, ROLES, type RoleCode } from '@sidomni/shared';
import { CheckCircle2, History, MapPin, ShieldCheck, UserPlus, Users } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusIndicator } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState, ErrorState, LoadingSkeleton } from '@/components/ui/states';
import { DataTableWrapper, TableCell, TableHeadCell } from '@/components/ui/table';
import { apiFetch } from '@/lib/api-client';
import { formatStatusLabel } from '@/lib/presentation';

type LocationScopeType = 'ALL_LOCATIONS' | 'ASSIGNED_LOCATIONS' | 'NO_LOCATIONS';

interface LocationOpt {
  id: string;
  code: string;
  name: string;
}

interface OrgUserRow {
  membershipId: string;
  userId: string;
  email: string;
  fullName: string;
  mfaEnrolled: boolean;
  requiresMfa?: boolean;
  sessionAssuranceLevel?: 'aal1' | 'aal2' | null;
  stepUpFresh?: boolean;
  stepUpVerifiedAt?: string | null;
  lastActivityAt?: string | null;
  invitationStatus?: 'ACTIVE' | 'INVITED' | 'SUSPENDED';
  roleCode: RoleCode;
  isActive: boolean;
  locationScope?: LocationScopeType;
  locationIds?: string[];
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
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [tab, setTab] = useState<'members' | 'matrix' | 'audit'>('members');
  const [users, setUsers] = useState<OrgUserRow[]>([]);
  const [locations, setLocations] = useState<LocationOpt[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [selectedRoles, setSelectedRoles] = useState<Record<string, RoleCode>>({});
  const [loading, setLoading] = useState(true);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Invite dialog state
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<RoleCode>('WAREHOUSE_STAFF');
  const [inviteScope, setInviteScope] = useState<LocationScopeType>('ASSIGNED_LOCATIONS');
  const [inviteLocIds, setInviteLocIds] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);

  // Location assignment dialog state
  const [locModalUser, setLocModalUser] = useState<OrgUserRow | null>(null);
  const [locScope, setLocScope] = useState<LocationScopeType>('NO_LOCATIONS');
  const [locIds, setLocIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const me = await apiFetch<{ role: RoleCode; userId?: string }>('/auth/me');
      setRole(me.role);
      if (me.userId) setCurrentUserId(me.userId);

      if (hasPermission(me.role, 'user:read')) {
        const [userList, locRes] = await Promise.all([
          apiFetch<OrgUserRow[]>('/admin/users'),
          apiFetch<{ data?: LocationOpt[] }>('/locations').catch(() => ({ data: [] })),
        ]);
        const safeUsers = Array.isArray(userList) ? userList : [];
        setUsers(safeUsers);
        setLocations(Array.isArray(locRes.data) ? locRes.data : []);
        const roleMap: Record<string, RoleCode> = {};
        for (const u of safeUsers) roleMap[u.userId] = u.roleCode;
        setSelectedRoles(roleMap);
      }

      if (hasPermission(me.role, 'audit:read')) {
        const auditRes = await apiFetch<{ data: AuditLogRow[] }>('/admin/audit-logs?limit=50');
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
  const canAdminUsers = role ? hasPermission(role, 'user:admin') : false;
  const canReadAudit = role ? hasPermission(role, 'audit:read') : false;
  const activeOwnerCount = users.filter((u) => u.roleCode === 'ORG_OWNER' && u.isActive).length;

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

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviting(true);
    setError(null);
    setStatusMsg(null);
    try {
      await apiFetch('/admin/users/invite', {
        method: 'POST',
        body: JSON.stringify({
          email: inviteEmail.trim(),
          fullName: inviteName.trim(),
          roleCode: inviteRole,
          locationScope: inviteScope,
          locationIds: inviteScope === 'ASSIGNED_LOCATIONS' ? inviteLocIds : [],
        }),
      });
      setStatusMsg(`Invited ${inviteEmail.trim()} as ${formatStatusLabel(inviteRole)}.`);
      setInviteOpen(false);
      setInviteEmail('');
      setInviteName('');
      setInviteLocIds([]);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invitation failed (recent MFA step-up may be required)');
    } finally {
      setInviting(false);
    }
  };

  const handleSaveLocations = async () => {
    if (!locModalUser) return;
    setBusyUserId(locModalUser.userId);
    setError(null);
    setStatusMsg(null);
    try {
      await apiFetch(`/admin/users/${locModalUser.userId}/locations`, {
        method: 'PATCH',
        body: JSON.stringify({
          locationScope: locScope,
          locationIds: locScope === 'ASSIGNED_LOCATIONS' ? locIds : [],
        }),
      });
      setStatusMsg(`Updated location access for ${locModalUser.email}.`);
      setLocModalUser(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Location update failed (recent MFA step-up may be required)');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleToggleStatus = async (u: OrgUserRow) => {
    const nextActive = !u.isActive;
    const verb = nextActive ? 'Activate' : 'Suspend';
    if (!window.confirm(`${verb} membership for ${u.email}?`)) return;
    setBusyUserId(u.userId);
    setError(null);
    setStatusMsg(null);
    try {
      await apiFetch(`/admin/users/${u.userId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: nextActive }),
      });
      setStatusMsg(`${nextActive ? 'Activated' : 'Suspended'} ${u.email}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : `${verb} failed (recent MFA step-up may be required)`);
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRevokeSessions = async (u: OrgUserRow) => {
    if (!window.confirm(`Revoke all active sessions for ${u.email}?`)) return;
    setBusyUserId(u.userId);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ revokedCount: number }>(`/admin/users/${u.userId}/revoke-sessions`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setStatusMsg(`Revoked ${String(res.revokedCount)} active session(s) for ${u.email}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Session revocation failed');
    } finally {
      setBusyUserId(null);
    }
  };

  if (loading && users.length === 0) return <LoadingSkeleton rows={5} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[28px] font-semibold leading-[1.2]">Roles, Users &amp; Access Control</h1>
          <p className="mt-1 text-[14px] text-[var(--color-muted-foreground)]">
            Manage organization member invitations, roles, location scopes, MFA assurance, and immutable audit history.
          </p>
        </div>
        {canAdminUsers && (
          <Button size="sm" onClick={() => setInviteOpen(true)}>
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            <span>Invite Member</span>
          </Button>
        )}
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
            description="Sensitive membership changes require recent MFA step-up (10 min). Last active Organization Owner cannot be demoted or suspended."
          />
          {users.length === 0 ? (
            <EmptyState title="No members visible" description="Requires user:read permission to inspect organization memberships." />
          ) : (
            <DataTableWrapper label="Organization members">
              <thead>
                <tr>
                  <TableHeadCell>Member</TableHeadCell>
                  <TableHeadCell>Role</TableHeadCell>
                  <TableHeadCell>MFA &amp; Session Assurance</TableHeadCell>
                  <TableHeadCell>Location Scope</TableHeadCell>
                  <TableHeadCell>Membership</TableHeadCell>
                  {(canAssignRole || canAdminUsers) && <TableHeadCell>Actions</TableHeadCell>}
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const isLastOwner = u.roleCode === 'ORG_OWNER' && u.isActive && activeOwnerCount <= 1;
                  const invStatus = u.invitationStatus ?? (u.isActive ? 'ACTIVE' : 'SUSPENDED');
                  const nextRole = selectedRoles[u.userId] ?? u.roleCode;
                  const demotingLastOwner = isLastOwner && nextRole !== 'ORG_OWNER';
                  return (
                    <tr key={u.membershipId}>
                      <TableCell>
                        <div className="font-medium">{u.fullName}</div>
                        <div className="font-mono text-[12px] text-[var(--color-muted-foreground)]">{u.email}</div>
                      </TableCell>
                      <TableCell>
                        {canAssignRole ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <select
                              aria-label={`Role for ${u.email}`}
                              value={nextRole}
                              onChange={(e) =>
                                setSelectedRoles((prev) => ({ ...prev, [u.userId]: e.target.value as RoleCode }))
                              }
                              className="min-h-[36px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[13px]"
                            >
                              {ROLES.map((r) => (
                                <option key={r} value={r} disabled={isLastOwner && r !== 'ORG_OWNER'}>
                                  {formatStatusLabel(r)}
                                </option>
                              ))}
                            </select>
                            {nextRole !== u.roleCode && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busyUserId === u.userId || demotingLastOwner}
                                onClick={() => void handleRoleUpdate(u.userId, u.email)}
                              >
                                {busyUserId === u.userId ? 'Saving...' : 'Save Role'}
                              </Button>
                            )}
                          </div>
                        ) : (
                          <span className="font-mono text-[12px]">{formatStatusLabel(u.roleCode)}</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-1">
                          <StatusIndicator
                            tone={u.mfaEnrolled ? 'success' : u.requiresMfa ? 'warning' : 'neutral'}
                            label={u.mfaEnrolled ? 'MFA Enrolled' : 'MFA Not Enrolled'}
                          />
                          <div className="text-[11px] text-[var(--color-muted-foreground)]">
                            {u.sessionAssuranceLevel === 'aal2'
                              ? u.stepUpFresh
                                ? 'Session AAL2 · Step-up fresh'
                                : 'Session AAL2 · Step-up expired'
                              : u.sessionAssuranceLevel === 'aal1'
                                ? 'Session AAL1'
                                : 'No active session'}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col gap-1">
                          <span className="font-mono text-[12px]">
                            {u.locationScope === 'ALL_LOCATIONS'
                              ? 'All Locations'
                              : u.locationScope === 'ASSIGNED_LOCATIONS'
                                ? u.locationCodes.length > 0
                                  ? u.locationCodes.join(', ')
                                  : 'Assigned (None)'
                                : u.locationCodes.length > 0
                                  ? u.locationCodes.join(', ')
                                  : 'No Locations'}
                          </span>
                          {canAdminUsers && (
                            <button
                              type="button"
                              onClick={() => {
                                setLocModalUser(u);
                                setLocScope(u.locationScope ?? 'NO_LOCATIONS');
                                setLocIds(u.locationIds ?? []);
                              }}
                              className="inline-flex items-center gap-1 text-left text-[11px] font-medium text-[var(--color-primary)] hover:underline"
                            >
                              <MapPin className="h-3 w-3" aria-hidden="true" />
                              <span>Edit locations</span>
                            </button>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusIndicator
                          tone={invStatus === 'ACTIVE' ? 'success' : invStatus === 'INVITED' ? 'info' : 'error'}
                          label={invStatus === 'INVITED' ? 'Invited (Pending Sign-In)' : formatStatusLabel(invStatus)}
                        />
                      </TableCell>
                      {(canAssignRole || canAdminUsers) && (
                        <TableCell>
                          {canAdminUsers && (
                            <div className="flex flex-wrap gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busyUserId === u.userId || isLastOwner || u.userId === currentUserId}
                                title={isLastOwner ? 'Last active Organization Owner cannot be suspended' : undefined}
                                onClick={() => void handleToggleStatus(u)}
                              >
                                {u.isActive ? 'Suspend' : 'Activate'}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busyUserId === u.userId}
                                onClick={() => void handleRevokeSessions(u)}
                              >
                                Revoke Sessions
                              </Button>
                            </div>
                          )}
                        </TableCell>
                      )}
                    </tr>
                  );
                })}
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
      <Dialog open={inviteOpen} onClose={() => setInviteOpen(false)} title="Invite Organization Member">
        <form onSubmit={handleInviteSubmit} className="space-y-4">
          <div>
            <label htmlFor="inv-email" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
              Work Email
            </label>
            <input
              id="inv-email"
              type="email"
              required
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="operator@company.in"
              className="min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px]"
            />
          </div>
          <div>
            <label htmlFor="inv-name" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
              Full Name
            </label>
            <input
              id="inv-name"
              type="text"
              required
              minLength={2}
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
              placeholder="Aarav Sharma"
              className="min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px]"
            />
          </div>
          <div>
            <label htmlFor="inv-role" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
              Role
            </label>
            <select
              id="inv-role"
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as RoleCode)}
              className="min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px]"
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {formatStatusLabel(r)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="inv-scope" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
              Location Access Scope
            </label>
            <select
              id="inv-scope"
              value={inviteScope}
              onChange={(e) => setInviteScope(e.target.value as LocationScopeType)}
              className="min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px]"
            >
              <option value="ALL_LOCATIONS">All Locations</option>
              <option value="ASSIGNED_LOCATIONS">Assigned Locations Only</option>
              <option value="NO_LOCATIONS">No Locations</option>
            </select>
          </div>
          {inviteScope === 'ASSIGNED_LOCATIONS' && locations.length > 0 && (
            <div className="space-y-1.5 rounded-[8px] border border-[var(--color-border)] p-3">
              <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Authorized Locations</p>
              <div className="max-h-40 space-y-1 overflow-y-auto">
                {locations.map((loc) => (
                  <label key={loc.id} className="flex items-center gap-2 text-[13px]">
                    <input
                      type="checkbox"
                      checked={inviteLocIds.includes(loc.id)}
                      onChange={(e) =>
                        setInviteLocIds((prev) =>
                          e.target.checked ? [...prev, loc.id] : prev.filter((id) => id !== loc.id),
                        )
                      }
                    />
                    <span>
                      <span className="font-mono text-[12px]">{loc.code}</span> — {loc.name}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setInviteOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={inviting}>
              {inviting ? 'Sending Invite...' : 'Send Invitation'}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={Boolean(locModalUser)}
        onClose={() => setLocModalUser(null)}
        title={locModalUser ? `Assign Locations — ${locModalUser.fullName}` : 'Assign Locations'}
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="edit-loc-scope" className="mb-1 block text-[12px] font-medium text-[var(--color-muted-foreground)]">
              Location Access Scope
            </label>
            <select
              id="edit-loc-scope"
              value={locScope}
              onChange={(e) => setLocScope(e.target.value as LocationScopeType)}
              className="min-h-[38px] w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-[13px]"
            >
              <option value="ALL_LOCATIONS">All Locations</option>
              <option value="ASSIGNED_LOCATIONS">Assigned Locations Only</option>
              <option value="NO_LOCATIONS">No Locations</option>
            </select>
          </div>
          {locScope === 'ASSIGNED_LOCATIONS' && (
            <div className="space-y-1.5 rounded-[8px] border border-[var(--color-border)] p-3">
              <p className="text-[12px] font-medium text-[var(--color-muted-foreground)]">Select Authorized Locations</p>
              {locations.length === 0 ? (
                <p className="text-[12px] text-[var(--color-muted-foreground)]">No locations configured yet.</p>
              ) : (
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {locations.map((loc) => (
                    <label key={loc.id} className="flex items-center gap-2 text-[13px]">
                      <input
                        type="checkbox"
                        checked={locIds.includes(loc.id)}
                        onChange={(e) =>
                          setLocIds((prev) =>
                            e.target.checked ? [...prev, loc.id] : prev.filter((id) => id !== loc.id),
                          )
                        }
                      />
                      <span>
                        <span className="font-mono text-[12px]">{loc.code}</span> — {loc.name}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setLocModalUser(null)}>
              Cancel
            </Button>
            <Button type="button" disabled={busyUserId === locModalUser?.userId} onClick={() => void handleSaveLocations()}>
              {busyUserId === locModalUser?.userId ? 'Saving...' : 'Save Location Access'}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
