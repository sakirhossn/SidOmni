import { ForbiddenException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { ROLE_PERMISSIONS } from '@sidomni/shared';
import { describe, expect, it } from 'vitest';
import { signCsrfToken, verifyCsrfToken } from '../csrf.middleware';
import { RbacGuard } from '../rbac.guard';

describe('CSRF token signing and verification', () => {
  const secret = 'test-csrf-secret-at-least-32-bytes-long-1234';

  it('accepts a valid signed CSRF token', () => {
    const token = signCsrfToken('nonce123456', secret);
    expect(verifyCsrfToken(token, secret)).toBe(true);
  });

  it('rejects a tampered or mismatched CSRF token', () => {
    const token = signCsrfToken('nonce123456', secret);
    expect(verifyCsrfToken(`${token}tampered`, secret)).toBe(false);
    expect(verifyCsrfToken('invalid-format', secret)).toBe(false);
  });
});

describe('RbacGuard MFA, Recent Auth, and Permission enforcement', () => {
  function makeContext(
    auth: Record<string, unknown>,
    metadata: { perms?: string[]; recentAuth?: boolean; isPublic?: boolean } = {},
  ): ExecutionContext {
    return {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ auth }),
      }),
      __meta: metadata,
    } as unknown as ExecutionContext;
  }

  function makeGuard(metadata: { perms?: string[]; recentAuth?: boolean; isPublic?: boolean }) {
    const reflector = {
      getAllAndOverride: (key: string) => {
        if (key === 'sidomni:isPublic') return metadata.isPublic ?? false;
        if (key === 'sidomni:requiredPermissions') return metadata.perms ?? [];
        if (key === 'sidomni:requireRecentAuth') return metadata.recentAuth ?? false;
        return undefined;
      },
    } as unknown as Reflector;
    return new RbacGuard(reflector);
  }

  it('rejects aal1 session on privileged ORG_OWNER route with MFA_REQUIRED', () => {
    const meta = { perms: ['user:read'] };
    const guard = makeGuard(meta);
    const ctx = makeContext(
      {
        userId: 'u1',
        organizationId: 'o1',
        role: 'ORG_OWNER',
        permissions: ROLE_PERMISSIONS.ORG_OWNER,
        aal: 'aal1',
        stepUpVerifiedAt: new Date(),
      },
      meta,
    );

    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('rejects stale stepUpVerifiedAt on recent-auth-protected route', () => {
    const meta = { perms: ['role:assign'], recentAuth: true };
    const guard = makeGuard(meta);
    const ctx = makeContext(
      {
        userId: 'u1',
        organizationId: 'o1',
        role: 'ORG_OWNER',
        permissions: ROLE_PERMISSIONS.ORG_OWNER,
        aal: 'aal2',
        stepUpVerifiedAt: new Date(Date.now() - 20 * 60_000),
      },
      meta,
    );

    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('rejects unauthorized role (CASHIER accessing audit:read)', () => {
    const meta = { perms: ['audit:read'] };
    const guard = makeGuard(meta);
    const ctx = makeContext(
      {
        userId: 'u2',
        organizationId: 'o1',
        role: 'CASHIER',
        permissions: ROLE_PERMISSIONS.CASHIER,
        aal: 'aal1',
        stepUpVerifiedAt: new Date(),
      },
      meta,
    );

    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });

  it('allows valid aal2 ORG_OWNER with recent step-up auth', () => {
    const meta = { perms: ['role:assign'], recentAuth: true };
    const guard = makeGuard(meta);
    const ctx = makeContext(
      {
        userId: 'u1',
        organizationId: 'o1',
        role: 'ORG_OWNER',
        permissions: ROLE_PERMISSIONS.ORG_OWNER,
        aal: 'aal2',
        stepUpVerifiedAt: new Date(),
      },
      meta,
    );

    expect(guard.canActivate(ctx)).toBe(true);
  });
});
