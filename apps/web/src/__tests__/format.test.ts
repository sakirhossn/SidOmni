import { formatInrFromPaise } from '@sidomni/shared';
import { describe, expect, it } from 'vitest';

describe('Web design system formatting & currency checks', () => {
  it('formats INR with ₹ symbol for tabular display', () => {
    expect(formatInrFromPaise(250000)).toBe('₹2,500.00');
  });
});
