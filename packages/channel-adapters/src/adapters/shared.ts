import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export class ProviderSchemaError extends Error {
  constructor(platform: string, message: string) {
    super(`${platform} provider response schema error: ${message}`);
    this.name = 'ProviderSchemaError';
  }
}

export const normalizedOrderItemSchema = z.object({
  externalLineId: z.string().min(1),
  externalProductId: z.string().optional(),
  externalVariantId: z.string().optional(),
  externalSku: z.string(),
  title: z.string().min(1),
  quantity: z.number().int().positive(),
  fulfilledQuantity: z.number().int().nonnegative().optional(),
  unitPricePaise: z.number().int().nonnegative(),
  discountPaise: z.number().int().nonnegative(),
  taxPaise: z.number().int().nonnegative(),
});

export const normalizedOrderSchema = z.object({
  externalOrderId: z.string().min(1),
  externalOrderNumber: z.string().min(1),
  currency: z.string().min(3).max(3),
  financialStatus: z.enum(['PENDING', 'PAID', 'REFUNDED', 'VOIDED']),
  fulfilmentStatus: z.enum(['UNFULFILLED', 'PARTIAL', 'FULFILLED', 'CANCELLED']),
  fulfilmentChannel: z.enum(['MFN', 'AFN', 'SELLER', 'MARKETPLACE']).optional(),
  gstType: z.enum(['INTRA_STATE', 'INTER_STATE']),
  subtotalPaise: z.number().int().nonnegative(),
  discountPaise: z.number().int().nonnegative(),
  taxPaise: z.number().int().nonnegative(),
  shippingPaise: z.number().int().nonnegative(),
  totalPaise: z.number().int().nonnegative(),
  customer: z
    .object({
      externalCustomerId: z.string().optional(),
      fullName: z.string(),
      email: z.string().optional(),
      phone: z.string().optional(),
    })
    .optional(),
  shippingAddress: z
    .object({
      recipientName: z.string(),
      phone: z.string().optional(),
      line1: z.string(),
      line2: z.string().optional(),
      city: z.string(),
      state: z.string(),
      stateCode: z.string().optional(),
      pincode: z.string(),
      country: z.string().optional(),
    })
    .optional(),
  items: z.array(normalizedOrderItemSchema),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export function validateProviderData<T>(schema: z.ZodType<T>, data: unknown, platform: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ProviderSchemaError(platform, `${first?.path.join('.') || 'root'}: ${first?.message ?? 'invalid schema'}`);
  }
  return parsed.data;
}

export function asStr(val: unknown, fallback = ''): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return fallback;
}

export function getHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

export function parseMoneyToPaise(raw: string | number | undefined | null): number {
  if (raw === undefined || raw === null) return 0;
  const str = String(raw).trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) return 0;
  const neg = str.startsWith('-');
  const unsigned = neg ? str.slice(1) : str;
  const [whole = '0', frac = ''] = unsigned.split('.');
  const paise = BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2));
  return Number(neg ? -paise : paise);
}

export function verifyHmacBase64(rawBody: Buffer, secret: string, providedSig: string): boolean {
  const expected = createHmac('sha256', secret).update(rawBody).digest('base64');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(providedSig.trim(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifyHmacHex(payload: Buffer | string, secret: string, providedHex: string): boolean {
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(providedHex.trim().toLowerCase(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
