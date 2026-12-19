import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { API_ERROR_CODES, MFA_REQUIRED_ROLES, type RoleCode } from '@sidomni/shared';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { CSRF_COOKIE_NAME, generateCsrfCookieValue } from '../../security/csrf.middleware';
import { Public, RequirePermissions, RequireRecentAuth } from '../../security/decorators';
import { JwtVerifierService } from '../../security/jwt-verifier.service';

interface MembershipDiscoveryRow {
  organization_id: string;
  organization_name: string;
  organization_slug: string;
  role_code: string;
}

const loginSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(256),
});

const sessionExchangeSchema = z.object({
  accessToken: z.string().min(20),
  refreshToken: z.string().min(10).optional(),
  organizationId: z.uuid().optional(),
});

const switchOrgSchema = z.object({
  organizationId: z.uuid(),
});

const stepUpSchema = z.object({
  challengeId: z.uuid(),
  factorId: z.uuid(),
  code: z.string().regex(/^\d{6}$/, 'TOTP code must be 6 digits'),
});

const onboardingSchema = z.object({
  onboardingToken: z.string().min(16),
  accessToken: z.string().min(20),
  organizationName: z.string().trim().min(2).max(160),
  organizationSlug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{2,64}$/),
  fullName: z.string().trim().min(2).max(160),
});

