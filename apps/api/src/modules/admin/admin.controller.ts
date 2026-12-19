import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { API_ERROR_CODES, ROLES, redactSensitiveData } from '@sidomni/shared';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { RequirePermissions, RequireRecentAuth } from '../../security/decorators';

const assignRoleSchema = z.object({
  roleCode: z.enum(ROLES),
});

const LOCATION_SCOPES = ['ALL_LOCATIONS', 'ASSIGNED_LOCATIONS', 'NO_LOCATIONS'] as const;

const inviteUserSchema = z.object({
  email: z.email().max(320),
  fullName: z.string().trim().min(2).max(160),
  roleCode: z.enum(ROLES),
  locationScope: z.enum(LOCATION_SCOPES).default('NO_LOCATIONS'),
  locationIds: z.array(z.uuid()).default([]),
});

const updateLocationsSchema = z.object({
  locationScope: z.enum(LOCATION_SCOPES),
  locationIds: z.array(z.uuid()).default([]),
});

const updateStatusSchema = z.object({
  isActive: z.boolean(),
});

const STEP_UP_WINDOW_MS = 10 * 60_000;

@Controller('admin')
export class AdminController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @RequirePermissions('user:read')
  @Get('roles')
  async listRoles() {
    return this.prisma.role.findMany({
      orderBy: { code: 'asc' },
      include: { permissions: { include: { permission: true } } },
    });
  }

  @RequirePermissions('user:read')
  @Get('users')
  async listUsers(@Req() req: AuthenticatedRequest): Promise<unknown[]> {
    const auth = getAuthContext(req);
    const now = new Date();
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const [memberships, locAccess, sessions] = await Promise.all([
        tx.orgMembership.findMany({
          where: { organizationId: auth.organizationId },
          orderBy: [{ createdAt: 'asc' }],
          include: {
            user: { select: { id: true, email: true, fullName: true, mfaEnrolled: true, isActive: true } },
            role: { select: { code: true, name: true, requiresMfa: true } },
          },
        }),
        tx.userLocationAccess.findMany({
          where: { organizationId: auth.organizationId },
          include: { location: { select: { id: true, code: true, name: true } } },
        }),
        tx.userSession.findMany({
          where: { organizationId: auth.organizationId },
          orderBy: [{ lastActivityAt: 'desc' }],
          select: {
            userId: true,
            status: true,
            aal: true,
            stepUpVerifiedAt: true,
            expiresAt: true,
            lastActivityAt: true,
          },
        }),
      ]);

      const locCodesByUser = new Map<string, string[]>();
      const locIdsByUser = new Map<string, string[]>();
      for (const la of locAccess) {
        const codes = locCodesByUser.get(la.userId) ?? [];
        codes.push(la.location.code);
        locCodesByUser.set(la.userId, codes);
        const ids = locIdsByUser.get(la.userId) ?? [];
        ids.push(la.location.id);
        locIdsByUser.set(la.userId, ids);
      }

      const sessionsByUser = new Map<string, typeof sessions>();
      for (const s of sessions) {
        const list = sessionsByUser.get(s.userId) ?? [];
        list.push(s);
        sessionsByUser.set(s.userId, list);
      }

      return memberships.map((m) => {
        const userSessions = sessionsByUser.get(m.userId) ?? [];
        const latestSession = userSessions[0] ?? null;
        const activeSession = userSessions.find((s) => s.status === 'ACTIVE' && s.expiresAt > now) ?? null;
        const mfaEnrolled = m.user.mfaEnrolled || userSessions.some((s) => s.aal === 'aal2');
        const stepUpVerifiedAt = activeSession?.stepUpVerifiedAt ?? null;
        const stepUpFresh = Boolean(
          stepUpVerifiedAt && now.getTime() - stepUpVerifiedAt.getTime() <= STEP_UP_WINDOW_MS,
        );
        const isActive = m.isActive && m.user.isActive;
        const invitationStatus: 'ACTIVE' | 'INVITED' | 'SUSPENDED' = !isActive
          ? 'SUSPENDED'
          : userSessions.length > 0
            ? 'ACTIVE'
            : 'INVITED';

        return {
          membershipId: m.id,
          userId: m.userId,
          email: m.user.email,
          fullName: m.user.fullName,
          mfaEnrolled,
          requiresMfa: m.role.requiresMfa,
          sessionAssuranceLevel: activeSession?.aal ?? null,
          stepUpFresh,
          stepUpVerifiedAt,
          lastActivityAt: latestSession?.lastActivityAt ?? null,
          invitationStatus,
          roleCode: m.role.code,
          isActive,
          locationScope: m.locationScope,
          locationIds: locIdsByUser.get(m.userId) ?? [],
          locationCodes: locCodesByUser.get(m.userId) ?? [],
          createdAt: m.createdAt,
        };
      });
    });
  }

  @RequirePermissions('user:admin')
  @RequireRecentAuth()
  @Post('users/invite')
  async inviteUser(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const parsed = inviteUserSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid invitation payload',
        details: z.treeifyError(parsed.error),
      });
    }

    const auth = getAuthContext(req);
    const { email, fullName, roleCode, locationScope, locationIds } = parsed.data;
    const normalizedEmail = email.toLowerCase();

    if (roleCode === 'ORG_OWNER' && auth.role !== 'ORG_OWNER') {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Only an Organization Owner can invite an Organization Owner',
      });
    }

    let existingUser = await this.prisma.userProfile.findFirst({
      where: { email: { equals: normalizedEmail, mode: 'insensitive' } },
      select: { id: true, email: true, fullName: true },
    });

    if (!existingUser) {
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, '');
      const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!supabaseUrl || !serviceRoleKey) {
        throw new ServiceUnavailableException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message:
            'External email invitation requires SUPABASE_SERVICE_ROLE_KEY on the API server. Existing SidOmni users can be added by email.',
        });
      }

      const inviteRes = await fetch(`${supabaseUrl}/auth/v1/invite`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify({
          email: normalizedEmail,
          data: { full_name: fullName },
        }),
      });

      if (!inviteRes.ok) {
        const errBody = (await inviteRes.json().catch(() => ({}))) as { msg?: string; message?: string };
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: errBody.msg ?? errBody.message ?? `Failed to send invitation (${String(inviteRes.status)})`,
        });
      }

      const invitedData = (await inviteRes.json()) as { id?: string; user?: { id?: string } };
      const invitedId = invitedData.id ?? invitedData.user?.id;
      if (!invitedId) {
        throw new BadRequestException({
          errorCode: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Identity provider did not return a user ID for the invitation',
        });
      }

      existingUser = await this.prisma.userProfile.upsert({
        where: { id: invitedId },
        update: { email: normalizedEmail, fullName },
        create: { id: invitedId, email: normalizedEmail, fullName, isActive: true, mfaEnrolled: false },
        select: { id: true, email: true, fullName: true },
      });
    }

    const targetUserId = existingUser.id;
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const existingMembership = await tx.orgMembership.findUnique({
        where: { organizationId_userId: { organizationId: auth.organizationId, userId: targetUserId } },
      });
      if (existingMembership) {
        throw new ConflictException({
          errorCode: API_ERROR_CODES.CONFLICT,
          message: 'User is already a member of this organization',
        });
      }

      if (locationScope === 'ASSIGNED_LOCATIONS' && locationIds.length > 0) {
        const validLocs = await tx.location.findMany({
          where: { organizationId: auth.organizationId, id: { in: locationIds } },
          select: { id: true },
        });
        if (validLocs.length !== locationIds.length) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'One or more location IDs do not belong to this organization',
          });
        }
      }

      const role = await tx.role.findUniqueOrThrow({ where: { code: roleCode } });
      const membership = await tx.orgMembership.create({
        data: {
          organizationId: auth.organizationId,
          userId: targetUserId,
          roleId: role.id,
          isActive: true,
          locationScope,
        },
      });

      if (locationScope === 'ASSIGNED_LOCATIONS' && locationIds.length > 0) {
        await tx.userLocationAccess.createMany({
          data: locationIds.map((locationId) => ({
            organizationId: auth.organizationId,
            userId: targetUserId,
            locationId,
          })),
          skipDuplicates: true,
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'USER_INVITED',
          resourceType: 'org_membership',
          resourceId: membership.id,
          correlationId: req.correlationId ?? 'unknown',
          metadata: {
            targetUserId,
            email: normalizedEmail,
            roleCode,
            locationScope,
            locationCount: locationScope === 'ASSIGNED_LOCATIONS' ? locationIds.length : 0,
          },
        },
      });

      return {
        membershipId: membership.id,
        userId: targetUserId,
        email: normalizedEmail,
        roleCode,
        invitationStatus: 'INVITED',
      };
    });
  }

  @RequirePermissions('user:admin')
  @RequireRecentAuth()
  @Patch('users/:userId/locations')
  async updateUserLocations(
    @Param('userId', new ParseUUIDPipe({ version: '4' })) targetUserId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    const parsed = updateLocationsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid location assignment payload',
      });
    }

    const auth = getAuthContext(req);
    const { locationScope, locationIds } = parsed.data;

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const targetMembership = await tx.orgMembership.findUnique({
        where: { organizationId_userId: { organizationId: auth.organizationId, userId: targetUserId } },
        include: { role: true },
      });
      if (!targetMembership) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
          message: 'Target user does not belong to this organization',
        });
      }
      if (targetMembership.role.code === 'ORG_OWNER' && auth.role !== 'ORG_OWNER') {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.FORBIDDEN,
          message: 'Cannot modify an Organization Owner location scope',
        });
      }

      if (locationScope === 'ASSIGNED_LOCATIONS' && locationIds.length > 0) {
        const validLocs = await tx.location.findMany({
          where: { organizationId: auth.organizationId, id: { in: locationIds } },
          select: { id: true },
        });
        if (validLocs.length !== locationIds.length) {
          throw new BadRequestException({
            errorCode: API_ERROR_CODES.VALIDATION_ERROR,
            message: 'One or more location IDs do not belong to this organization',
          });
        }
      }

      await tx.orgMembership.update({
        where: { id: targetMembership.id },
        data: { locationScope },
      });

      await tx.userLocationAccess.deleteMany({
        where: { organizationId: auth.organizationId, userId: targetUserId },
      });

      if (locationScope === 'ASSIGNED_LOCATIONS' && locationIds.length > 0) {
        await tx.userLocationAccess.createMany({
          data: locationIds.map((locationId) => ({
            organizationId: auth.organizationId,
            userId: targetUserId,
            locationId,
          })),
          skipDuplicates: true,
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'USER_LOCATIONS_UPDATED',
          resourceType: 'org_membership',
          resourceId: targetMembership.id,
          correlationId: req.correlationId ?? 'unknown',
          metadata: {
            targetUserId,
            locationScope,
            locationIds: locationScope === 'ASSIGNED_LOCATIONS' ? locationIds : [],
          },
        },
      });

      return { membershipId: targetMembership.id, userId: targetUserId, locationScope, locationIds };
    });
  }

  @RequirePermissions('user:admin')
  @RequireRecentAuth()
  @Patch('users/:userId/status')
  async updateUserStatus(
    @Param('userId', new ParseUUIDPipe({ version: '4' })) targetUserId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    const parsed = updateStatusSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid status payload',
      });
    }

    const auth = getAuthContext(req);
    if (targetUserId === auth.userId && !parsed.data.isActive) {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'You cannot suspend your own organization membership',
      });
    }

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const targetMembership = await tx.orgMembership.findUnique({
        where: { organizationId_userId: { organizationId: auth.organizationId, userId: targetUserId } },
        include: { role: true },
      });
      if (!targetMembership) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
          message: 'Target user does not belong to this organization',
        });
      }
      if (targetMembership.role.code === 'ORG_OWNER' && auth.role !== 'ORG_OWNER') {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.FORBIDDEN,
          message: 'Only an Organization Owner can suspend or activate an Organization Owner',
        });
      }

      if (targetMembership.role.code === 'ORG_OWNER' && !parsed.data.isActive) {
        const lockedOwners = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT m.id
          FROM public.org_memberships m
          INNER JOIN public.roles r ON r.id = m.role_id
          WHERE m.organization_id = ${auth.organizationId}::uuid
            AND r.code = 'ORG_OWNER'
            AND m.is_active = TRUE
          FOR UPDATE OF m
        `;
        if (lockedOwners.length <= 1) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.LAST_OWNER_PROTECTED,
            message: 'Cannot suspend the last active Organization Owner',
          });
        }
      }

      const updated = await tx.orgMembership.update({
        where: { id: targetMembership.id },
        data: { isActive: parsed.data.isActive },
      });

      if (!parsed.data.isActive) {
        await tx.userSession.updateMany({
          where: { organizationId: auth.organizationId, userId: targetUserId, status: 'ACTIVE' },
          data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'USER_SUSPENDED' },
        });
      }

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: parsed.data.isActive ? 'USER_ACTIVATED' : 'USER_SUSPENDED',
          resourceType: 'org_membership',
          resourceId: targetMembership.id,
          correlationId: req.correlationId ?? 'unknown',
          metadata: { targetUserId, isActive: parsed.data.isActive },
        },
      });

      return { membershipId: updated.id, userId: targetUserId, isActive: updated.isActive };
    });
  }

  @RequirePermissions('user:admin')
  @RequireRecentAuth()
  @Post('users/:userId/revoke-sessions')
  async revokeUserSessions(
    @Param('userId', new ParseUUIDPipe({ version: '4' })) targetUserId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const auth = getAuthContext(req);
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const targetMembership = await tx.orgMembership.findUnique({
        where: { organizationId_userId: { organizationId: auth.organizationId, userId: targetUserId } },
      });
      if (!targetMembership) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
          message: 'Target user does not belong to this organization',
        });
      }

      const res = await tx.userSession.updateMany({
        where: { organizationId: auth.organizationId, userId: targetUserId, status: 'ACTIVE' },
        data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'ADMIN_REVOKED' },
      });

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'USER_SESSIONS_REVOKED',
          resourceType: 'org_membership',
          resourceId: targetMembership.id,
          correlationId: req.correlationId ?? 'unknown',
          metadata: { targetUserId, revokedCount: res.count },
        },
      });

      return { userId: targetUserId, revokedCount: res.count };
    });
  }

  @RequirePermissions('role:assign')
  @RequireRecentAuth()
  @Patch('users/:userId/role')
  async updateUserRole(
    @Param('userId', new ParseUUIDPipe({ version: '4' })) targetUserId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    const parsed = assignRoleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid roleCode',
      });
    }

    const auth = getAuthContext(req);
    if (parsed.data.roleCode === 'ORG_OWNER' && auth.role !== 'ORG_OWNER') {
      throw new ForbiddenException({
        errorCode: API_ERROR_CODES.FORBIDDEN,
        message: 'Only an Organization Owner can assign ORG_OWNER',
      });
    }

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const targetMembership = await tx.orgMembership.findUnique({
        where: {
          organizationId_userId: { organizationId: auth.organizationId, userId: targetUserId },
        },
        include: { role: true },
      });

      if (!targetMembership || !targetMembership.isActive) {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.ORG_ACCESS_DENIED,
          message: 'Target user does not belong to this organization',
        });
      }

      if (targetMembership.role.code === 'ORG_OWNER' && auth.role !== 'ORG_OWNER') {
        throw new ForbiddenException({
          errorCode: API_ERROR_CODES.FORBIDDEN,
          message: 'Cannot modify an Organization Owner role',
        });
      }

      // Protect the last active ORG_OWNER from demotion with row-level lock
      if (targetMembership.role.code === 'ORG_OWNER' && parsed.data.roleCode !== 'ORG_OWNER') {
        const lockedOwners = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT m.id
          FROM public.org_memberships m
          INNER JOIN public.roles r ON r.id = m.role_id
          WHERE m.organization_id = ${auth.organizationId}::uuid
            AND r.code = 'ORG_OWNER'
            AND m.is_active = TRUE
          FOR UPDATE OF m
        `;
        if (lockedOwners.length <= 1) {
          throw new ConflictException({
            errorCode: API_ERROR_CODES.LAST_OWNER_PROTECTED,
            message: 'Cannot demote the last active Organization Owner',
          });
        }
      }

      const newRole = await tx.role.findUniqueOrThrow({ where: { code: parsed.data.roleCode } });
      const updated = await tx.orgMembership.update({
        where: { id: targetMembership.id },
        data: { roleId: newRole.id },
      });

      // Immediately revoke active sessions of the target user
      await tx.userSession.updateMany({
        where: { organizationId: auth.organizationId, userId: targetUserId, status: 'ACTIVE' },
        data: { status: 'REVOKED', revokedAt: new Date(), revokedReason: 'ROLE_CHANGED' },
      });

      await tx.auditLog.create({
        data: {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'USER_ROLE_CHANGED',
          resourceType: 'org_membership',
          resourceId: targetMembership.id,
          correlationId: req.correlationId ?? 'unknown',
          metadata: {
            targetUserId,
            previousRole: targetMembership.role.code,
            newRole: newRole.code,
          },
        },
      });

      return { membershipId: updated.id, userId: targetUserId, role: newRole.code };
    });
  }

  @RequirePermissions('audit:read')
  @Get('audit-logs')
  async listAuditLogs(
    @Req() req: AuthenticatedRequest,
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
  ): Promise<{
    data: unknown[];
    meta: { page: number; limit: number; total: number; totalPages: number };
  }> {
    const auth = getAuthContext(req);
    const pageNum = Number(pageRaw ?? 1);
    const limitNum = Number(limitRaw ?? 25);
    if (!Number.isInteger(pageNum) || pageNum < 1 || !Number.isInteger(limitNum) || limitNum < 1) {
      throw new BadRequestException({
        errorCode: API_ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid pagination parameters',
      });
    }
    const page = pageNum;
    const limit = Math.min(100, limitNum);
    const skip = (page - 1) * limit;

    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const [items, total] = await Promise.all([
        tx.auditLog.findMany({
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        tx.auditLog.count(),
      ]);

      return {
        data: items.map((item) => ({
          ...item,
          metadata: redactSensitiveData(item.metadata),
        })),
        meta: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      };
    });
  }
}
