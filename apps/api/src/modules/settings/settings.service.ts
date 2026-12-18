import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { API_ERROR_CODES, hasPermission } from '@sidomni/shared';
import type { AuthContext } from '../../security/auth.guard';
import { PrismaService } from '../../prisma/prisma.service';

export interface UpdateOrganizationSettingsInput {
  displayName?: string;
  legalName?: string | null;
  gstin?: string | null;
  pan?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  stateCode?: string | null;
  pincode?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  businessTimezone?: string;
  invoicePrefix?: string;
  receiptFooter?: string | null;
  defaultLocationId?: string | null;
  lowStockThresholdDefault?: number;
  reservationExpiryHours?: number;
  posMode?: 'ONLINE_FIRST';
  posAutoPrintReceipt?: boolean;
  posAllowDiscount?: boolean;
  notifyLowStock?: boolean;
  notifyReservationExpiry?: boolean;
  notifyChannelSyncFailure?: boolean;
}

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async getSettings(auth: AuthContext): Promise<unknown> {
    if (!hasPermission(auth.role, 'org:read')) {
      throw new ForbiddenException({ errorCode: API_ERROR_CODES.FORBIDDEN, message: 'Requires org:read' });
    }

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const org = await tx.organization.findFirst({
        where: { id: auth.organizationId },
        select: { id: true, name: true, slug: true, isActive: true },
      });
      if (!org) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Organization not found' });
      }

      let settings = await tx.organizationSettings.findFirst({
        where: { organizationId: auth.organizationId },
      });
      if (!settings) {
        settings = await tx.organizationSettings.create({
          data: { organizationId: auth.organizationId },
        });
      }

      const locations = await tx.location.findMany({
        where: { organizationId: auth.organizationId, isActive: true },
        orderBy: [{ locationType: 'asc' }, { code: 'asc' }],
        select: { id: true, code: true, name: true, locationType: true },
      });

      return {
        organization: org,
        settings,
        locations,
        invariants: [
          {
            key: 'currency',
            label: 'Base Currency',
            value: settings.currency,
            reason: 'Monetary ledger and GST invoices are locked to INR integer paise.',
          },
          {
            key: 'inventoryValuationMethod',
            label: 'Inventory Valuation',
            value: settings.inventoryValuationMethod,
            reason: 'Weighted-average BIGINT paise + DECIMAL(18,6) valuation is enforced across all movements.',
          },
          {
            key: 'roundingMode',
            label: 'Tax Rounding Mode',
            value: settings.roundingMode,
            reason: 'Indian GST calculations use deterministic ROUND_HALF_UP arithmetic.',
          },
          {
            key: 'allowNegativeInventory',
            label: 'Negative Inventory',
            value: settings.allowNegativeInventory ? 'Allowed' : 'Blocked',
            reason: 'Stock oversell protection blocks negative available-to-sell balances.',
          },
        ],
      };
    });
  }

  async updateSettings(
    auth: AuthContext,
    input: UpdateOrganizationSettingsInput,
    correlationId: string,
  ): Promise<unknown> {
    if (!hasPermission(auth.role, 'org:settings:update')) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Requires org:settings:update',
      });
    }

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const org = await tx.organization.findFirst({
        where: { id: auth.organizationId },
        select: { id: true, name: true, slug: true, isActive: true },
      });
      if (!org) {
        throw new NotFoundException({ errorCode: API_ERROR_CODES.NOT_FOUND, message: 'Organization not found' });
      }

      if (input.defaultLocationId) {
        const loc = await tx.location.findFirst({
          where: { id: input.defaultLocationId, organizationId: auth.organizationId, isActive: true },
          select: { id: true },
        });
        if (!loc) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'Default location must be an active location in this organization',
          });
        }
      }

      let current = await tx.organizationSettings.findFirst({
        where: { organizationId: auth.organizationId },
      });
      if (!current) {
        current = await tx.organizationSettings.create({
          data: { organizationId: auth.organizationId },
        });
      }

      const nextOrgName = input.displayName?.trim();
      const updatedOrg =
        nextOrgName && nextOrgName !== org.name
          ? await tx.organization.update({
              where: { id: org.id },
              data: { name: nextOrgName },
              select: { id: true, name: true, slug: true, isActive: true },
            })
          : org;

      const updatedSettings = await tx.organizationSettings.update({
        where: { id: current.id },
        data: {
          ...(input.legalName !== undefined ? { legalName: input.legalName?.trim() || null } : {}),
          ...(input.gstin !== undefined ? { gstin: input.gstin?.trim().toUpperCase() || null } : {}),
          ...(input.pan !== undefined ? { pan: input.pan?.trim().toUpperCase() || null } : {}),
          ...(input.addressLine1 !== undefined ? { addressLine1: input.addressLine1?.trim() || null } : {}),
          ...(input.addressLine2 !== undefined ? { addressLine2: input.addressLine2?.trim() || null } : {}),
          ...(input.city !== undefined ? { city: input.city?.trim() || null } : {}),
          ...(input.state !== undefined ? { state: input.state?.trim() || null } : {}),
          ...(input.stateCode !== undefined ? { stateCode: input.stateCode?.trim() || null } : {}),
          ...(input.pincode !== undefined ? { pincode: input.pincode?.trim() || null } : {}),
          ...(input.contactEmail !== undefined ? { contactEmail: input.contactEmail?.trim() || null } : {}),
          ...(input.contactPhone !== undefined ? { contactPhone: input.contactPhone?.trim() || null } : {}),
          ...(input.businessTimezone !== undefined ? { businessTimezone: input.businessTimezone.trim() } : {}),
          ...(input.invoicePrefix !== undefined ? { invoicePrefix: input.invoicePrefix.trim().toUpperCase() } : {}),
          ...(input.receiptFooter !== undefined ? { receiptFooter: input.receiptFooter?.trim() || null } : {}),
          ...(input.defaultLocationId !== undefined ? { defaultLocationId: input.defaultLocationId || null } : {}),
          ...(input.lowStockThresholdDefault !== undefined
            ? { lowStockThresholdDefault: input.lowStockThresholdDefault }
            : {}),
          ...(input.reservationExpiryHours !== undefined
            ? { reservationExpiryHours: input.reservationExpiryHours }
            : {}),
          ...(input.posMode !== undefined ? { posMode: input.posMode } : {}),
          ...(input.posAutoPrintReceipt !== undefined ? { posAutoPrintReceipt: input.posAutoPrintReceipt } : {}),
          ...(input.posAllowDiscount !== undefined ? { posAllowDiscount: input.posAllowDiscount } : {}),
          ...(input.notifyLowStock !== undefined ? { notifyLowStock: input.notifyLowStock } : {}),
          ...(input.notifyReservationExpiry !== undefined
            ? { notifyReservationExpiry: input.notifyReservationExpiry }
            : {}),
          ...(input.notifyChannelSyncFailure !== undefined
            ? { notifyChannelSyncFailure: input.notifyChannelSyncFailure }
            : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'ORG_SETTINGS_UPDATED',
          resourceType: 'organization_settings',
          resourceId: updatedSettings.id,
          metadata: {
            actorRole: auth.role,
            changedFields: Object.keys(input),
            displayNameChanged: Boolean(nextOrgName && nextOrgName !== org.name),
          },
          correlationId,
        },
      });

      return {
        organization: updatedOrg,
        settings: updatedSettings,
      };
    });
  }
}
