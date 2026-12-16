import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  API_ERROR_CODES,
  hasPermission,
  requiresMfa,
  requiresRecentAuth,
  type PermissionCode,
} from '@sidomni/shared';
import type { AuthenticatedRequest } from './auth.guard';
import {
  IS_PUBLIC_KEY,
  REQUIRED_PERMISSIONS_KEY,
  REQUIRE_RECENT_AUTH_KEY,
} from './decorators';

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const auth = req.auth;
    if (!auth) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Access denied',
      });
    }

    const requiredPerms =
      this.reflector.getAllAndOverride<PermissionCode[] | undefined>(REQUIRED_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    for (const perm of requiredPerms) {
      if (!hasPermission(auth.role, perm)) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.FORBIDDEN,
          message: 'Insufficient permissions for this operation',
        });
      }
    }

    if (requiresMfa(auth.role, requiredPerms) && auth.aal !== 'aal2') {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.MFA_REQUIRED,
        message: 'Two-factor authentication (aal2) is required',
      });
    }

    const explicitRecentAuth = this.reflector.getAllAndOverride<boolean>(REQUIRE_RECENT_AUTH_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (explicitRecentAuth || requiresRecentAuth(requiredPerms)) {
      const windowMinutes = Number(process.env.RECENT_AUTH_WINDOW_MINUTES ?? 10);
      if (!auth.stepUpVerifiedAt) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.RECENT_AUTH_REQUIRED,
          message: 'Recent authentication is required for this sensitive operation',
        });
      }
      const ageMs = Date.now() - auth.stepUpVerifiedAt.getTime();
      if (ageMs > windowMinutes * 60_000) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.RECENT_AUTH_REQUIRED,
          message: 'Recent authentication window has expired; please re-authenticate',
        });
      }
    }

    return true;
  }
}
