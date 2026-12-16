import { UnauthorizedException } from '@nestjs/common';
import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JwtVerifierService } from '../jwt-verifier.service';

describe('JwtVerifierService strict verification', () => {
  const secret = 'test-hs256-secret-at-least-32-characters-long';
  const secretKey = new TextEncoder().encode(secret);
  const validSub = '123e4567-e89b-12d3-a456-426614174000';
  const issuer = 'https://example-dev.supabase.co/auth/v1';

  beforeEach(() => {
    process.env.SUPABASE_URL = 'https://example-dev.supabase.co';
    process.env.SUPABASE_JWT_SECRET = secret;
    process.env.SUPABASE_USE_LEGACY_HS256 = 'true';
  });

  afterEach(() => {
    delete process.env.SUPABASE_USE_LEGACY_HS256;
  });

  async function signToken(
    claims: Record<string, unknown>,
    opts: { alg?: string; iss?: string; aud?: string; exp?: number | string | null } = {},
  ) {
    const builder = new SignJWT(claims)
      .setProtectedHeader({ alg: opts.alg ?? 'HS256' })
      .setIssuedAt()
      .setIssuer(opts.iss ?? issuer)
      .setAudience(opts.aud ?? 'authenticated');

    if (opts.exp !== null) {
      builder.setExpirationTime(opts.exp ?? '10m');
    }
    return builder.sign(secretKey);
  }

  it('accepts a valid token with required claims', async () => {
    const svc = new JwtVerifierService();
    const token = await signToken({
      sub: validSub,
      email: 'owner@sidomni.in',
      role: 'authenticated',
      session_id: 'sess-uuid-12345678',
      aal: 'aal2',
    });

    const claims = await svc.verifyAccessToken(token);
    expect(claims.userId).toBe(validSub);
    expect(claims.providerSessionId).toBe('sess-uuid-12345678');
    expect(claims.aal).toBe('aal2');
  });

  it('rejects wrong issuer and wrong audience', async () => {
    const svc = new JwtVerifierService();
    const badIss = await signToken(
      { sub: validSub, role: 'authenticated', session_id: 'sess-12345678' },
      { iss: 'https://evil.supabase.co/auth/v1' },
    );
    const badAud = await signToken(
      { sub: validSub, role: 'authenticated', session_id: 'sess-12345678' },
      { aud: 'anon' },
    );

    await expect(svc.verifyAccessToken(badIss)).rejects.toThrow(UnauthorizedException);
    await expect(svc.verifyAccessToken(badAud)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects missing expiration, expired tokens, missing session_id, and unsupported alg', async () => {
    const svc = new JwtVerifierService();
    const noExp = await signToken(
      { sub: validSub, role: 'authenticated', session_id: 'sess-12345678' },
      { exp: null },
    );
    const expired = await signToken(
      { sub: validSub, role: 'authenticated', session_id: 'sess-12345678' },
      { exp: Math.floor(Date.now() / 1000) - 60 },
    );
    const noSession = await signToken({ sub: validSub, role: 'authenticated' });
    const badAlg = await signToken(
      { sub: validSub, role: 'authenticated', session_id: 'sess-12345678' },
      { alg: 'HS384' },
    );

    await expect(svc.verifyAccessToken(noExp)).rejects.toThrow(UnauthorizedException);
    await expect(svc.verifyAccessToken(expired)).rejects.toThrow(UnauthorizedException);
    await expect(svc.verifyAccessToken(noSession)).rejects.toThrow(UnauthorizedException);
    await expect(svc.verifyAccessToken(badAlg)).rejects.toThrow(UnauthorizedException);
  });
});
