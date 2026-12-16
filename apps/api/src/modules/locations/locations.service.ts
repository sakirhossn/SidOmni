import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  assertAuthorizedLocation,
  resolveAuthorizedLocationScope,
  type LocationScopeType,
  type Prisma,
} from '@sidomni/database';
import { API_ERROR_CODES } from '@sidomni/shared';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthContext } from '../../security/auth.guard';

export interface CreateLocationInput {
  code: string;
  name: string;
  locationType: 'WAREHOUSE' | 'RETAIL_STORE' | 'STORAGE_LOCATION';
  isActive?: boolean;
  isDefault?: boolean;
  addressLine1?: string;
  city?: string;
  state?: string;
  pincode?: string;
  country?: string;
}

export interface UpdateLocationInput {
  name?: string;
  locationType?: 'WAREHOUSE' | 'RETAIL_STORE' | 'STORAGE_LOCATION';
  isActive?: boolean;
  isDefault?: boolean;
  addressLine1?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
}

@Injectable()
export class LocationsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Returns null if user has ALL_LOCATIONS scope, or the Set of allowed location IDs (empty Set for NO_LOCATIONS).
   */
  async getAuthorizedLocationIds(
    tx: Prisma.TransactionClient,
    auth: Pick<AuthContext, 'organizationId' | 'userId' | 'role'>,
  ): Promise<Set<string> | null> {
    const resolved = await resolveAuthorizedLocationScope(
      tx,
      auth.organizationId,
      auth.userId,
      auth.role,
    );
    return resolved.locationIds;
  }

  async assertLocationAccess(
    tx: Prisma.TransactionClient,
    auth: Pick<AuthContext, 'organizationId' | 'userId' | 'role'>,
    locationId: string,
  ): Promise<void> {
    try {
      await assertAuthorizedLocation(
        tx,
        auth.organizationId,
        auth.userId,
        auth.role,
        locationId,
      );
    } catch {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.LOCATION_ACCESS_DENIED,
        message: 'You do not have access to this location',
      });
    }
  }

  async listLocations(auth: AuthContext, includeInactive = true): Promise<unknown[]> {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const allowed = await this.getAuthorizedLocationIds(tx, auth);
      return tx.location.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(includeInactive ? {} : { isActive: true }),
          ...(allowed !== null ? { id: { in: Array.from(allowed) } } : {}),
        },
        include: {
          bins: {
            orderBy: { code: 'asc' },
          },
        },
        orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
      });
    });
  }

  async createLocation(auth: AuthContext, input: CreateLocationInput, correlationId: string): Promise<unknown> {
    const normalizedCode = input.code.trim().toUpperCase();
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const existing = await tx.location.findUnique({
        where: { organizationId_code: { organizationId: auth.organizationId, code: normalizedCode } },
      });
      if (existing) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: `Location code '${normalizedCode}' already exists`,
        });
      }

      if (input.isDefault) {
        await tx.location.updateMany({
          where: { organizationId: auth.organizationId, isDefault: true },
          data: { isDefault: false },
        });
      }

      const loc = await tx.location.create({
        data: {
          organizationId: auth.organizationId,
          code: normalizedCode,
          name: input.name.trim(),
          locationType: input.locationType,
          isActive: input.isActive ?? true,
          isDefault: input.isDefault ?? false,
          addressLine1: input.addressLine1?.trim() || null,
          city: input.city?.trim() || null,
          state: input.state?.trim() || null,
          pincode: input.pincode?.trim() || null,
          country: (input.country ?? 'IN').toUpperCase(),
        },
        include: { bins: true },
      });

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'LOCATION_CREATED',
          resourceType: 'location',
          resourceId: loc.id,
          correlationId,
          metadata: { code: loc.code, locationType: loc.locationType },
        },
      });

      return loc;
    });
  }

  async updateLocation(
    auth: AuthContext,
    locationId: string,
    input: UpdateLocationInput,
    correlationId: string,
  ): Promise<unknown> {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const existing = await tx.location.findFirst({
        where: { id: locationId, organizationId: auth.organizationId },
      });
      if (!existing) {
        throw new NotFoundException({
          errorCode: API_ERROR_CODES.NOT_FOUND,
          message: 'Location not found',
        });
      }
      await this.assertLocationAccess(tx, auth, locationId);

      if (input.isDefault) {
        await tx.location.updateMany({
          where: { organizationId: auth.organizationId, isDefault: true, id: { not: locationId } },
          data: { isDefault: false },
        });
      }

      const updated = await tx.location.update({
        where: { id: locationId },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.locationType !== undefined ? { locationType: input.locationType } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
          ...(input.addressLine1 !== undefined ? { addressLine1: input.addressLine1 } : {}),
          ...(input.city !== undefined ? { city: input.city } : {}),
          ...(input.state !== undefined ? { state: input.state } : {}),
          ...(input.pincode !== undefined ? { pincode: input.pincode } : {}),
        },
        include: { bins: true },
      });

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'LOCATION_UPDATED',
          resourceType: 'location',
          resourceId: updated.id,
          correlationId,
          metadata: { code: updated.code, isActive: updated.isActive },
        },
      });

      return updated;
    });
  }

  async deleteLocation(auth: AuthContext, locationId: string, correlationId: string) {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const existing = await tx.location.findFirst({
        where: { id: locationId, organizationId: auth.organizationId },
      });
      if (!existing) {
        throw new NotFoundException({
          errorCode: API_ERROR_CODES.NOT_FOUND,
          message: 'Location not found',
        });
      }
      await this.assertLocationAccess(tx, auth, locationId);

      const [movementCount, nonZeroBalance, transferCount] = await Promise.all([
        tx.inventoryMovement.count({
          where: {
            organizationId: auth.organizationId,
            OR: [{ locationId }, { relatedLocationId: locationId }],
          },
        }),
        tx.inventoryBalance.count({
          where: {
            organizationId: auth.organizationId,
            locationId,
            OR: [
              { physicalQty: { gt: 0 } },
              { reservedQty: { gt: 0 } },
              { damagedQty: { gt: 0 } },
              { inTransitQty: { gt: 0 } },
            ],
          },
        }),
        tx.stockTransfer.count({
          where: {
            organizationId: auth.organizationId,
            OR: [{ sourceLocationId: locationId }, { destinationLocationId: locationId }],
          },
        }),
      ]);

      if (movementCount > 0 || nonZeroBalance > 0 || transferCount > 0) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.REFERENCED_RECORD_PROTECTED,
          message: 'Cannot delete a location with stock, transfers, or historical movements; deactivate it instead',
        });
      }

      await tx.inventoryBalance.deleteMany({
        where: { organizationId: auth.organizationId, locationId },
      });
      await tx.location.delete({ where: { id: locationId } });

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'LOCATION_DELETED',
          resourceType: 'location',
          resourceId: locationId,
          correlationId,
          metadata: { code: existing.code },
        },
      });

      return { deleted: true, id: locationId };
    });
  }

  async createBin(
    auth: AuthContext,
    locationId: string,
    input: { code: string; name: string; isActive?: boolean },
  ): Promise<unknown> {
    const normalizedCode = input.code.trim().toUpperCase();
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const loc = await tx.location.findFirst({
        where: { id: locationId, organizationId: auth.organizationId },
      });
      if (!loc) {
        throw new NotFoundException({
          errorCode: API_ERROR_CODES.NOT_FOUND,
          message: 'Location not found',
        });
      }
      await this.assertLocationAccess(tx, auth, locationId);
      const existing = await tx.warehouseBin.findUnique({
        where: {
          organizationId_locationId_code: {
            organizationId: auth.organizationId,
            locationId,
            code: normalizedCode,
          },
        },
      });
      if (existing) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: `Bin code '${normalizedCode}' already exists in this location`,
        });
      }
      return tx.warehouseBin.create({
        data: {
          organizationId: auth.organizationId,
          locationId,
          code: normalizedCode,
          name: input.name.trim(),
          isActive: input.isActive ?? true,
        },
      });
    });
  }

  async deleteBin(auth: AuthContext, binId: string) {
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const bin = await tx.warehouseBin.findFirst({
        where: { id: binId, organizationId: auth.organizationId },
      });
      if (!bin) {
        throw new NotFoundException({
          errorCode: API_ERROR_CODES.NOT_FOUND,
          message: 'Bin not found',
        });
      }
      await this.assertLocationAccess(tx, auth, bin.locationId);
      const [movementCount, nonZeroBalance] = await Promise.all([
        tx.inventoryMovement.count({ where: { organizationId: auth.organizationId, binId } }),
        tx.inventoryBalance.count({
          where: {
            organizationId: auth.organizationId,
            binId,
            OR: [{ physicalQty: { gt: 0 } }, { inTransitQty: { gt: 0 } }],
          },
        }),
      ]);
      if (movementCount > 0 || nonZeroBalance > 0) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.REFERENCED_RECORD_PROTECTED,
          message: 'Cannot delete bin with stock or historical movements',
        });
      }
      await tx.inventoryBalance.deleteMany({ where: { organizationId: auth.organizationId, binId } });
      await tx.warehouseBin.delete({ where: { id: binId } });
      return { deleted: true, id: binId };
    });
  }

  async setUserLocationAccess(
    auth: AuthContext,
    targetUserId: string,
    locationIds: string[],
    correlationId: string,
    explicitScope?: LocationScopeType,
  ) {
    if (auth.role !== 'ORG_OWNER' && auth.role !== 'ADMIN') {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Only ORG_OWNER or ADMIN can manage location access',
      });
    }
    const nextScope: LocationScopeType =
      explicitScope ?? (locationIds.length > 0 ? 'ASSIGNED_LOCATIONS' : 'NO_LOCATIONS');
    if (nextScope === 'ASSIGNED_LOCATIONS' && locationIds.length === 0) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'ASSIGNED_LOCATIONS scope requires at least one locationId',
      });
    }

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const membership = await tx.orgMembership.findUnique({
        where: { organizationId_userId: { organizationId: auth.organizationId, userId: targetUserId } },
      });
      if (!membership) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Target user is not a member of this organization',
        });
      }
      if (locationIds.length > 0) {
        const validCount = await tx.location.count({
          where: { organizationId: auth.organizationId, id: { in: locationIds } },
        });
        if (validCount !== locationIds.length) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'One or more location IDs do not belong to this organization',
          });
        }
      }

      await tx.userLocationAccess.deleteMany({
        where: { organizationId: auth.organizationId, userId: targetUserId },
      });
      if (nextScope === 'ASSIGNED_LOCATIONS' && locationIds.length > 0) {
        await tx.userLocationAccess.createMany({
          data: locationIds.map((locationId) => ({
            organizationId: auth.organizationId,
            userId: targetUserId,
            locationId,
          })),
        });
      }

      await tx.orgMembership.update({
        where: { id: membership.id },
        data: { locationScope: nextScope },
      });

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'USER_LOCATION_ACCESS_UPDATED',
          resourceType: 'user_location_access',
          resourceId: targetUserId,
          correlationId,
          metadata: { targetUserId, locationScope: nextScope, locationIds },
        },
      });

      return { userId: targetUserId, locationScope: nextScope, locationIds };
    });
  }
}
