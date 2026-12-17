import { BadRequestException } from '@nestjs/common';
import { API_ERROR_CODES } from '@sidomni/shared';
import { z } from 'zod';

const uuidSchema = z.uuid();

/**
 * Validates an unknown request payload against a Zod schema and throws a 400 BadRequestException on failure.
 */
export function parseBody<T>(schema: z.ZodType<T>, raw: unknown): T {
  const res = schema.safeParse(raw);
  if (!res.success) {
    throw new BadRequestException({
      errorCode: API_ERROR_CODES.VALIDATION_ERROR,
      message: res.error.issues[0]?.message ?? 'Validation failed',
      details: res.error.issues,
    });
  }
  return res.data;
}

/**
 * Validates an optional UUID query/param string, returning undefined when absent/empty or throwing 400 when malformed.
 */
export function parseOptionalUuid(raw: string | undefined, fieldName = 'id'): string | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const res = uuidSchema.safeParse(raw.trim());
  if (!res.success) {
    throw new BadRequestException({
      errorCode: API_ERROR_CODES.VALIDATION_ERROR,
      message: `Invalid UUID for '${fieldName}'`,
    });
  }
  return res.data;
}

/**
 * Validates an optional enum query string, returning undefined when absent/empty or throwing 400 when invalid.
 */
export function parseOptionalEnum<T extends readonly [string, ...string[]]>(
  raw: string | undefined,
  allowed: T,
  fieldName = 'status',
): T[number] | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const val: string = raw.trim();
  if (!allowed.includes(val)) {
    throw new BadRequestException({
      errorCode: API_ERROR_CODES.VALIDATION_ERROR,
      message: `Invalid value for '${fieldName}'. Allowed: ${allowed.join(', ')}`,
    });
  }
  return val;
}
