export function getApiUrl(): string {
  if (typeof window !== 'undefined') {
    return '';
  }
  return (process.env.API_INTERNAL_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001').replace(
    /\/+$/,
    '',
  );
}

async function fetchCsrfToken(apiUrl: string): Promise<string | null> {
  const csrfRes = await fetch(`${apiUrl}/api/v1/auth/csrf`, { credentials: 'include' });
  if (!csrfRes.ok) return null;
  const csrfData = (await csrfRes.json().catch(() => ({}))) as { csrfToken?: string };
  return csrfData.csrfToken ?? null;
}

async function tryRefreshSession(apiUrl: string): Promise<boolean> {
  const csrfToken = await fetchCsrfToken(apiUrl);
  const refreshRes = await fetch(`${apiUrl}/api/v1/auth/refresh`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
    },
    body: JSON.stringify({}),
  });
  return refreshRes.ok;
}

export async function apiFetch<T>(
  pathName: string,
  options: RequestInit = {},
): Promise<T> {
  const apiUrl = getApiUrl();
  const method = (options.method ?? 'GET').toUpperCase();
  const headers = new Headers(options.headers);

  if (method !== 'GET' && method !== 'HEAD' && !headers.has('X-CSRF-Token')) {
    const csrfToken = await fetchCsrfToken(apiUrl);
    if (csrfToken) {
      headers.set('X-CSRF-Token', csrfToken);
    }
  }

  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res = await fetch(`${apiUrl}/api/v1${pathName}`, {
    ...options,
    credentials: 'include',
    headers,
  });

  const isAuthEndpoint =
    pathName.startsWith('/auth/login') ||
    pathName.startsWith('/auth/session') ||
    pathName.startsWith('/auth/refresh');

  if (res.status === 401 && typeof window !== 'undefined' && !isAuthEndpoint) {
    const refreshed = await tryRefreshSession(apiUrl);
    if (refreshed) {
      const retryHeaders = new Headers(options.headers);
      if (method !== 'GET' && method !== 'HEAD') {
        const freshCsrf = await fetchCsrfToken(apiUrl);
        if (freshCsrf) {
          retryHeaders.set('X-CSRF-Token', freshCsrf);
        }
      }
      if (options.body && !retryHeaders.has('Content-Type')) {
        retryHeaders.set('Content-Type', 'application/json');
      }
      res = await fetch(`${apiUrl}/api/v1${pathName}`, {
        ...options,
        credentials: 'include',
        headers: retryHeaders,
      });
    }
  }

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string; errorCode?: string };
    throw new Error(err.message ?? `Request failed (${String(res.status)})`);
  }

  return (await res.json()) as T;
}

export function formatInrFromPaise(paise: number | string | bigint | undefined | null): string {
  if (paise === undefined || paise === null) return '—';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(paise) / 100);
}
