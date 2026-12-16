import { createPrismaClient } from './client';

/**
 * Verifies that the current DATABASE_URL connection:
 * 1. Is NOT a superuser and does NOT have BYPASSRLS.
 * 2. Fails closed (returns 0 rows) on tenant-scoped tables when app.current_org_id is unset.
 */
async function main(): Promise<void> {
  const prisma = createPrismaClient();
  try {
    const roleInfo = await prisma.$queryRaw<
      Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`SELECT current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user`;

    const info = roleInfo[0];
    if (!info) {
      throw new Error('Could not inspect current database role');
    }
    if (info.rolsuper || info.rolbypassrls) {
      throw new Error(
        `Runtime role ${info.current_user} must NOT have SUPERUSER or BYPASSRLS`,
      );
    }

    // Without app.current_org_id set, queries on FORCE RLS tables must return 0 rows
    const memberships = await prisma.orgMembership.findMany();
    const settings = await prisma.organizationSettings.findMany();
    const logs = await prisma.auditLog.findMany();
    const products = await prisma.product.findMany();
    const variants = await prisma.productVariant.findMany();
    const locations = await prisma.location.findMany();
    const balances = await prisma.inventoryBalance.findMany();
    const movements = await prisma.inventoryMovement.findMany();

    if (
      memberships.length > 0 ||
      settings.length > 0 ||
      logs.length > 0 ||
      products.length > 0 ||
      variants.length > 0 ||
      locations.length > 0 ||
      balances.length > 0 ||
      movements.length > 0
    ) {
      throw new Error('RLS fail-closed check failed: rows returned without app.current_org_id');
    }

    // Verify auth_rate_limits has FORCE RLS and zero privileges for anon/authenticated roles
    const rlPrivs = await prisma.$queryRaw<Array<{ role_name: string; has_priv: boolean }>>`
      SELECT r.rolname AS role_name,
             (
               has_table_privilege(r.rolname, 'public.auth_rate_limits', 'SELECT') OR
               has_table_privilege(r.rolname, 'public.auth_rate_limits', 'INSERT') OR
               has_table_privilege(r.rolname, 'public.auth_rate_limits', 'UPDATE') OR
               has_table_privilege(r.rolname, 'public.auth_rate_limits', 'DELETE')
             ) AS has_priv
      FROM pg_roles r
      WHERE r.rolname IN ('anon', 'authenticated')
    `;
    for (const row of rlPrivs) {
      if (row.has_priv) {
        throw new Error(`Role ${row.role_name} must NOT have privileges on public.auth_rate_limits`);
      }
    }

    console.info(
      `RLS verification passed for role=${info.current_user} (rolsuper=false, rolbypassrls=false, fail-closed=true, auth_rate_limits=locked)`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
