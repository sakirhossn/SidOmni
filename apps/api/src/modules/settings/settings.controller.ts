import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../../common/validation';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { RequirePermissions } from '../../security/decorators';
import { SettingsService } from './settings.service';

const optionalTrimmed = (max: number) => z.string().trim().max(max).nullable().optional();

const updateSettingsSchema = z.object({
  displayName: z.string().trim().min(2, 'Organization name must be at least 2 characters').max(160).optional(),
  legalName: optionalTrimmed(200),
  gstin: z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : v.toUpperCase()))
    .nullable()
    .optional()
    .refine(
      (v) => v === undefined || v === null || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v),
      'Invalid Indian GSTIN format (15 characters)',
    ),
  pan: z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : v.toUpperCase()))
    .nullable()
    .optional()
    .refine(
      (v) => v === undefined || v === null || /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v),
      'Invalid Indian PAN format (10 characters)',
    ),
  addressLine1: optionalTrimmed(240),
  addressLine2: optionalTrimmed(240),
  city: optionalTrimmed(80),
  state: optionalTrimmed(80),
  stateCode: z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
    .refine(
      (v) => v === undefined || v === null || /^(0[1-9]|[12][0-9]|3[0-8]|9[7-9])$/.test(v),
      'State code must be a valid 2-digit Indian GST state code (01–38 or 97–99)',
    ),
  pincode: z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
    .refine((v) => v === undefined || v === null || /^[1-9][0-9]{5}$/.test(v), 'Invalid 6-digit Indian pincode'),
  contactEmail: z
    .string()
    .trim()
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
    .refine((v) => v === undefined || v === null || z.email().safeParse(v).success, 'Invalid contact email'),
  contactPhone: z
    .string()
    .trim()
    .max(32)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
    .refine(
      (v) => v === undefined || v === null || /^\+?[0-9\s-]{7,18}$/.test(v),
      'Invalid telephone number (7–18 digits, optional +, spaces, or hyphens)',
    ),
  businessTimezone: z.enum(['Asia/Kolkata', 'UTC']).optional(),
  invoicePrefix: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => /^[A-Z0-9-]{2,16}$/.test(v), 'Invoice prefix must be 2-16 alphanumeric/hyphen characters')
    .optional(),
  receiptFooter: optionalTrimmed(500),
  defaultLocationId: z.uuid().nullable().optional(),
  lowStockThresholdDefault: z.number().int().min(0).max(10000).optional(),
  reservationExpiryHours: z.number().int().min(1).max(168).optional(),
  posMode: z.enum(['ONLINE_FIRST']).optional(),
  posAutoPrintReceipt: z.boolean().optional(),
  posAllowDiscount: z.boolean().optional(),
  notifyLowStock: z.boolean().optional(),
  notifyReservationExpiry: z.boolean().optional(),
  notifyChannelSyncFailure: z.boolean().optional(),
});

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePermissions('org:read')
  getSettings(@Req() req: AuthenticatedRequest): Promise<unknown> {
    return this.settings.getSettings(getAuthContext(req));
  }

  @Patch()
  @RequirePermissions('org:settings:update')
  updateSettings(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<unknown> {
    const parsed = parseBody(updateSettingsSchema, body);
    return this.settings.updateSettings(getAuthContext(req), parsed, req.correlationId ?? 'settings-update');
  }
}
