import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { AdminController } from '../../modules/admin/admin.controller';
import { AuthController } from '../../modules/auth/auth.controller';
import type { PrismaService } from '../../prisma/prisma.service';
import { AuthGuard, type AuthenticatedRequest } from '../auth.guard';
import type { JwtVerifierService } from '../jwt-verifier.service';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const SESS_ID = '33333333-3333-4333-8333-333333333333';

describe('Session lifecycle & replay protection regression tests', () => {
  it('rejects replaying a revoked session on POST /auth/session', async () => {
    const mockTx = {
      userProfile: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userSession: {
        findUnique: vi.fn().mockResolvedValue({
          id: SESS_ID,
          organizationId: ORG_ID,
          userId: USER_ID,
          providerSessionId: 'prov-sess-1',
          status: 'REVOKED',
          revokedAt: new Date(),
          expiresAt: new Date(Date.now() + 3600_000),
        }),
      },
    };
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          organization_id: ORG_ID,
          organization_name: 'Acme',
          organization_slug: 'acme',
          role_code: 'ORG_OWNER',
        },
      ]),
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;

    const jwtVerifier = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'owner@acme.in',
        emailVerified: true,
        providerSessionId: 'prov-sess-1',
        aal: 'aal2',
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
      }),
    } as unknown as JwtVerifierService;

    const controller = new AuthController(prisma, jwtVerifier);
    const req = { ip: '127.0.0.1', header: () => 'vitest' } as unknown as AuthenticatedRequest;
    const res = { cookie: vi.fn() } as unknown as never;

    await expect(
      controller.createOrRefreshSession({ accessToken: 'a'.repeat(30) }, req, res),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('does not extend expiresAt or reset stepUpVerifiedAt on repeated session exchange', async () => {
    const originalExpiry = new Date(Date.now() + 3600_000);
    const updateMock = vi.fn().mockResolvedValue({
      id: SESS_ID,
      expiresAt: originalExpiry,
    });
    const mockTx = {
      userProfile: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userSession: {
        findUnique: vi.fn().mockResolvedValue({
          id: SESS_ID,
          organizationId: ORG_ID,
          userId: USER_ID,
          providerSessionId: 'prov-sess-1',
          status: 'ACTIVE',
          revokedAt: null,
          lastActivityAt: new Date(),
          expiresAt: originalExpiry,
          stepUpVerifiedAt: new Date(Date.now() - 1200_000),
        }),
        update: updateMock,
      },
    };
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          organization_id: ORG_ID,
          organization_name: 'Acme',
          organization_slug: 'acme',
          role_code: 'ORG_OWNER',
        },
      ]),
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;

    const jwtVerifier = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'owner@acme.in',
        emailVerified: true,
        providerSessionId: 'prov-sess-1',
        aal: 'aal2',
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
      }),
    } as unknown as JwtVerifierService;

    const controller = new AuthController(prisma, jwtVerifier);
    const req = { ip: '127.0.0.1', header: () => 'vitest' } as unknown as AuthenticatedRequest;
    const res = { cookie: vi.fn() } as unknown as never;

    await controller.createOrRefreshSession({ accessToken: 'a'.repeat(30) }, req, res);
    expect(updateMock).toHaveBeenCalledTimes(1);
    const firstCall = updateMock.mock.calls[0] as Array<{ data: Record<string, unknown> }> | undefined;
    const updateData = firstCall?.[0]?.data ?? {};
    expect(updateData.expiresAt).toBeUndefined();
    expect(updateData.stepUpVerifiedAt).toBeUndefined();
  });

  it('binds AuthGuard MFA assurance strictly to verified JWT (downgrades stale DB aal2)', async () => {
    const mockTx = {
      userProfile: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userSession: {
        findUnique: vi.fn().mockResolvedValue({
          id: SESS_ID,
          organizationId: ORG_ID,
          userId: USER_ID,
          providerSessionId: 'prov-sess-1',
          status: 'ACTIVE',
          aal: 'aal2', // stale DB value
          revokedAt: null,
          lastActivityAt: new Date(),
          expiresAt: new Date(Date.now() + 3600_000),
          stepUpVerifiedAt: null,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      orgMembership: {
        findUnique: vi.fn().mockResolvedValue({
          isActive: true,
          role: { code: 'CASHIER' },
          user: { isActive: true },
        }),
      },
    };
    const prisma = {
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;

    const jwtVerifier = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'cashier@acme.in',
        emailVerified: true,
        providerSessionId: 'prov-sess-1',
        aal: 'aal1', // current token is only aal1
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
      }),
    } as unknown as JwtVerifierService;

    const reflector = { getAllAndOverride: () => false } as unknown as Reflector;
    const guard = new AuthGuard(reflector, jwtVerifier, prisma);
    const req = {
      cookies: { sidomni_access_token: 'token', sidomni_org_id: ORG_ID },
      header: () => undefined,
    } as unknown as AuthenticatedRequest;

    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;

    await guard.canActivate(ctx);
    expect(req.auth?.aal).toBe('aal1');
  });

  it('prevents demoting the last active ORG_OWNER', async () => {
    const mockTx = {
      orgMembership: {
        findUnique: vi.fn().mockResolvedValue({
          id: '44444444-4444-4444-8444-444444444444',
          isActive: true,
          role: { code: 'ORG_OWNER' },
        }),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ id: '44444444-4444-4444-8444-444444444444' }]),
    };
    const prisma = {
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;

    const admin = new AdminController(prisma);
    const req = {
      auth: {
        userId: USER_ID,
        organizationId: ORG_ID,
        role: 'ORG_OWNER',
      },
    } as unknown as AuthenticatedRequest;

    await expect(
      admin.updateUserRole(USER_ID, { roleCode: 'ADMIN' }, req),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects refreshed aal2 token payload without server challenge + TOTP code', async () => {
    const prisma = { runInTenant: vi.fn() } as unknown as PrismaService;
    const jwtVerifier = { verifyAccessToken: vi.fn() } as unknown as JwtVerifierService;
    const controller = new AuthController(prisma, jwtVerifier);
    const req = {
      auth: { userId: USER_ID, organizationId: ORG_ID, sessionId: SESS_ID, providerSessionId: 'prov-1', accessToken: 'tok' },
    } as unknown as AuthenticatedRequest;
    const res = { cookie: vi.fn() } as unknown as never;

    await expect(
      controller.verifyStepUp({ freshAccessToken: 'a'.repeat(40) }, req, res),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects replayed or expired step-up challenges', async () => {
    const mockTx = {
      stepUpChallenge: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const prisma = {
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const jwtVerifier = { verifyAccessToken: vi.fn() } as unknown as JwtVerifierService;
    const controller = new AuthController(prisma, jwtVerifier);
    const req = {
      auth: { userId: USER_ID, organizationId: ORG_ID, sessionId: SESS_ID, providerSessionId: 'prov-1', accessToken: 'tok' },
    } as unknown as AuthenticatedRequest;
    const res = { cookie: vi.fn() } as unknown as never;

    await expect(
      controller.verifyStepUp(
        {
          challengeId: '55555555-5555-4555-8555-555555555555',
          factorId: '66666666-6666-4666-8666-666666666666',
          code: '123456',
        },
        req,
        res,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects step-up when provider returns mismatched session', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: 'chal-1' }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ access_token: 'fresh-aal2-jwt' }) });
    vi.stubGlobal('fetch', fetchMock);

    const mockTx = {
      stepUpChallenge: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const jwtVerifier = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'owner@acme.in',
        emailVerified: true,
        providerSessionId: 'DIFFERENT-SESSION',
        aal: 'aal2',
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
      }),
    } as unknown as JwtVerifierService;

    const controller = new AuthController(prisma, jwtVerifier);
    const req = {
      auth: { userId: USER_ID, organizationId: ORG_ID, sessionId: SESS_ID, providerSessionId: 'prov-1', accessToken: 'tok' },
    } as unknown as AuthenticatedRequest;
    const res = { cookie: vi.fn() } as unknown as never;

    await expect(
      controller.verifyStepUp(
        {
          challengeId: '55555555-5555-4555-8555-555555555555',
          factorId: '66666666-6666-4666-8666-666666666666',
          code: '123456',
        },
        req,
        res,
      ),
    ).rejects.toThrow(ForbiddenException);

    vi.unstubAllGlobals();
  });

  it('rejects step-up when session becomes revoked or expired during provider verification', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: 'chal-1' }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ access_token: 'fresh-aal2-jwt' }) });
    vi.stubGlobal('fetch', fetchMock);

    const auditCreate = vi.fn();
    const mockTx = {
      stepUpChallenge: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userSession: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: auditCreate },
    };
    const prisma = {
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const jwtVerifier = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'owner@acme.in',
        emailVerified: true,
        providerSessionId: 'prov-1',
        aal: 'aal2',
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
      }),
    } as unknown as JwtVerifierService;

    const controller = new AuthController(prisma, jwtVerifier);
    const req = {
      auth: { userId: USER_ID, organizationId: ORG_ID, sessionId: SESS_ID, providerSessionId: 'prov-1', accessToken: 'tok' },
    } as unknown as AuthenticatedRequest;
    const cookieMock = vi.fn();
    const res = { cookie: cookieMock } as unknown as never;

    await expect(
      controller.verifyStepUp(
        {
          challengeId: '55555555-5555-4555-8555-555555555555',
          factorId: '66666666-6666-4666-8666-666666666666',
          code: '123456',
        },
        req,
        res,
      ),
    ).rejects.toThrow(UnauthorizedException);

    expect(auditCreate).not.toHaveBeenCalled();
    expect(cookieMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('completes genuine step-up challenge without extending session expiresAt', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: 'chal-1' }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ access_token: 'fresh-aal2-jwt' }) });
    vi.stubGlobal('fetch', fetchMock);

    const originalExpiry = new Date(Date.now() + 3600_000);
    const sessionUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const sessionFindUniqueOrThrow = vi.fn().mockResolvedValue({ expiresAt: originalExpiry });
    const mockTx = {
      stepUpChallenge: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userProfile: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userSession: {
        updateMany: sessionUpdateMany,
        findUniqueOrThrow: sessionFindUniqueOrThrow,
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const jwtVerifier = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'owner@acme.in',
        emailVerified: true,
        providerSessionId: 'prov-1',
        aal: 'aal2',
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
      }),
    } as unknown as JwtVerifierService;

    const controller = new AuthController(prisma, jwtVerifier);
    const req = {
      auth: { userId: USER_ID, organizationId: ORG_ID, sessionId: SESS_ID, providerSessionId: 'prov-1', accessToken: 'tok' },
    } as unknown as AuthenticatedRequest;
    const res = { cookie: vi.fn() } as unknown as never;

    const result = await controller.verifyStepUp(
      {
        challengeId: '55555555-5555-4555-8555-555555555555',
        factorId: '66666666-6666-4666-8666-666666666666',
        code: '123456',
      },
      req,
      res,
    );

    expect(result.status).toBe('step_up_verified');
    const updateArg = sessionUpdateMany.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(updateArg.where.status).toBe('ACTIVE');
    expect(updateArg.where.revokedAt).toBeNull();
    expect(updateArg.where.expiresAt).toBeDefined();
    expect(updateArg.where.lastActivityAt).toBeDefined();
    expect(updateArg.data.stepUpVerifiedAt).toBeInstanceOf(Date);
    expect(updateArg.data.expiresAt).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('captures a fresh post-provider timestamp for expiration check, stepUpVerifiedAt, and cookie maxAge', async () => {
    vi.useFakeTimers();
    const t0 = new Date('2026-12-14T12:00:00.000Z');
    vi.setSystemTime(t0);

    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: 'chal-1' }) })
      .mockImplementationOnce(() => {
        // Simulate 5,000 ms spent in external MFA provider verification
        vi.advanceTimersByTime(5_000);
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ access_token: 'fresh-aal2-jwt' }) });
      });
    vi.stubGlobal('fetch', fetchMock);

    const sessionExpiry = new Date(t0.getTime() + 120_000); // 120s from t0 -> 115s remaining at t0+5s
    const sessionUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const mockTx = {
      stepUpChallenge: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userProfile: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userSession: {
        updateMany: sessionUpdateMany,
        findUniqueOrThrow: vi.fn().mockResolvedValue({ expiresAt: sessionExpiry }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const jwtVerifier = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'owner@acme.in',
        emailVerified: true,
        providerSessionId: 'prov-1',
        aal: 'aal2',
        issuedAt: t0,
        expiresAt: new Date(t0.getTime() + 600_000),
      }),
    } as unknown as JwtVerifierService;

    const controller = new AuthController(prisma, jwtVerifier);
    const req = {
      auth: {
        userId: USER_ID,
        organizationId: ORG_ID,
        role: 'ORG_OWNER',
        sessionId: SESS_ID,
        providerSessionId: 'prov-1',
        accessToken: 'tok',
      },
    } as unknown as AuthenticatedRequest;
    const cookieMock = vi.fn();
    const res = { cookie: cookieMock } as unknown as never;

    try {
      const result = await controller.verifyStepUp(
        {
          challengeId: '55555555-5555-4555-8555-555555555555',
          factorId: '66666666-6666-4666-8666-666666666666',
          code: '123456',
        },
        req,
        res,
      );

      const expectedVerifiedAt = new Date(t0.getTime() + 5_000);
      expect(result.stepUpVerifiedAt).toBe(expectedVerifiedAt.toISOString());

      const updateArg = sessionUpdateMany.mock.calls[0]?.[0] as {
        where: { expiresAt: { gt: Date }; lastActivityAt: { gt: Date } };
        data: { stepUpVerifiedAt: Date; lastActivityAt: Date };
      };
      expect(updateArg.where.expiresAt.gt.getTime()).toBe(expectedVerifiedAt.getTime());
      expect(updateArg.data.stepUpVerifiedAt.getTime()).toBe(expectedVerifiedAt.getTime());
      expect(updateArg.data.lastActivityAt.getTime()).toBe(expectedVerifiedAt.getTime());

      // Remaining cookie lifetime should be 115,000 ms (not 120,000 ms)
      expect(cookieMock).toHaveBeenCalledWith(
        'sidomni_access_token',
        'fresh-aal2-jwt',
        expect.objectContaining({ maxAge: 115_000 }),
      );
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('rejects step-up when session expires during external provider verification', async () => {
    vi.useFakeTimers();
    const t0 = new Date('2026-12-14T12:00:00.000Z');
    vi.setSystemTime(t0);
    const sessionExpiry = new Date(t0.getTime() + 2_000);

    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: 'chal-1' }) })
      .mockImplementationOnce(() => {
        vi.advanceTimersByTime(3_000); // session expires while provider responds
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ access_token: 'fresh-aal2-jwt' }) });
      });
    vi.stubGlobal('fetch', fetchMock);

    const auditCreate = vi.fn();
    const mockTx = {
      stepUpChallenge: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      userSession: {
        updateMany: vi.fn().mockImplementation(({ where }: { where: { expiresAt: { gt: Date } } }) => {
          return Promise.resolve({ count: sessionExpiry > where.expiresAt.gt ? 1 : 0 });
        }),
      },
      auditLog: { create: auditCreate },
    };
    const prisma = {
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const jwtVerifier = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'owner@acme.in',
        emailVerified: true,
        providerSessionId: 'prov-1',
        aal: 'aal2',
        issuedAt: t0,
        expiresAt: new Date(t0.getTime() + 600_000),
      }),
    } as unknown as JwtVerifierService;

    const controller = new AuthController(prisma, jwtVerifier);
    const req = {
      auth: {
        userId: USER_ID,
        organizationId: ORG_ID,
        role: 'ORG_OWNER',
        sessionId: SESS_ID,
        providerSessionId: 'prov-1',
        accessToken: 'tok',
      },
    } as unknown as AuthenticatedRequest;
    const cookieMock = vi.fn();
    const res = { cookie: cookieMock } as unknown as never;

    try {
      await expect(
        controller.verifyStepUp(
          {
            challengeId: '55555555-5555-4555-8555-555555555555',
            factorId: '66666666-6666-4666-8666-666666666666',
            code: '123456',
          },
          req,
          res,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(auditCreate).not.toHaveBeenCalled();
      expect(cookieMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('refreshes expired access token via POST /auth/refresh without extending expiresAt and sets Secure cookies on HTTPS proxy', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    process.env.COOKIE_SECURE = 'false';

    const originalExpiry = new Date(Date.now() + 3600_000);
    const updateMock = vi.fn().mockResolvedValue({
      id: SESS_ID,
      expiresAt: originalExpiry,
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          access_token: 'refreshed-aal2-jwt-token',
          refresh_token: 'rotated-refresh-token',
        }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const mockTx = {
      userSession: {
        findUnique: vi.fn().mockResolvedValue({
          id: SESS_ID,
          organizationId: ORG_ID,
          userId: USER_ID,
          providerSessionId: 'prov-sess-1',
          status: 'ACTIVE',
          revokedAt: null,
          lastActivityAt: new Date(),
          expiresAt: originalExpiry,
          stepUpVerifiedAt: new Date(Date.now() - 300_000),
        }),
        update: updateMock,
      },
    };
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          organization_id: ORG_ID,
          organization_name: 'Acme',
          organization_slug: 'acme',
          role_code: 'ORG_OWNER',
        },
      ]),
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const jwtVerifier = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'owner@acme.in',
        emailVerified: true,
        providerSessionId: 'prov-sess-1',
        aal: 'aal2',
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    } as unknown as JwtVerifierService;

    const controller = new AuthController(prisma, jwtVerifier);
    const req = {
      cookies: { sidomni_refresh_token: 'old-refresh-token', sidomni_org_id: ORG_ID },
      secure: false,
      headers: { 'x-forwarded-proto': 'https' },
      header: (name: string) => (name.toLowerCase() === 'x-forwarded-proto' ? 'https' : undefined),
    } as unknown as AuthenticatedRequest;
    const cookieMock = vi.fn();
    const res = { cookie: cookieMock, clearCookie: vi.fn() } as unknown as never;

    try {
      const result = await controller.refreshSession(req, res);
      expect(result.aal).toBe('aal2');
      expect(result.organizationId).toBe(ORG_ID);
      expect(updateMock).toHaveBeenCalledTimes(1);
      const updateArg = updateMock.mock.calls[0]?.[0] as {
        where: { id: string };
        data: { aal: string; lastActivityAt: Date };
      };
      expect(updateArg.where).toEqual({ id: SESS_ID });
      expect(updateArg.data.aal).toBe('aal2');
      expect(updateArg.data.lastActivityAt).toBeInstanceOf(Date);
      expect(cookieMock).toHaveBeenCalledWith(
        'sidomni_access_token',
        'refreshed-aal2-jwt-token',
        expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'lax' }),
      );
      expect(cookieMock).toHaveBeenCalledWith(
        'sidomni_refresh_token',
        'rotated-refresh-token',
        expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'lax' }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects refresh and clears cookies when session is revoked', async () => {
    process.env.SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          access_token: 'refreshed-aal2-jwt-token',
          refresh_token: 'rotated-refresh-token',
        }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const mockTx = {
      userSession: {
        findUnique: vi.fn().mockResolvedValue({
          id: SESS_ID,
          organizationId: ORG_ID,
          userId: USER_ID,
          providerSessionId: 'prov-sess-1',
          status: 'REVOKED',
          revokedAt: new Date(),
          lastActivityAt: new Date(),
          expiresAt: new Date(Date.now() + 3600_000),
        }),
      },
    };
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          organization_id: ORG_ID,
          organization_name: 'Acme',
          organization_slug: 'acme',
          role_code: 'ORG_OWNER',
        },
      ]),
      runInTenant: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockTx)),
    } as unknown as PrismaService;
    const jwtVerifier = {
      verifyAccessToken: vi.fn().mockResolvedValue({
        userId: USER_ID,
        email: 'owner@acme.in',
        emailVerified: true,
        providerSessionId: 'prov-sess-1',
        aal: 'aal2',
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    } as unknown as JwtVerifierService;

    const controller = new AuthController(prisma, jwtVerifier);
    const req = {
      cookies: { sidomni_refresh_token: 'old-refresh-token', sidomni_org_id: ORG_ID },
      secure: false,
      header: () => undefined,
    } as unknown as AuthenticatedRequest;
    const clearCookieMock = vi.fn();
    const res = { cookie: vi.fn(), clearCookie: clearCookieMock } as unknown as never;

    try {
      await expect(controller.refreshSession(req, res)).rejects.toThrow(UnauthorizedException);
      expect(clearCookieMock).toHaveBeenCalledWith('sidomni_access_token', expect.any(Object));
      expect(clearCookieMock).toHaveBeenCalledWith('sidomni_refresh_token', expect.any(Object));
      expect(clearCookieMock).toHaveBeenCalledWith('sidomni_org_id', expect.any(Object));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
