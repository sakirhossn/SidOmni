import { NextResponse, type NextRequest } from 'next/server';
import { getSafeRedirectPath } from '../../../../lib/auth-redirect';

function getRequestOrigin(request: NextRequest): string {
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? request.nextUrl.host;
  const proto =
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ??
    request.nextUrl.protocol.replace(/:$/, '');
  return `${proto}://${host}`;
}

/**
 * Safe fallback endpoint for native HTML form POST submissions when JavaScript
 * is disabled or the form is submitted before React hydration completes.
 * Never logs, persists, or reflects submitted credentials in URLs or responses.
 */
export function POST(request: NextRequest): NextResponse {
  const origin = request.headers.get('origin');
  const expectedOrigin = getRequestOrigin(request);
  if (origin && origin !== expectedOrigin) {
    return NextResponse.json({ message: 'Origin not allowed' }, { status: 403 });
  }

  const nextParam = request.nextUrl.searchParams.get('next');
  const loginUrl = new URL('/login', expectedOrigin);
  loginUrl.searchParams.set('reason', 'js_required');
  if (nextParam) {
    const safeNext = getSafeRedirectPath(nextParam);
    if (safeNext !== '/overview') {
      loginUrl.searchParams.set('next', safeNext);
    }
  }

  return NextResponse.redirect(loginUrl, {
    status: 303,
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}

export function GET(): NextResponse {
  return NextResponse.json(
    { message: 'Method not allowed' },
    {
      status: 405,
      headers: {
        Allow: 'POST',
        'Cache-Control': 'no-store',
      },
    },
  );
}
