import { describe, expect, it } from 'vitest';
import { extractCollectionArray, parsePosCustomersResponse } from '../lib/pos-contracts';

describe('POS contracts (BUG-001)', () => {
  it('parses direct array response from /orders/customers', () => {
    const res = parsePosCustomersResponse([
      { id: 'c1', fullName: 'Ananya Rao', phone: '9876543210', customerType: 'RETAIL' },
      { id: 'c2', fullName: 'Veda Lifestyle Store', customerType: 'WHOLESALE' },
    ]);
    expect(res.status).toBe('ready');
    expect(res.customers).toHaveLength(2);
    expect(res.customers[0]?.fullName).toBe('Ananya Rao');
    expect(res.error).toBeNull();
  });

  it('parses { data: [...] } envelope defensively', () => {
    const res = parsePosCustomersResponse({
      data: [{ id: 'c1', fullName: 'Ananya Rao' }],
    });
    expect(res.status).toBe('ready');
    expect(res.customers).toHaveLength(1);
  });

  it('returns empty state for empty array', () => {
    const res = parsePosCustomersResponse([]);
    expect(res.status).toBe('empty');
    expect(res.customers).toEqual([]);
    expect(res.error).toBeNull();
  });

  it('flags malformed non-array/non-envelope payloads without throwing', () => {
    for (const bad of [null, undefined, 'invalid', 123, {}, { items: [] }]) {
      const res = parsePosCustomersResponse(bad);
      expect(res.status).toBe('malformed');
      expect(res.customers).toEqual([]);
      expect(res.error).toContain('unexpected response format');
    }
  });

  it('flags malformed customer items missing id or fullName', () => {
    const res = parsePosCustomersResponse([{ id: 'c1' }]);
    expect(res.status).toBe('malformed');
    expect(res.customers).toEqual([]);
    expect(res.error).toContain('invalid records');
  });

  it('extractCollectionArray returns null for invalid inputs', () => {
    expect(extractCollectionArray(null)).toBeNull();
    expect(extractCollectionArray({ data: 'not-array' })).toBeNull();
    expect(extractCollectionArray([1, 2])).toEqual([1, 2]);
  });
});
