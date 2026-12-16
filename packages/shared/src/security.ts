export const API_ERROR_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  MFA_REQUIRED: 'MFA_REQUIRED',
  RECENT_AUTH_REQUIRED: 'RECENT_AUTH_REQUIRED',
  FORBIDDEN: 'FORBIDDEN',
  CSRF_INVALID: 'CSRF_INVALID',
  ORG_ACCESS_DENIED: 'ORG_ACCESS_DENIED',
  ORG_CONTEXT_MISSING: 'ORG_CONTEXT_MISSING',
  SESSION_REVOKED: 'SESSION_REVOKED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  LAST_OWNER_PROTECTED: 'LAST_OWNER_PROTECTED',
  RATE_LIMITED: 'RATE_LIMITED',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  ONBOARDING_CLOSED: 'ONBOARDING_CLOSED',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  INSUFFICIENT_STOCK: 'INSUFFICIENT_STOCK',
  NEGATIVE_STOCK_BLOCKED: 'NEGATIVE_STOCK_BLOCKED',
  REFERENCED_RECORD_PROTECTED: 'REFERENCED_RECORD_PROTECTED',
  CIRCULAR_BUNDLE: 'CIRCULAR_BUNDLE',
  LOCATION_ACCESS_DENIED: 'LOCATION_ACCESS_DENIED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

const SENSITIVE_KEY_PATTERN =
  /pass(word)?|secret|token|cookie|authorization|api[-_]?key|database_url|private[-_]?key|totp|recovery/i;

export function redactSensitiveData<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    const mapped: unknown[] = value.map((item: unknown) => redactSensitiveData(item, depth + 1));
    return mapped as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Deterministic canonicalizer for idempotency payload hashing.
 * Preserves Date (ISO), BigInt (string), nested arrays, and sorted object keys.
 */
export function canonicalizeForHash(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === 'bigint') return val.toString();
  if (val instanceof Date) return val.toISOString();
  if (Array.isArray(val)) return val.map((v) => canonicalizeForHash(v));
  if (typeof val === 'object') {
    const record = val as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(record).sort()) {
      const v = record[k];
      if (v !== undefined) {
        sorted[k] = canonicalizeForHash(v);
      }
    }
    return sorted;
  }
  return val;
}

export function serializeCanonicalPayload(operation: string, payload: unknown): string {
  return JSON.stringify({ operation, payload: canonicalizeForHash(payload) });
}
