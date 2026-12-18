export interface PosCustomerOption {
  id: string;
  fullName: string;
  phone?: string | null;
  customerType?: string;
}

export type CollectionLoadStatus = 'loading' | 'ready' | 'empty' | 'failed' | 'malformed';

export interface CustomersParseResult {
  status: CollectionLoadStatus;
  customers: PosCustomerOption[];
  error: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Normalizes a collection payload that may be either a direct array or a `{ data: [...] }` envelope.
 * Returns null when the payload is malformed (neither an array nor a `{ data: array }` envelope).
 */
export function extractCollectionArray(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) {
    return payload as unknown[];
  }
  if (isRecord(payload) && Array.isArray(payload.data)) {
    return payload.data as unknown[];
  }
  return null;
}

/**
 * Validates and normalizes the `/orders/customers` response for POS customer selection.
 * Distinguishes valid empty lists from malformed API payloads so POS never crashes on `.map()`.
 */
export function parsePosCustomersResponse(payload: unknown): CustomersParseResult {
  const rawList = extractCollectionArray(payload);
  if (rawList === null) {
    return {
      status: 'malformed',
      customers: [],
      error: 'Customer directory returned an unexpected response format. Walk-in billing remains available.',
    };
  }

  const valid: PosCustomerOption[] = [];
  for (const item of rawList) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.fullName !== 'string') {
      return {
        status: 'malformed',
        customers: [],
        error: 'Customer directory contained invalid records. Walk-in billing remains available.',
      };
    }
    valid.push({
      id: item.id,
      fullName: item.fullName,
      phone: typeof item.phone === 'string' || item.phone === null ? item.phone : undefined,
      customerType: typeof item.customerType === 'string' ? item.customerType : undefined,
    });
  }

  if (valid.length === 0) {
    return { status: 'empty', customers: [], error: null };
  }

  return { status: 'ready', customers: valid, error: null };
}
