import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  API_ERROR_CODES,
  MFA_REQUIRED_ROLES,
  ROLE_PERMISSIONS,
  type PermissionCode,
  type RoleCode,
} from '@sidomni/shared';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { IS_PUBLIC_KEY } from './decorators';
import { JwtVerifierService } from './jwt-verifier.service';

export interface AuthContext {
  userId: string;
  email: string;
  organizationId: string;
  role: RoleCode;
  permissions: readonly PermissionCode[];
  aal: 'aal1' | 'aal2';
  stepUpVerifiedAt: Date | null;
  sessionId: string;
  providerSessionId: string;
  accessToken: string;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthContext;
  correlationId?: string;
}

export function getAuthContext(req: AuthenticatedRequest): AuthContext {
  if (!req.auth) {
    throw new UnauthorizedException({
      errorCode: API_ERROR_CODES.UNAUTHORIZED,
      message: 'Authentication context missing',
    });
  }
  return req.auth;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(JwtVerifierService) private readonly jwtVerifier: JwtVerifierService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractToken(req);
    if (!token) {
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.UNAUTHORIZED,
        message: 'Authentication required',
      });
    }

    const claims = await this.jwtVerifier.verifyAccessToken(token);
    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    const requestedOrgId = req.header('x-organization-id') ?? cookies?.sidomni_org_id;

    if (!requestedOrgId) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.ORG_CONTEXT_MISSING,
        message: 'Active organization context is required',
      });
    }

    const now = new Date();
    const result = await this.prisma.runInTenant(requestedOrgId, async (tx) => {
      const session = await tx.userSession.findUnique({
        where: { providerSessionId: claims.providerSessionId },
      });

      if (!session || session.userId !== claims.userId || session.organizationId !== requestedOrgId) {
        throw new UnauthorizedException({
          errorCode: API_ERROR_CODES.UNAUTHORIZED,
          message: 'Active session not found',
        });
      }

      if (session.status === 'REVOKED' || session.revokedAt !== null) {
        throw new UnauthorizedException({
          errorCode: API_ERROR_CODES.SESSION_REVOKED,
          message: 'Session has been revoked',
        });
      }

      if (session.status === 'EXPIRED' || session.expiresAt <= now) {
        if (session.status !== 'EXPIRED') {
          await tx.userSession.update({
            where: { id: session.id },
            data: { status: 'EXPIRED' },
          });
        }
        return { rejected: 'EXPIRED' as const };
      }

      const membership = await tx.orgMembership.findUnique({
        where: {
          organizationId_userId: {
            organizationId: requestedOrgId,
            userId: claims.userId,
          },
        },
        include: { role: true, user: true },
      });

      if (!membership || !membership.isActive || !membership.user.isActive) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
          message: 'Organization membership is inactive or unauthorized',
        });
      }

      const roleCode = membership.role.code as RoleCode;
      const idleMinutes = MFA_REQUIRED_ROLES.has(roleCode)
        ? Number(process.env.SESSION_PRIVILEGED_IDLE_TIMEOUT_MINUTES ?? 15)
        : Number(process.env.SESSION_IDLE_TIMEOUT_MINUTES ?? 30);

      const idleCutoff = new Date(session.lastActivityAt.getTime() + idleMinutes * 60_000);
      if (idleCutoff <= now) {
        await tx.userSession.update({
          where: { id: session.id },
          data: { status: 'REVOKED', revokedAt: now, revokedReason: 'IDLE_TIMEOUT' },
        });
        return { rejected: 'IDLE_TIMEOUT' as const };
      }

      // Bind assurance strictly to the verified active JWT (never inherit stale DB aal2)
      await tx.userSession.update({
        where: { id: session.id },
        data: { lastActivityAt: now, aal: claims.aal },
      });

      return {
        rejected: null,
        sessionId: session.id,
        role: roleCode,
        aal: claims.aal,
        stepUpVerifiedAt: session.stepUpVerifiedAt,
      };
    });

    if (result.rejected === 'EXPIRED') {
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.SESSION_EXPIRED,
        message: 'Session has expired',
      });
    }
    if (result.rejected === 'IDLE_TIMEOUT') {
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.SESSION_EXPIRED,
        message: 'Session expired due to inactivity',
      });
    }

    req.auth = {
      userId: claims.userId,
      email: claims.email,
      organizationId: requestedOrgId,
      role: result.role,
      permissions: ROLE_PERMISSIONS[result.role],
      aal: result.aal,
      stepUpVerifiedAt: result.stepUpVerifiedAt,
      sessionId: result.sessionId,
      providerSessionId: claims.providerSessionId,
      accessToken: token,
    };

    return true;
  }

  private extractToken(req: Request): string | null {
    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    const cookieToken = cookies?.sidomni_access_token;
    if (cookieToken) return cookieToken;
    const authHeader = req.header('authorization');
    if (authHeader?.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    return null;
  }
}
