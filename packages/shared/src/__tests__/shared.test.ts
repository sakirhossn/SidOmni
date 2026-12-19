import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BUSINESS_CONFIG,
  formatInrFromPaise,
  getIndianFinancialYear,
  hasPermission,
  redactSensitiveData,
  requiresMfa,
  requiresRecentAuth,
  validatePosPaymentLine,
  validatePosPaymentsTotal,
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

describe('POS payment reference & split-payment validation (Phase 10.5.3)', () => {
  it('allows CASH without a reference number and rejects zero/negative amounts', () => {
    expect(validatePosPaymentLine({ paymentMethod: 'CASH', amountPaise: 5000, referenceNumber: '' })).toBeNull();
    expect(validatePosPaymentLine({ paymentMethod: 'CASH', amountPaise: 0, referenceNumber: '' })).toMatch(/greater than/i);
  });

  it('rejects empty or generic placeholder references for manual UPI and Card Ref', () => {
    expect(validatePosPaymentLine({ paymentMethod: 'UPI', amountPaise: 5000, referenceNumber: '' })).toMatch(/required/i);
    expect(validatePosPaymentLine({ paymentMethod: 'UPI', amountPaise: 5000, referenceNumber: 'UPI' })).toMatch(/generic placeholder/i);
    expect(validatePosPaymentLine({ paymentMethod: 'CARD_REF', amountPaise: 5000, referenceNumber: 'TEST' })).toMatch(/generic placeholder/i);
    expect(validatePosPaymentLine({ paymentMethod: 'UPI', amountPaise: 5000, referenceNumber: '123' })).toMatch(/4–64/);
  });

  it('accepts valid UTR/RRN references and validates split-payment totals', () => {
    expect(
      validatePosPaymentsTotal(
        [
          { paymentMethod: 'CASH', amountPaise: 4000, referenceNumber: '' },
          { paymentMethod: 'UPI', amountPaise: 6000, referenceNumber: 'UTR4291009988' },
        ],
        10000,
      ),
    ).toBeNull();

    expect(
      validatePosPaymentsTotal(
        [
          { paymentMethod: 'CASH', amountPaise: 4000, referenceNumber: '' },
          { paymentMethod: 'UPI', amountPaise: 5000, referenceNumber: 'UTR4291009988' },
        ],
        10000,
      ),
    ).toMatch(/must equal payable total/i);
  });
});
