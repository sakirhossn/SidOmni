import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as loginFallbackGet, POST as loginFallbackPost } from '../app/api/auth/login/route';
import { getApiUrl } from '../lib/api-client';
import { getSafeRedirectPath } from '../lib/auth-redirect';
import { buildCspHeader } from '../lib/csp';

describe('Authentication Security Controls', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('CSP Isolation (buildCspHeader)', () => {
    it('never permits unsafe-eval in production', () => {
      const csp = buildCspHeader({
        nonce: 'test-nonce-123',
        isDev: false,
        supabaseUrl: 'https://example.supabase.co',
      });

      expect(csp).toContain("script-src 'self' 'nonce-test-nonce-123'");
      expect(csp).not.toContain("'unsafe-eval'");
      expect(csp).toContain("form-action 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("connect-src 'self' https://example.supabase.co");
    });

    it('permits unsafe-eval only in development for Next.js Turbopack HMR', () => {
      const csp = buildCspHeader({
        nonce: 'dev-nonce-456',
        isDev: true,
        supabaseUrl: 'https://example.supabase.co',
      });

      expect(csp).toContain("script-src 'self' 'nonce-dev-nonce-456' 'unsafe-eval'");
      expect(csp).toContain("form-action 'self'");
    });
  });

  describe('Validated Redirect Destinations (getSafeRedirectPath)', () => {
    it('allows safe relative app paths', () => {
      expect(getSafeRedirectPath('/overview')).toBe('/overview');
      expect(getSafeRedirectPath('/catalogue?tab=active')).toBe('/catalogue?tab=active');
      expect(getSafeRedirectPath('/orders/ord-123')).toBe('/orders/ord-123');
    });

    it('rejects open redirects, protocol-relative URLs, and login loops', () => {
      expect(getSafeRedirectPath(null)).toBe('/overview');
      expect(getSafeRedirectPath('')).toBe('/overview');
      expect(getSafeRedirectPath('https://evil.example/phish')).toBe('/overview');
      expect(getSafeRedirectPath('http://evil.example')).toBe('/overview');
      expect(getSafeRedirectPath('//evil.example')).toBe('/overview');
      expect(getSafeRedirectPath('/\\evil.example')).toBe('/overview');
      expect(getSafeRedirectPath('javascript:alert(1)')).toBe('/overview');
      expect(getSafeRedirectPath('/login')).toBe('/overview');
      expect(getSafeRedirectPath('/login?reason=session_missing')).toBe('/overview');
    });
  });

  describe('Same-Origin API Client (getApiUrl)', () => {
    it('uses same-origin relative URL in the browser for reverse-proxy/tunnel compatibility', () => {
      vi.stubGlobal('window', { location: { origin: 'https://uat.trycloudflare.com' } });
      expect(getApiUrl()).toBe('');
    });

    it('uses internal API URL on the server', () => {
      vi.stubGlobal('window', undefined);
      expect(getApiUrl()).toMatch(/^https?:\/\//);
    });
  });

  describe('Non-JS / Pre-Hydration Login Fallback (/api/auth/login)', () => {
    it('rejects GET requests with 405 Method Not Allowed', () => {
      const res = loginFallbackGet();
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('POST');
    });

    it('redirects same-origin POST safely without leaking credentials in URL', () => {
      const req = new NextRequest('https://uat.trycloudflare.com/api/auth/login?next=%2Forders', {
        method: 'POST',
        headers: {
          host: 'uat.trycloudflare.com',
          'x-forwarded-host': 'uat.trycloudflare.com',
          'x-forwarded-proto': 'https',
          origin: 'https://uat.trycloudflare.com',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: 'email=synthetic%40example.test&password=SyntheticPassword123!',
      });

      const res = loginFallbackPost(req);
      expect(res.status).toBe(303);
      const location = res.headers.get('location') ?? '';
      expect(location).toBe('https://uat.trycloudflare.com/login?reason=js_required&next=%2Forders');
      expect(location).not.toContain('email=');
      expect(location).not.toContain('password=');
      expect(location).not.toContain('SyntheticPassword123');
    });

    it('blocks cross-origin POST requests with 403', () => {
      const req = new NextRequest('https://uat.trycloudflare.com/api/auth/login', {
        method: 'POST',
        headers: {
          host: 'uat.trycloudflare.com',
          'x-forwarded-host': 'uat.trycloudflare.com',
          'x-forwarded-proto': 'https',
          origin: 'https://attacker.example',
        },
      });

      const res = loginFallbackPost(req);
      expect(res.status).toBe(403);
    });
  });
});
