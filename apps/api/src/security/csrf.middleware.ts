import { ForbiddenException, Injectable, NestMiddleware } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { API_ERROR_CODES } from '@sidomni/shared';
import type { NextFunction, Request, Response } from 'express';

export const CSRF_COOKIE_NAME = 'sidomni_csrf';
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function signCsrfToken(nonce: string, secret: string): string {
  const sig = createHmac('sha256', secret).update(nonce).digest('hex');
  return `${nonce}.${sig}`;
}

export function verifyCsrfToken(token: string, secret: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [nonce, sig] = parts;
  if (!nonce || !sig) return false;
  const expected = createHmac('sha256', secret).update(nonce).digest('hex');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return timingSafeEqual(sigBuf, expBuf);
}

export function generateCsrfCookieValue(secret: string): string {
  const nonce = randomBytes(24).toString('hex');
  return signCsrfToken(nonce, secret);
}

@Injectable()
export class CsrfMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    // Only enforce CSRF when cookie-based auth is present or no Bearer header is used
    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    const hasBearer = req.header('authorization')?.startsWith('Bearer ');
    const hasCookieSession = Boolean(cookies?.sidomni_access_token);
    if (!hasCookieSession && (hasBearer || req.originalUrl.startsWith('/api/v1/webhooks/'))) {
      next();
      return;
    }

    const secret = process.env.CSRF_SECRET;
    if (!secret) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.CSRF_INVALID,
        message: 'CSRF protection misconfigured',
      });
    }
    const cookieToken = cookies?.[CSRF_COOKIE_NAME];
    const headerToken = req.header('x-csrf-token');

    if (!cookieToken || !headerToken || cookieToken !== headerToken || !verifyCsrfToken(headerToken, secret)) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.CSRF_INVALID,
        message: 'Invalid or missing CSRF token',
      });
    }

    // Strict Origin check when Origin header is present
    const origin = req.header('origin');
    const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? 'http://localhost:3000')
      .split(',')
      .map((s) => s.trim());

    if (origin && !allowedOrigins.includes(origin)) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.CSRF_INVALID,
        message: 'Origin not allowed',
      });
    }

    next();
  }
}
