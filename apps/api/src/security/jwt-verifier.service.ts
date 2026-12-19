import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { API_ERROR_CODES } from '@sidomni/shared';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface VerifiedJwtClaims {
  userId: string;
  email: string;
  emailVerified: boolean;
  providerSessionId: string;
  aal: 'aal1' | 'aal2';
  latestTotpAuthAt: Date | null;
  issuedAt: Date;
  expiresAt: Date;
}

@Injectable()
export class JwtVerifierService {
  private readonly logger = new Logger(JwtVerifierService.name);
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
  private cachedJwksUrl: string | null = null;

  private getExpectedIssuer(): string {
    const supabaseUrl = process.env.SUPABASE_URL;
    if (!supabaseUrl) {
      throw new Error('SUPABASE_URL is required for JWT issuer verification');
    }
    return `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
  }

  private getJwks(): ReturnType<typeof createRemoteJWKSet> | null {
    const jwksUrl =
      process.env.SUPABASE_JWKS_URL ??
      (process.env.SUPABASE_URL
        ? `${process.env.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/.well-known/jwks.json`
        : undefined);
    if (!jwksUrl) return null;
    if (!this.jwks || this.cachedJwksUrl !== jwksUrl) {
      this.jwks = createRemoteJWKSet(new URL(jwksUrl));
      this.cachedJwksUrl = jwksUrl;
    }
    return this.jwks;
  }

  async verifyAccessToken(token: string): Promise<VerifiedJwtClaims> {
    try {
      const issuer = this.getExpectedIssuer();
      const audience = 'authenticated';
      const jwks = this.getJwks();
      const legacySecret = process.env.SUPABASE_JWT_SECRET;

      let payload: JWTPayload;
      if (legacySecret && process.env.SUPABASE_USE_LEGACY_HS256 === 'true') {
        // Legacy symmetric HS256 mode (only when explicitly opted in for older Supabase projects)
        const result = await jwtVerify(token, new TextEncoder().encode(legacySecret), {
          issuer,
          audience,
          algorithms: ['HS256'],
          clockTolerance: 30,
        });
        payload = result.payload;
      } else if (jwks) {
        // Preferred asymmetric JWKS verification (supports automatic kid key rotation)
        const result = await jwtVerify(token, jwks, {
          issuer,
          audience,
          algorithms: ['ES256', 'RS256'],
          clockTolerance: 30,
        });
        payload = result.payload;
      } else {
        throw new Error('No JWT verification mechanism configured');
      }

      if (typeof payload.sub !== 'string' || !UUID_REGEX.test(payload.sub)) {
        throw new UnauthorizedException({
          errorCode: API_ERROR_CODES.UNAUTHORIZED,
          message: 'Invalid token subject',
        });
      }

      if (payload.role !== 'authenticated') {
        throw new UnauthorizedException({
          errorCode: API_ERROR_CODES.UNAUTHORIZED,
          message: 'Invalid token role',
        });
      }

      if (typeof payload.exp !== 'number' || typeof payload.iat !== 'number') {
        throw new UnauthorizedException({
          errorCode: API_ERROR_CODES.UNAUTHORIZED,
          message: 'Missing required token timestamps',
        });
      }

      if (typeof payload.session_id !== 'string' || payload.session_id.trim().length < 8) {
        throw new UnauthorizedException({
          errorCode: API_ERROR_CODES.UNAUTHORIZED,
          message: 'Missing provider session identifier',
        });
      }

      if (payload.aal !== undefined && payload.aal !== 'aal1' && payload.aal !== 'aal2') {
        throw new UnauthorizedException({
          errorCode: API_ERROR_CODES.UNAUTHORIZED,
          message: 'Invalid authenticator assurance level',
        });
      }

      const aal: 'aal1' | 'aal2' = payload.aal === 'aal2' ? 'aal2' : 'aal1';
      const appMeta =
        typeof payload.app_metadata === 'object' && payload.app_metadata !== null
          ? (payload.app_metadata as Record<string, unknown>)
          : {};
      // Never trust user-editable user_metadata for email verification; use provider-controlled claims only
      const emailVerified = Boolean(
        payload.email_confirmed_at ??
          (typeof appMeta.email_verified === 'boolean' ? appMeta.email_verified : undefined),
      );
      const amrList = Array.isArray(payload.amr) ? payload.amr : [];
      let latestTotpSec: number | null = null;
      for (const entry of amrList) {
        if (
          typeof entry === 'object' &&
          entry !== null &&
          (entry as Record<string, unknown>).method === 'totp' &&
          typeof (entry as Record<string, unknown>).timestamp === 'number'
        ) {
          const ts = (entry as Record<string, unknown>).timestamp as number;
          if (latestTotpSec === null || ts > latestTotpSec) {
            latestTotpSec = ts;
          }
        }
      }

      return {
        userId: payload.sub,
        email: typeof payload.email === 'string' ? payload.email : '',
        emailVerified,
        providerSessionId: payload.session_id,
        aal,
        latestTotpAuthAt: latestTotpSec !== null ? new Date(latestTotpSec * 1000) : null,
        issuedAt: new Date(payload.iat * 1000),
        expiresAt: new Date(payload.exp * 1000),
      };
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      const errCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? String(err.code)
          : err instanceof Error
            ? err.name
            : 'UNKNOWN';
      this.logger.warn(JSON.stringify({ eventType: 'JWT_VERIFICATION_FAILED', errCode }));
      throw new UnauthorizedException({
        errorCode: API_ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid or expired authentication token',
      });
    }
  }
}
