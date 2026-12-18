import { NextResponse, type NextRequest } from 'next/server';
import { buildCspHeader } from './lib/csp';

const PROTECTED_PREFIXES = [
  '/overview',
  '/settings',
  '/orders',
  '/catalogue',
  '/inventory',
  '/locations',
  '/channels',
  '/customers',
  '/analytics',
  '/finance',
  '/wms',
  '/purchasing',
  '/pos',
  '/imports',
];

export function middleware(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const { pathname, searchParams } = request.nextUrl;

  // Defense-in-depth: strip any sensitive credential params if ever sent to /login via GET
  if (pathname === '/login' && request.method === 'GET') {
    const sensitiveParams = ['email', 'password', 'totpCode', 'accessToken', 'refreshToken'];
    if (sensitiveParams.some((param) => searchParams.has(param))) {
      const cleanUrl = new URL('/login', request.url);
      const reason = searchParams.get('reason');
      if (reason) {
        cleanUrl.searchParams.set('reason', reason);
      }
      const next = searchParams.get('next');
      if (next) {
        cleanUrl.searchParams.set('next', next);
      }
      return NextResponse.redirect(cleanUrl, { status: 303 });
    }
  }

  const isProtected = PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  const hasSessionCookie = Boolean(request.cookies.get('sidomni_access_token')?.value);

  if (isProtected && !hasSessionCookie) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', pathname);
    return NextResponse.redirect(loginUrl);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);

  const csp = buildCspHeader({
    nonce,
    isDev: process.env.NODE_ENV === 'development',
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? '',
  });

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  response.headers.set('Content-Security-Policy', csp);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') {
    response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|brand/).*)'],
};
