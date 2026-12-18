import { NextResponse, type NextRequest } from 'next/server';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function getInternalApiBaseUrl(): string {
  return (process.env.API_INTERNAL_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001').replace(
    /\/+$/,
    '',
  );
}

function getRequestOrigin(request: NextRequest): string {
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? request.nextUrl.host;
  const proto =
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ??
    request.nextUrl.protocol.replace(/:$/, '');
  return `${proto}://${host}`;
}

async function proxyRequest(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  const method = request.method.toUpperCase();
  const origin = request.headers.get('origin');
  const expectedOrigin = getRequestOrigin(request);

  if (STATE_CHANGING_METHODS.has(method) && origin && origin !== expectedOrigin) {
    return NextResponse.json({ message: 'Origin not allowed' }, { status: 403 });
  }

  const { path } = await context.params;
  const targetPath = path.map((segment) => encodeURIComponent(segment)).join('/');
  const targetUrl = new URL(`${getInternalApiBaseUrl()}/api/v1/${targetPath}`);
  targetUrl.search = request.nextUrl.search;

  const upstreamHeaders = new Headers();
  const forwardHeaderNames = [
    'accept',
    'authorization',
    'content-type',
    'cookie',
    'x-csrf-token',
    'x-organization-id',
    'x-correlation-id',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'user-agent',
  ];

  for (const name of forwardHeaderNames) {
    const val = request.headers.get(name);
    if (val) {
      upstreamHeaders.set(name, val);
    }
  }

  if (origin) {
    // Same-origin was verified above; normalize Origin to configured app URL for backend CSRF allowlist
    upstreamHeaders.set('origin', process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000');
  }

  const hasBody = method !== 'GET' && method !== 'HEAD';
  const body = hasBody ? await request.arrayBuffer() : undefined;

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(targetUrl, {
      method,
      headers: upstreamHeaders,
      body: body && body.byteLength > 0 ? body : undefined,
      redirect: 'manual',
    });
  } catch {
    return NextResponse.json(
      { message: 'Backend API is unavailable' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const responseHeaders = new Headers();
  const passthroughHeaders = ['content-type', 'content-disposition', 'cache-control', 'x-correlation-id'];
  for (const name of passthroughHeaders) {
    const val = upstreamRes.headers.get(name);
    if (val) {
      responseHeaders.set(name, val);
    }
  }

  const setCookies = upstreamRes.headers.getSetCookie();
  for (const cookie of setCookies) {
    responseHeaders.append('set-cookie', cookie);
  }

  if (upstreamRes.status === 204 || upstreamRes.status === 304) {
    return new NextResponse(null, {
      status: upstreamRes.status,
      headers: responseHeaders,
    });
  }

  const resBody = await upstreamRes.arrayBuffer();
  return new NextResponse(resBody, {
    status: upstreamRes.status,
    headers: responseHeaders,
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  return proxyRequest(request, context);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  return proxyRequest(request, context);
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  return proxyRequest(request, context);
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  return proxyRequest(request, context);
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  return proxyRequest(request, context);
}
