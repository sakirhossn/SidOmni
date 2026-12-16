import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BUSINESS_CONFIG,
  formatInrFromPaise,
  getIndianFinancialYear,
  hasPermission,
  redactSensitiveData,
  requiresMfa,
  requiresRecentAuth,
} from '../index';

describe('SidOmni shared business config & formatting', () => {
  it('enforces provisional Indian business defaults', () => {
    expect(DEFAULT_BUSINESS_CONFIG.currency).toBe('INR');
    expect(DEFAULT_BUSINESS_CONFIG.businessTimezone).toBe('Asia/Kolkata');
    expect(DEFAULT_BUSINESS_CONFIG.databaseTimestampTimezone).toBe('UTC');
    expect(DEFAULT_BUSINESS_CONFIG.financialYearStartMonth).toBe(4);
    expect(DEFAULT_BUSINESS_CONFIG.financialYearEndMonth).toBe(3);
    expect(DEFAULT_BUSINESS_CONFIG.inventoryValuationMethod).toBe('WEIGHTED_AVERAGE');
    expect(DEFAULT_BUSINESS_CONFIG.roundingMode).toBe('ROUND_HALF_UP');
    expect(DEFAULT_BUSINESS_CONFIG.posMode).toBe('ONLINE_FIRST');
    expect(DEFAULT_BUSINESS_CONFIG.allowNegativeInventory).toBe(false);
  });

  it('formats integer paise into INR with ₹ glyph', () => {
    const formatted = formatInrFromPaise(123456);
    expect(formatted).toContain('₹');
    expect(formatted).toContain('1,234.56');
  });

  it('computes April-March Indian Financial Year correctly', () => {
    expect(getIndianFinancialYear(new Date('2026-03-31T10:00:00Z'))).toBe('FY2025-26');
    expect(getIndianFinancialYear(new Date('2026-04-01T10:00:00Z'))).toBe('FY2026-27');
  });
});

describe('RBAC, MFA & Recent Auth rules', () => {
  it('enforces deny-by-default permissions per role', () => {
    expect(hasPermission('ORG_OWNER', 'user:admin')).toBe(true);
    expect(hasPermission('CASHIER', 'pos:operate')).toBe(true);
    expect(hasPermission('CASHIER', 'user:admin')).toBe(false);
    expect(hasPermission('AUDITOR', 'audit:read')).toBe(true);
    expect(hasPermission('AUDITOR', 'refund:approve')).toBe(false);
  });

  it('requires MFA for privileged roles and sensitive permissions', () => {
    expect(requiresMfa('ORG_OWNER')).toBe(true);
    expect(requiresMfa('ADMIN')).toBe(true);
    expect(requiresMfa('OPS_MANAGER')).toBe(true);
    expect(requiresMfa('ACCOUNTANT')).toBe(true);
    expect(requiresMfa('CASHIER')).toBe(false);
    expect(requiresMfa('CASHIER', ['refund:approve'])).toBe(true);
  });

  it('requires recent authentication for sensitive operations', () => {
    expect(requiresRecentAuth(['role:assign'])).toBe(true);
    expect(requiresRecentAuth(['refund:approve'])).toBe(true);
    expect(requiresRecentAuth(['channel:credentials'])).toBe(true);
    expect(requiresRecentAuth(['catalogue:read'])).toBe(false);
  });
});

describe('Sensitive data redaction', () => {
  it('redacts tokens, secrets, passwords, and cookies recursively', () => {
    const redacted = redactSensitiveData({
      user: 'alice',
      password: 'secret-password',
      nested: {
        accessToken: 'jwt-123',
        csrfSecret: 'xyz',
        safeField: 'ok',
      },
    });
    expect(redacted.user).toBe('alice');
    expect(redacted.password).toBe('[REDACTED]');
    expect(redacted.nested.accessToken).toBe('[REDACTED]');
    expect(redacted.nested.csrfSecret).toBe('[REDACTED]');
    expect(redacted.nested.safeField).toBe('ok');
  });
});
