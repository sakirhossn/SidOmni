export const ORDER_CHANNEL_CODES = [
  'DIRECT',
  'LOCAL_SHOP',
  'WHOLESALE',
  'SHOPIFY',
  'WOOCOMMERCE',
  'CUSTOM_WEB',
  'AMAZON',
  'FLIPKART',
  'MEESHO',
] as const;

const VALID_CHANNEL_SET = new Set<string>(ORDER_CHANNEL_CODES);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SharedFilterState {
  from: string;
  to: string;
  channelCode: string;
  locationId: string;
  status: string;
  sourceType: string;
  q: string;
  page: number;
}

export function sanitizeDateParam(value: string | null): string {
  if (!value) return '';
  const trimmed = value.trim();
  return DATE_RE.test(trimmed) ? trimmed : '';
}

export function sanitizeUuidParam(value: string | null): string {
  if (!value) return '';
  const trimmed = value.trim();
  return UUID_RE.test(trimmed) ? trimmed : '';
}

export function sanitizeChannelCodeParam(value: string | null): string {
  if (!value) return '';
  const upper = value.trim().toUpperCase();
  return VALID_CHANNEL_SET.has(upper) ? upper : '';
}

export function sanitizePageParam(value: string | null): number {
  if (!value) return 1;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

export function parseSharedFilters(searchParams: Pick<URLSearchParams, 'get'>): SharedFilterState {
  return {
    from: sanitizeDateParam(searchParams.get('from')),
    to: sanitizeDateParam(searchParams.get('to')),
    channelCode: sanitizeChannelCodeParam(searchParams.get('channelCode')),
    locationId: sanitizeUuidParam(searchParams.get('locationId')),
    status: (searchParams.get('status') ?? '').trim().toUpperCase(),
    sourceType: (searchParams.get('sourceType') ?? '').trim().toUpperCase(),
    q: (searchParams.get('q') ?? '').trim(),
    page: sanitizePageParam(searchParams.get('page')),
  };
}

export function buildFilterSearchParams(
  current: URLSearchParams,
  patch: Record<string, string | number | undefined | null>,
  options?: { resetPage?: boolean },
): URLSearchParams {
  const next = new URLSearchParams(current.toString());
  for (const [key, val] of Object.entries(patch)) {
    const str = val === undefined || val === null ? '' : String(val).trim();
    if (!str || (key === 'page' && str === '1')) {
      next.delete(key);
    } else {
      next.set(key, str);
    }
  }
  if (options?.resetPage && !('page' in patch)) {
    next.delete('page');
  }
  return next;
}

export function buildDrilldownHref(
  basePath: string,
  filters: Partial<Pick<SharedFilterState, 'from' | 'to' | 'channelCode' | 'locationId' | 'status' | 'sourceType' | 'q'>>,
): string {
  const qs = new URLSearchParams();
  if (filters.from) qs.set('from', filters.from);
  if (filters.to) qs.set('to', filters.to);
  if (filters.channelCode) qs.set('channelCode', filters.channelCode);
  if (filters.locationId) qs.set('locationId', filters.locationId);
  if (filters.status) qs.set('status', filters.status);
  if (filters.sourceType) qs.set('sourceType', filters.sourceType);
  if (filters.q) qs.set('q', filters.q);
  const s = qs.toString();
  return s ? `${basePath}?${s}` : basePath;
}