@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JwtVerifierService) private readonly jwtVerifier: JwtVerifierService,
  ) {}

  private isSecureRequest(req?: Request): boolean {
    if (process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production') {
      return true;
    }
    if (!req) return false;
    const headers = req.headers as Record<string, string | string[] | undefined> | undefined;
    const rawProto = headers?.['x-forwarded-proto'];
    const protoValue = Array.isArray(rawProto) ? rawProto[0] : rawProto;
    const forwardedProto = protoValue?.split(',')[0]?.trim().toLowerCase();
    return req.secure || forwardedProto === 'https';
  }

  private cookieOptions(maxAgeMs: number, httpOnly = true, req?: Request) {
    return {
      httpOnly,
      secure: this.isSecureRequest(req),
      sameSite: 'lax' as const,
      path: '/',
      maxAge: maxAgeMs,
    };
  }

  private clearAuthCookies(res: Response, req?: Request): void {
    const opts = {
      httpOnly: true,
      secure: this.isSecureRequest(req),
      sameSite: 'lax' as const,
      path: '/',
    };
    res.clearCookie('sidomni_access_token', opts);
    res.clearCookie('sidomni_refresh_token', opts);
    res.clearCookie('sidomni_org_id', opts);
  }

  private async listUserMemberships(userId: string): Promise<MembershipDiscoveryRow[]> {
    return this.prisma.$queryRaw<MembershipDiscoveryRow[]>`
      SELECT organization_id, organization_name, organization_slug, role_code
      FROM public.app_list_user_memberships(${userId}::uuid)
    `;
  }

  private async revokeAtProvider(accessToken: string, scope: 'local' | 'global'): Promise<void> {
    const supabaseUrl = process.env.SUPABASE_URL;
    const anonKey = process.env.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey) return;

    try {
      await fetch(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/logout?scope=${scope}`, {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${accessToken}`,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Provider logout (${scope}) failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  @Public()
  @Get('csrf')
  getCsrfToken(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const secret = process.env.CSRF_SECRET ?? '';
    const token = generateCsrfCookieValue(secret);
    res.cookie(CSRF_COOKIE_NAME, token, this.cookieOptions(12 * 3600_000, false, req));
    return { csrfToken: token };
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 900_000 } })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() body: unknown, @Req() req: Request) {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Valid email and password are required',
      });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const accountKey = `account:${createHash('sha256').update(email).digest('hex').slice(0, 32)}`;
    const ipHash = req.ip ? createHash('sha256').update(req.ip).digest('hex').slice(0, 32) : 'unknown';
    const ipKey = `ip:${ipHash}`;

    // Bounded storage: probabilistically prune expired rate-limit entries (~2% of logins)
    if (randomInt(0, 100) < 2) {
      await this.prisma.$executeRaw`
        DELETE FROM public.auth_rate_limits
        WHERE window_reset_at < NOW() - INTERVAL '1 hour'
          AND (cooldown_until IS NULL OR cooldown_until < NOW())
      `;
    }

    // Atomic pre-auth gate: reserve attempt slot BEFORE calling Supabase so simultaneous requests cannot bypass limits
    const [accPre] = await this.prisma.$queryRaw<
      Array<{ attempt_count: number; blocked: boolean }>
    >`
      INSERT INTO public.auth_rate_limits (key, attempt_count, window_reset_at, cooldown_until, updated_at)
      VALUES (${accountKey}, 1, NOW() + INTERVAL '15 minutes', NULL, NOW())
      ON CONFLICT (key) DO UPDATE SET
        attempt_count = CASE
          WHEN auth_rate_limits.window_reset_at <= NOW()
            AND (auth_rate_limits.cooldown_until IS NULL OR auth_rate_limits.cooldown_until <= NOW())
            THEN 1
          ELSE auth_rate_limits.attempt_count + 1
        END,
        window_reset_at = CASE
          WHEN auth_rate_limits.window_reset_at <= NOW()
            AND (auth_rate_limits.cooldown_until IS NULL OR auth_rate_limits.cooldown_until <= NOW())
            THEN NOW() + INTERVAL '15 minutes'
          ELSE auth_rate_limits.window_reset_at
        END,
        cooldown_until = CASE
          WHEN auth_rate_limits.cooldown_until IS NOT NULL AND auth_rate_limits.cooldown_until > NOW()
            THEN auth_rate_limits.cooldown_until
          WHEN auth_rate_limits.window_reset_at <= NOW() THEN NULL
          WHEN auth_rate_limits.attempt_count + 1 >= 5 THEN
            NOW() + LEAST(INTERVAL '15 minutes', INTERVAL '30 seconds' * POWER(2, LEAST(10, auth_rate_limits.attempt_count + 1 - 5)))
          ELSE auth_rate_limits.cooldown_until
        END,
        updated_at = NOW()
      RETURNING
        attempt_count,
        (attempt_count > 5) AS blocked
    `;

    const [ipPre] = await this.prisma.$queryRaw<Array<{ attempt_count: number; blocked: boolean }>>`
      INSERT INTO public.auth_rate_limits (key, attempt_count, window_reset_at, cooldown_until, updated_at)
      VALUES (${ipKey}, 1, NOW() + INTERVAL '15 minutes', NULL, NOW())
      ON CONFLICT (key) DO UPDATE SET
        attempt_count = CASE
          WHEN auth_rate_limits.window_reset_at <= NOW()
            AND (auth_rate_limits.cooldown_until IS NULL OR auth_rate_limits.cooldown_until <= NOW())
            THEN 1
          ELSE auth_rate_limits.attempt_count + 1
        END,
        window_reset_at = CASE
          WHEN auth_rate_limits.window_reset_at <= NOW()
            AND (auth_rate_limits.cooldown_until IS NULL OR auth_rate_limits.cooldown_until <= NOW())
            THEN NOW() + INTERVAL '15 minutes'
          ELSE auth_rate_limits.window_reset_at
        END,
        cooldown_until = CASE
          WHEN auth_rate_limits.cooldown_until IS NOT NULL AND auth_rate_limits.cooldown_until > NOW()
            THEN auth_rate_limits.cooldown_until
          WHEN auth_rate_limits.window_reset_at <= NOW() THEN NULL
          WHEN auth_rate_limits.attempt_count + 1 >= 20 THEN NOW() + INTERVAL '15 minutes'
          ELSE auth_rate_limits.cooldown_until
        END,
        updated_at = NOW()
      RETURNING
        attempt_count,
        (attempt_count > 20) AS blocked
    `;

    if (accPre?.blocked || ipPre?.blocked) {
      this.logger.warn(JSON.stringify({ eventType: 'AUTH_ACCOUNT_COOLDOWN', accountKey, ipHash }));
      throw new HttpException(
        {
          errorCode: API_ERROR_CODES.RATE_LIMITED,
          message: 'Too many failed sign-in attempts. Please try again later.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const rollbackPreAuthAttempt = async () => {
      await this.prisma.$executeRaw`
        UPDATE public.auth_rate_limits
        SET attempt_count = GREATEST(0, attempt_count - 1),
            cooldown_until = CASE
              WHEN key LIKE 'account:%' AND attempt_count - 1 < 5 THEN NULL
              WHEN key LIKE 'ip:%' AND attempt_count - 1 < 20 THEN NULL
              ELSE cooldown_until
            END,
            updated_at = NOW()
        WHERE key IN (${accountKey}, ${ipKey})
      `;
    };

    const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, '');
    const anonKey = process.env.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey) {
      await rollbackPreAuthAttempt();
      throw new ServiceUnavailableException({
        errorCode: API_ERROR_CODES.INTERNAL_ERROR,
        message: 'Authentication provider is not configured',
      });
    }

    let tokenRes: globalThis.Response;
    try {
      tokenRes = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
        },
        body: JSON.stringify({ email, password: parsed.data.password }),
      });
    } catch {
      await rollbackPreAuthAttempt();
      this.logger.error(JSON.stringify({ eventType: 'AUTH_PROVIDER_UNREACHABLE', ipHash }));
      throw new ServiceUnavailableException({
        errorCode: API_ERROR_CODES.INTERNAL_ERROR,
        message: 'Authentication provider is temporarily unavailable',
      });
    }

    if (tokenRes.status === 429) {
      await rollbackPreAuthAttempt();
      this.logger.warn(JSON.stringify({ eventType: 'AUTH_PROVIDER_RATE_LIMITED', accountKey, ipHash }));
      throw new HttpException(
        {
          errorCode: API_ERROR_CODES.RATE_LIMITED,
          message: 'Authentication service is rate limited. Please try again shortly.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (tokenRes.status >= 500) {
      await rollbackPreAuthAttempt();
      this.logger.error(
        JSON.stringify({ eventType: 'AUTH_PROVIDER_OUTAGE', statusCode: tokenRes.status, ipHash }),
      );
      throw new ServiceUnavailableException({
        errorCode: API_ERROR_CODES.INTERNAL_ERROR,
        message: 'Authentication provider is temporarily unavailable',
      });
    }

    if (!tokenRes.ok) {
      this.logger.warn(
        JSON.stringify({
          eventType: 'AUTH_LOGIN_FAILED',
          accountKey,
          ipHash,
          attemptCount: accPre?.attempt_count ?? 1,
        }),
      );
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid email or password',
      });
    }

    await this.prisma.$executeRaw`DELETE FROM public.auth_rate_limits WHERE key = ${accountKey}`;
    await this.prisma.$executeRaw`
      UPDATE public.auth_rate_limits
      SET attempt_count = GREATEST(0, attempt_count - 1), updated_at = NOW()
      WHERE key = ${ipKey}
    `;
    const tokenBody = (await tokenRes.json()) as { access_token?: string; refresh_token?: string };
    if (!tokenBody.access_token || !tokenBody.refresh_token) {
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid email or password',
      });
    }
    this.logger.log(JSON.stringify({ eventType: 'AUTH_LOGIN_SUCCESS', accountKey, ipHash }));
    return { accessToken: tokenBody.access_token, refreshToken: tokenBody.refresh_token };
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 900_000 } })
  @Post('session')
  @HttpCode(HttpStatus.OK)
  async createOrRefreshSession(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const parsed = sessionExchangeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid session request',
      });
    }

    const claims = await this.jwtVerifier.verifyAccessToken(parsed.data.accessToken);
    const memberships = await this.listUserMemberships(claims.userId);

    if (memberships.length === 0) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
        message: 'No active organization membership found',
      });
    }

    const targetMembership = parsed.data.organizationId
      ? memberships.find((m) => m.organization_id === parsed.data.organizationId)
      : memberships[0];

    if (!targetMembership) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
        message: 'Requested organization membership not found',
      });
    }

    const maxHours = Number(process.env.SESSION_MAX_LIFETIME_HOURS ?? 12);
    const now = new Date();
    const initialExpiresAt = new Date(now.getTime() + maxHours * 3600_000);
    const ipHash = req.ip ? createHash('sha256').update(req.ip).digest('hex') : null;

    const sessionRecord = await this.prisma.runInTenant(targetMembership.organization_id, async (tx) => {
      const existing = await tx.userSession.findUnique({
        where: { providerSessionId: claims.providerSessionId },
      });

      if (existing) {
        if (existing.status === 'REVOKED' || existing.revokedAt !== null) {
          throw new UnauthorizedException({
            errorCode: API_ERROR_CODES.SESSION_REVOKED,
            message: 'Revoked session cannot be reactivated',
          });
        }
        if (existing.status === 'EXPIRED' || existing.expiresAt <= now) {
          if (existing.status !== 'EXPIRED') {
            await tx.userSession.update({
              where: { id: existing.id },
              data: { status: 'EXPIRED' },
            });
          }
          return { rejected: 'EXPIRED' as const };
        }

        const idleMinutes = MFA_REQUIRED_ROLES.has(targetMembership.role_code as RoleCode)
          ? Number(process.env.SESSION_PRIVILEGED_IDLE_TIMEOUT_MINUTES ?? 15)
          : Number(process.env.SESSION_IDLE_TIMEOUT_MINUTES ?? 30);
        if (existing.lastActivityAt.getTime() + idleMinutes * 60_000 <= now.getTime()) {
          await tx.userSession.update({
            where: { id: existing.id },
            data: { status: 'REVOKED', revokedAt: now, revokedReason: 'IDLE_TIMEOUT' },
          });
          return { rejected: 'IDLE_TIMEOUT' as const };
        }

        // Active refresh: NEVER extend expiresAt and NEVER reset stepUpVerifiedAt
        if (claims.aal === 'aal2') {
          await tx.userProfile.updateMany({
            where: { id: claims.userId, mfaEnrolled: false },
            data: { mfaEnrolled: true },
          });
        }
        return tx.userSession.update({
          where: { id: existing.id },
          data: {
            aal: claims.aal,
            lastActivityAt: now,
          },
        });
      }

      if (claims.aal === 'aal2') {
        await tx.userProfile.updateMany({
          where: { id: claims.userId, mfaEnrolled: false },
          data: { mfaEnrolled: true },
        });
      }
      return tx.userSession.create({
        data: {
          organizationId: targetMembership.organization_id,
          userId: claims.userId,
          providerSessionId: claims.providerSessionId,
          status: 'ACTIVE',
          aal: claims.aal,
          authTime: claims.issuedAt,
          stepUpVerifiedAt: claims.aal === 'aal2' ? now : null,
          expiresAt: initialExpiresAt,
          ipHash,
          userAgent: (req.header('user-agent') ?? '').slice(0, 255),
        },
      });
    });

    if ('rejected' in sessionRecord) {
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.SESSION_EXPIRED,
        message:
          sessionRecord.rejected === 'IDLE_TIMEOUT'
            ? 'Session expired due to inactivity; please sign in again'
            : 'Session has expired; please sign in again',
      });
    }
    if (!('id' in sessionRecord)) {
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.SESSION_EXPIRED,
        message: 'Session is no longer valid',
      });
    }

    const remainingMs = Math.max(60_000, sessionRecord.expiresAt.getTime() - now.getTime());
    res.cookie('sidomni_access_token', parsed.data.accessToken, this.cookieOptions(remainingMs, true, req));
    if (parsed.data.refreshToken) {
      res.cookie(
        'sidomni_refresh_token',
        parsed.data.refreshToken,
        this.cookieOptions(remainingMs, true, req),
      );
    }
    res.cookie('sidomni_org_id', targetMembership.organization_id, this.cookieOptions(remainingMs, true, req));

    return {
      userId: claims.userId,
      organizationId: targetMembership.organization_id,
      role: targetMembership.role_code,
      aal: claims.aal,
      expiresAt: sessionRecord.expiresAt.toISOString(),
    };
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 900_000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refreshSession(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    const refreshToken = cookies?.sidomni_refresh_token;
    const requestedOrgId = req.header('x-organization-id') ?? cookies?.sidomni_org_id;

    if (!refreshToken) {
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.UNAUTHORIZED,
        message: 'Refresh token is missing',
      });
    }

    const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, '');
    const anonKey = process.env.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey) {
      throw new ServiceUnavailableException({
        errorCode: API_ERROR_CODES.INTERNAL_ERROR,
        message: 'Authentication provider is not configured',
      });
    }

    let tokenRes: globalThis.Response;
    try {
      tokenRes = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
        },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
    } catch {
      throw new ServiceUnavailableException({
        errorCode: API_ERROR_CODES.INTERNAL_ERROR,
        message: 'Authentication provider is temporarily unavailable',
      });
    }

    if (!tokenRes.ok) {
      this.clearAuthCookies(res, req);
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.SESSION_EXPIRED,
        message: 'Session refresh failed; please sign in again',
      });
    }

    const tokenBody = (await tokenRes.json()) as { access_token?: string; refresh_token?: string };
    if (!tokenBody.access_token) {
      this.clearAuthCookies(res, req);
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.SESSION_EXPIRED,
        message: 'Session refresh failed; please sign in again',
      });
    }

    const claims = await this.jwtVerifier.verifyAccessToken(tokenBody.access_token);
    const memberships = await this.listUserMemberships(claims.userId);
    if (memberships.length === 0) {
      this.clearAuthCookies(res, req);
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
        message: 'No active organization membership found',
      });
    }

    const targetMembership = requestedOrgId
      ? memberships.find((m) => m.organization_id === requestedOrgId)
      : memberships[0];

    if (!targetMembership) {
      this.clearAuthCookies(res, req);
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
        message: 'Requested organization membership not found',
      });
    }

    const now = new Date();
    const sessionRecord = await this.prisma.runInTenant(targetMembership.organization_id, async (tx) => {
      const existing = await tx.userSession.findUnique({
        where: { providerSessionId: claims.providerSessionId },
      });

      if (!existing || existing.userId !== claims.userId) {
        return { rejected: 'NOT_FOUND' as const };
      }
      if (existing.status === 'REVOKED' || existing.revokedAt !== null) {
        return { rejected: 'REVOKED' as const };
      }
      if (existing.status === 'EXPIRED' || existing.expiresAt <= now) {
        if (existing.status !== 'EXPIRED') {
          await tx.userSession.update({
            where: { id: existing.id },
            data: { status: 'EXPIRED' },
          });
        }
        return { rejected: 'EXPIRED' as const };
      }

      const idleMinutes = MFA_REQUIRED_ROLES.has(targetMembership.role_code as RoleCode)
        ? Number(process.env.SESSION_PRIVILEGED_IDLE_TIMEOUT_MINUTES ?? 15)
        : Number(process.env.SESSION_IDLE_TIMEOUT_MINUTES ?? 30);
      if (existing.lastActivityAt.getTime() + idleMinutes * 60_000 <= now.getTime()) {
        await tx.userSession.update({
          where: { id: existing.id },
          data: { status: 'REVOKED', revokedAt: now, revokedReason: 'IDLE_TIMEOUT' },
        });
        return { rejected: 'IDLE_TIMEOUT' as const };
      }

      // Refresh NEVER extends expiresAt and NEVER resets stepUpVerifiedAt
      return tx.userSession.update({
        where: { id: existing.id },
        data: { aal: claims.aal, lastActivityAt: now },
      });
    });

    if ('rejected' in sessionRecord) {
      this.clearAuthCookies(res, req);
      throw new UnauthorizedException({
        errorCode:
          sessionRecord.rejected === 'REVOKED'
            ? API_ERROR_CODES.SESSION_REVOKED
            : API_ERROR_CODES.SESSION_EXPIRED,
        message: 'Session is no longer valid; please sign in again',
      });
    }

    const remainingMs = Math.max(60_000, sessionRecord.expiresAt.getTime() - now.getTime());
    res.cookie('sidomni_access_token', tokenBody.access_token, this.cookieOptions(remainingMs, true, req));
    if (tokenBody.refresh_token) {
      res.cookie('sidomni_refresh_token', tokenBody.refresh_token, this.cookieOptions(remainingMs, true, req));
    }
    res.cookie('sidomni_org_id', targetMembership.organization_id, this.cookieOptions(remainingMs, true, req));

    return {
      userId: claims.userId,
      organizationId: targetMembership.organization_id,
      role: targetMembership.role_code,
      aal: claims.aal,
      expiresAt: sessionRecord.expiresAt.toISOString(),
    };
  }

  private async verifyTotpWithProvider(
    accessToken: string,
    factorId: string,
    code: string,
  ): Promise<string> {
    const supabaseUrl = process.env.SUPABASE_URL;
    const anonKey = process.env.SUPABASE_ANON_KEY;
    if (!supabaseUrl || !anonKey) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.MFA_REQUIRED,
        message: 'Identity provider is not configured for MFA verification',
      });
    }

    const baseUrl = supabaseUrl.replace(/\/+$/, '');
    const headers = {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${accessToken}`,
    };

    const chalRes = await fetch(`${baseUrl}/auth/v1/factors/${encodeURIComponent(factorId)}/challenge`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    if (!chalRes.ok) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.MFA_REQUIRED,
        message: 'Unable to initiate MFA challenge with identity provider',
      });
    }
    const chalData = (await chalRes.json()) as { id?: string };
    if (!chalData.id) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.MFA_REQUIRED,
        message: 'Invalid MFA challenge response from identity provider',
      });
    }

    const verRes = await fetch(`${baseUrl}/auth/v1/factors/${encodeURIComponent(factorId)}/verify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ challenge_id: chalData.id, code }),
    });
    if (!verRes.ok) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.MFA_REQUIRED,
        message: 'Invalid TOTP verification code',
      });
    }
    const verData = (await verRes.json()) as { access_token?: string };
    if (!verData.access_token) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.MFA_REQUIRED,
        message: 'Provider did not return an aal2 access token',
      });
    }
    return verData.access_token;
  }

  @Post('step-up/challenge')
  @HttpCode(HttpStatus.OK)
  async createStepUpChallenge(@Req() req: AuthenticatedRequest) {
    const auth = getAuthContext(req);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 120_000);

    const challenge = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      return tx.stepUpChallenge.create({
        data: {
          organizationId: auth.organizationId,
          userId: auth.userId,
          sessionId: auth.sessionId,
          expiresAt,
        },
      });
    });

    return {
      challengeId: challenge.id,
      expiresAt: challenge.expiresAt.toISOString(),
    };
  }

  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @Post('step-up')
  @HttpCode(HttpStatus.OK)
  async verifyStepUp(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const parsed = stepUpSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid step-up payload (challengeId, factorId, and 6-digit TOTP code required)',
      });
    }

    const auth = getAuthContext(req);
    const challengeNow = new Date();

    const consumed = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      return tx.stepUpChallenge.updateMany({
        where: {
          id: parsed.data.challengeId,
          organizationId: auth.organizationId,
          userId: auth.userId,
          sessionId: auth.sessionId,
          consumedAt: null,
          expiresAt: { gt: challengeNow },
        },
        data: { consumedAt: challengeNow },
      });
    });

    if (consumed.count !== 1) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.RECENT_AUTH_REQUIRED,
        message: 'Step-up challenge is invalid, expired, or already used',
      });
    }

    const freshAal2Token = await this.verifyTotpWithProvider(
      auth.accessToken,
      parsed.data.factorId,
      parsed.data.code,
    );
    const claims = await this.jwtVerifier.verifyAccessToken(freshAal2Token);
    const verifiedAt = new Date();

    if (claims.userId !== auth.userId || claims.providerSessionId !== auth.providerSessionId) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Verified MFA session does not match active user session',
      });
    }

    if (claims.aal !== 'aal2') {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.MFA_REQUIRED,
        message: 'Step-up verification requires MFA (aal2)',
      });
    }

    const idleMinutes = MFA_REQUIRED_ROLES.has(auth.role)
      ? Number(process.env.SESSION_PRIVILEGED_IDLE_TIMEOUT_MINUTES ?? 15)
      : Number(process.env.SESSION_IDLE_TIMEOUT_MINUTES ?? 30);
    const minLastActivityAt = new Date(verifiedAt.getTime() - idleMinutes * 60_000);

    const updatedSession = await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const updated = await tx.userSession.updateMany({
        where: {
          id: auth.sessionId,
          organizationId: auth.organizationId,
          userId: auth.userId,
          status: 'ACTIVE',
          revokedAt: null,
          expiresAt: { gt: verifiedAt },
          lastActivityAt: { gt: minLastActivityAt },
        },
        data: { stepUpVerifiedAt: verifiedAt, aal: 'aal2', lastActivityAt: verifiedAt },
      });
      if (updated.count !== 1) {
        throw new UnauthorizedException({
          errorCode: API_ERROR_CODES.SESSION_EXPIRED,
          message: 'Session is no longer active',
        });
      }
      await tx.userProfile.updateMany({
        where: { id: auth.userId, mfaEnrolled: false },
        data: { mfaEnrolled: true },
      });
      const sess = await tx.userSession.findUniqueOrThrow({
        where: { id: auth.sessionId },
        select: { expiresAt: true },
      });
      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'STEP_UP_VERIFIED',
          resourceType: 'user_session',
          resourceId: auth.sessionId,
          correlationId: req.correlationId ?? 'unknown',
        },
      });
      return sess;
    });

    const remainingMs = Math.max(60_000, updatedSession.expiresAt.getTime() - verifiedAt.getTime());
    res.cookie('sidomni_access_token', freshAal2Token, this.cookieOptions(remainingMs, true, req));

    return { status: 'step_up_verified', stepUpVerifiedAt: verifiedAt.toISOString() };
  }

  @Get('me')
  async me(@Req() req: AuthenticatedRequest) {
    const auth = getAuthContext(req);
    const memberships = await this.listUserMemberships(auth.userId);

    return {
      userId: auth.userId,
      email: auth.email,
      activeOrganizationId: auth.organizationId,
      role: auth.role,
      permissions: auth.permissions,
      aal: auth.aal,
      stepUpVerifiedAt: auth.stepUpVerifiedAt?.toISOString() ?? null,
      organizations: memberships.map((m) => ({
        id: m.organization_id,
        name: m.organization_name,
        slug: m.organization_slug,
        role: m.role_code,
      })),
    };
  }

  @Post('switch-org')
  @HttpCode(HttpStatus.OK)
  async switchOrg(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const parsed = switchOrgSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid organization ID',
      });
    }

    const auth = getAuthContext(req);
    const targetOrgId = parsed.data.organizationId;

    try {
      const rows = await this.prisma.$queryRaw<Array<{ role_code: string }>>`
        SELECT role_code
        FROM public.app_switch_session_org(
          ${auth.sessionId}::uuid,
          ${auth.userId}::uuid,
          ${targetOrgId}::uuid,
          ${req.correlationId ?? 'unknown'}::varchar
        )
      `;
      const roleCodeRaw = rows[0]?.role_code;
      if (!roleCodeRaw) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
          message: 'Not an active member of target organization',
        });
      }
      const newRole = roleCodeRaw as RoleCode;

      const isPrivileged = MFA_REQUIRED_ROLES.has(newRole);
      const maxHours = isPrivileged
        ? Number(process.env.PRIVILEGED_SESSION_MAX_HOURS ?? 8)
        : Number(process.env.SESSION_MAX_LIFETIME_HOURS ?? 12);
      res.cookie('sidomni_org_id', targetOrgId, this.cookieOptions(maxHours * 3600_000, true, req));

      return {
        organizationId: targetOrgId,
        role: newRole,
        requiresMfa: MFA_REQUIRED_ROLES.has(newRole),
        aal: auth.aal,
      };
    } catch (err) {
      if (err instanceof ForbiddenException) throw err;
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
        message: 'Organization switch denied',
      });
    }
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    const auth = getAuthContext(req);
    await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      await tx.userSession.update({
        where: { id: auth.sessionId },
        data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'USER_LOGOUT' },
      });
      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'USER_LOGOUT',
          resourceType: 'user_session',
          resourceId: auth.sessionId,
          correlationId: req.correlationId ?? 'unknown',
        },
      });
    });

    await this.revokeAtProvider(auth.accessToken, 'local');
    this.clearAuthCookies(res, req);
    return { status: 'logged_out' };
  }

  @RequirePermissions('session:revoke_all')
  @RequireRecentAuth()
  @Post('sessions/revoke-all')
  @HttpCode(HttpStatus.OK)
  async revokeAllSessions(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const auth = getAuthContext(req);
    await this.prisma.runInTenant(auth.organizationId, async (tx) => {
      await tx.userSession.updateMany({
        where: { userId: auth.userId, status: 'ACTIVE' },
        data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'REVOKE_ALL_DEVICES' },
      });
      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'SESSIONS_REVOKED_ALL',
          resourceType: 'user_session',
          correlationId: req.correlationId ?? 'unknown',
        },
      });
    });

    await this.revokeAtProvider(auth.accessToken, 'global');
    this.clearAuthCookies(res, req);
    return { status: 'all_sessions_revoked' };
  }

  @Public()
  @Throttle({ default: { limit: 3, ttl: 3_600_000 } })
  @Post('onboarding')
  async onboardFirstOwner(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const expectedToken = process.env.OWNER_ONBOARDING_TOKEN;
    if (!expectedToken) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.ONBOARDING_CLOSED,
        message: 'First-owner onboarding is disabled',
      });
    }

    const parsed = onboardingSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid onboarding payload',
      });
    }

    const providedBuf = Buffer.from(parsed.data.onboardingToken, 'utf8');
    const expectedBuf = Buffer.from(expectedToken, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid onboarding token',
      });
    }

    const claims = await this.jwtVerifier.verifyAccessToken(parsed.data.accessToken);
    if (!claims.email || !claims.emailVerified) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Verified email claim is required for onboarding',
      });
    }

    if (claims.aal !== 'aal2') {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.MFA_REQUIRED,
        message: 'Organization Owner onboarding requires enrolled TOTP MFA (aal2)',
      });
    }

    try {
      const rows = await this.prisma.$queryRaw<
        Array<{ organization_id: string; organization_slug: string }>
      >`
        SELECT organization_id, organization_slug
        FROM public.app_onboard_first_organization(
          ${claims.userId}::uuid,
          ${claims.email}::varchar,
          ${parsed.data.fullName}::varchar,
          ${parsed.data.organizationName}::varchar,
          ${parsed.data.organizationSlug}::varchar,
          ${req.correlationId ?? 'unknown'}::varchar
        )
      `;
      const created = rows[0];
      if (!created) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.ONBOARDING_CLOSED,
          message: 'Onboarding failed',
        });
      }

      return {
        organizationId: created.organization_id,
        slug: created.organization_slug,
        role: 'ORG_OWNER',
      };
    } catch (err) {
      if (err instanceof ForbiddenException || err instanceof BadRequestException) throw err;
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('ONBOARDING_CLOSED')) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.ONBOARDING_CLOSED,
          message: 'Initial organization already provisioned',
        });
      }
      throw err;
    }
  }
}
