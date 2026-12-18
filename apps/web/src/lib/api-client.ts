export function getApiUrl(): string {
  if (typeof window !== 'undefined') {
    return '';
  }
  return (process.env.API_INTERNAL_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001').replace(
    /\/+$/,
    '',
  );
}

export async function apiFetch<T>(
  pathName: string,
  options: RequestInit = {},
): Promise<T> {
  const apiUrl = getApiUrl();
  const method = (options.method ?? 'GET').toUpperCase();
  const headers = new Headers(options.headers);

  if (method !== 'GET' && method !== 'HEAD' && !headers.has('X-CSRF-Token')) {
    const csrfRes = await fetch(`${apiUrl}/api/v1/auth/csrf`, { credentials: 'include' });
    if (csrfRes.ok) {
      const csrfData = (await csrfRes.json()) as { csrfToken?: string };
      if (csrfData.csrfToken) {
        headers.set('X-CSRF-Token', csrfData.csrfToken);
      }
    }
  }

  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${apiUrl}/api/v1${pathName}`, {
    ...options,
    credentials: 'include',
    headers,
  });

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
