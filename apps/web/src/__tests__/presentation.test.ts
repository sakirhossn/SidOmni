import { describe, expect, it } from 'vitest';
import {
  formatBreadcrumbSegment,
  formatInrFromPaise,
  formatStatusLabel,
  getStatusTone,
} from '../lib/presentation';

describe('Presentation helpers', () => {
  it('formats paise using Indian rupee grouping', () => {
    expect(formatInrFromPaise(1260000)).toBe('₹12,600.00');
    expect(formatInrFromPaise(6945000)).toBe('₹69,450.00');
    expect(formatInrFromPaise(167720112)).toBe('₹16,77,201.12');
    expect(formatInrFromPaise(0)).toBe('₹0.00');
  });

  it('maps raw backend enums to business-readable labels', () => {
    expect(formatStatusLabel('LOCAL_SHOP')).toBe('Local Shop');
    expect(formatStatusLabel('SYNC_FAILED')).toBe('Sync Failed');
    expect(formatStatusLabel('CUSTOMER_RETURN')).toBe('Customer Return');
    expect(formatStatusLabel('WEIGHTED_AVERAGE')).toBe('Weighted Average');
    expect(formatStatusLabel('PARTIALLY_SHIPPED')).toBe('Partially Shipped');
    expect(formatStatusLabel('API_ACCESS_PENDING')).toBe('Credentials Required');
  });

  it('replaces UUID breadcrumb segments with Details', () => {
    expect(formatBreadcrumbSegment('cd98d721-328b-4091-9fb9-72c4257806c8')).toBe('Details');
    expect(formatBreadcrumbSegment('wms')).toBe('Warehouse (WMS)');
    expect(formatBreadcrumbSegment('security')).toBe('Security & MFA');
  });

  it('maps status tones consistently', () => {
    expect(getStatusTone('CONNECTED')).toBe('success');
    expect(getStatusTone('API_ACCESS_PENDING')).toBe('warning');
    expect(getStatusTone('SYNC_FAILED')).toBe('error');
    expect(getStatusTone('SYNCHRONIZING')).toBe('automation');
  });
});
