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
  Query,
  Req,
} from '@nestjs/common';
import { API_ERROR_CODES, ROLES, redactSensitiveData } from '@sidomni/shared';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { getAuthContext, type AuthenticatedRequest } from '../../security/auth.guard';
import { RequirePermissions, RequireRecentAuth } from '../../security/decorators';

const assignRoleSchema = z.object({
  roleCode: z.enum(ROLES),
});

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
  async listUsers(@Req() req: AuthenticatedRequest) {
    const auth = getAuthContext(req);
    return this.prisma.runInTenant(auth.organizationId, async (tx) => {
      const memberships = await tx.orgMembership.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: [{ createdAt: 'asc' }],
        include: {
          user: { select: { id: true, email: true, fullName: true, mfaEnrolled: true, isActive: true } },
          role: { select: { code: true, name: true } },
        },
      });
      const locAccess = await tx.userLocationAccess.findMany({
        where: { organizationId: auth.organizationId },
        include: { location: { select: { code: true } } },
      });
      const locByUser = new Map<string, string[]>();
      for (const la of locAccess) {
        const list = locByUser.get(la.userId) ?? [];
        list.push(la.location.code);
        locByUser.set(la.userId, list);
      }
      return memberships.map((m) => ({
        membershipId: m.id,
        userId: m.userId,
        email: m.user.email,
        fullName: m.user.fullName,
        mfaEnrolled: m.user.mfaEnrolled,
        roleCode: m.role.code,
        isActive: m.isActive && m.user.isActive,
        locationCodes: locByUser.get(m.userId) ?? [],
        createdAt: m.createdAt,
      }));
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
