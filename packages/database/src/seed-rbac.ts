import type { PrismaClient } from '@prisma/client';
import { MFA_REQUIRED_ROLES, PERMISSIONS, ROLE_PERMISSIONS, ROLES } from '@sidomni/shared';

const ROLE_DISPLAY_NAMES: Record<(typeof ROLES)[number], string> = {
  ORG_OWNER: 'Organization Owner',
  ADMIN: 'Administrator',
  OPS_MANAGER: 'Operations Manager',
  CATALOGUE_MANAGER: 'Catalogue Manager',
  INVENTORY_MANAGER: 'Inventory Manager',
  WAREHOUSE_STAFF: 'Warehouse Staff',
  ACCOUNTANT: 'Accountant',
  CASHIER: 'Cashier',
  CUSTOMER_SUPPORT: 'Customer Support',
  AUDITOR: 'Auditor',
};

export async function seedRbacCatalog(prisma: PrismaClient): Promise<void> {
  for (const permCode of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: permCode },
      update: {},
      create: { code: permCode, description: `Permission: ${permCode}` },
    });
  }

  const allPerms = await prisma.permission.findMany();
  const permMap = new Map(allPerms.map((p) => [p.code, p.id]));

  for (const roleCode of ROLES) {
    const role = await prisma.role.upsert({
      where: { code: roleCode },
      update: {
        name: ROLE_DISPLAY_NAMES[roleCode],
        requiresMfa: MFA_REQUIRED_ROLES.has(roleCode),
      },
      create: {
        code: roleCode,
        name: ROLE_DISPLAY_NAMES[roleCode],
        requiresMfa: MFA_REQUIRED_ROLES.has(roleCode),
        isSystem: true,
      },
    });

    const targetPerms = ROLE_PERMISSIONS[roleCode];
    for (const permCode of targetPerms) {
      const permissionId = permMap.get(permCode);
      if (!permissionId) continue;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId } },
        update: {},
        create: { roleId: role.id, permissionId },
      });
    }
  }
}
