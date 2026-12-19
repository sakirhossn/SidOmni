import { describe, expect, it } from 'vitest';
import {
  buildDrilldownHref,
  buildFilterSearchParams,
  parseSharedFilters,
} from '../lib/url-filters';

describe('Shared URL-driven filtering contract (Phase 10.3)', () => {
  it('parses valid channelCode, status, dates, locationId, and page from URLSearchParams', () => {
    const locId = '11111111-1111-4111-8111-111111111111';
    const params = new URLSearchParams(
      `channelCode=amazon&status=delivered&from=2026-12-01&to=2026-12-19&locationId=${locId}&q=AMZ-1001&page=3`,
    );
    const parsed = parseSharedFilters(params);
    expect(parsed).toEqual({
      channelCode: 'AMAZON',
      status: 'DELIVERED',
      from: '2026-12-01',
      to: '2026-12-19',
      locationId: locId,
      sourceType: '',
      q: 'AMZ-1001',
      page: 3,
    });
  });

  it('rejects invalid channelCode, malformed dates, and non-UUID locationId', () => {
    const params = new URLSearchParams(
      'channelCode=INVALID&from=bad-date&to=2026/12/19&locationId=not-a-uuid&page=-2',
    );
    const parsed = parseSharedFilters(params);
    expect(parsed.channelCode).toBe('');
    expect(parsed.from).toBe('');
    expect(parsed.to).toBe('');
    expect(parsed.locationId).toBe('');
    expect(parsed.page).toBe(1);
  });

  it('builds drill-down URLs preserving active filter context', () => {
    const href = buildDrilldownHref('/orders', {
      channelCode: 'AMAZON',
      from: '2026-12-01',
      to: '2026-12-19',
      locationId: '',
    });
    expect(href).toBe('/orders?from=2026-12-01&to=2026-12-19&channelCode=AMAZON');
  });

  it('resets page to 1 when filters change and omits empty values', () => {
    const current = new URLSearchParams('page=4&channelCode=AMAZON&status=CONFIRMED');
    const next = buildFilterSearchParams(current, { status: '' }, { resetPage: true });
    expect(next.toString()).toBe('channelCode=AMAZON');
  });
});
