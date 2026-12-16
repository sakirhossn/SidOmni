import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Client, Pool } = require(path.resolve('packages/database/node_modules/pg'));

function loadEnvLocal() {
  const envPath = path.resolve('.env.local');
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)=(.*)$/);
    if (m) {
      const val = m[2].trim().replace(/^["']|["']$/g, '');
      if (!process.env[m[1]]) {
        process.env[m[1]] = val;
      }
    }
  }
}

async function main() {
  loadEnvLocal();
  const migrator = new Client({ connectionString: process.env.DIRECT_DATABASE_URL });
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const concPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  await migrator.connect();

  const ts = Date.now();
  const u1 = crypto.randomUUID();
  const u2 = crypto.randomUUID();
  let orgAId = null;
  let orgBId = null;

  try {
    const orgARow = await migrator.query(
      `INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Closure Org A ${ts}`, `closure-org-a-${ts}`],
    );
    orgAId = orgARow.rows[0].id;
    const orgBRow = await migrator.query(
      `INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Closure Org B ${ts}`, `closure-org-b-${ts}`],
    );
    orgBId = orgBRow.rows[0].id;

    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6)`,
      [u1, `u1.${ts}@example.in`, 'Owner One', u2, `u2.${ts}@example.in`, 'Owner Two'],
    );
    const ownerRole = await migrator.query(`SELECT id FROM public.roles WHERE code = 'ORG_OWNER'`);
    const adminRole = await migrator.query(`SELECT id FROM public.roles WHERE code = 'ADMIN'`);
    const ownerRoleId = ownerRole.rows[0].id;
    const adminRoleId = adminRole.rows[0].id;

    // Org A has u1 (ORG_OWNER) and u2 (ORG_OWNER)
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id) VALUES ($1, $2, $3), ($1, $4, $3)`,
      [orgAId, u1, ownerRoleId, u2],
    );
    // Org B has u2 (ORG_OWNER) only
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id) VALUES ($1, $2, $3)`,
      [orgBId, u2, ownerRoleId],
    );

    // 1. Tenant isolation: authorized records present AND unauthorized records absent
    const c1 = await pool.connect();
    try {
      await c1.query('BEGIN');
      await c1.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgAId]);
      const rowsA = await c1.query(`SELECT organization_id, user_id FROM public.org_memberships`);
      await c1.query('COMMIT');
      assert.equal(rowsA.rows.length, 2, 'Org A must see its 2 authorized memberships');
      assert.ok(rowsA.rows.some((r) => r.user_id === u1), 'Authorized u1 must be present in Org A');
      assert.ok(rowsA.rows.every((r) => r.organization_id === orgAId), 'Unauthorized Org B rows must be absent');
    } finally {
      c1.release();
    }

    // 2. Connection-pool tenant isolation (reusing max=1 pool connection without SET LOCAL)
    const c2 = await pool.connect();
    try {
      const leaked = await c2.query(`SELECT id FROM public.org_memberships`);
      assert.equal(leaked.rows.length, 0, 'Pooled connection must fail closed when app.current_org_id is unset');

      await c2.query('BEGIN');
      await c2.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgBId]);
      const rowsB = await c2.query(`SELECT organization_id, user_id FROM public.org_memberships`);
      await c2.query('COMMIT');
      assert.equal(rowsB.rows.length, 1, 'Org B must see only its 1 authorized membership');
      assert.equal(rowsB.rows[0].user_id, u2);
      assert.equal(rowsB.rows[0].organization_id, orgBId);
    } finally {
      c2.release();
    }
    console.info('PASS [DB-1] Tenant isolation (positive/negative presence) & connection-pool isolation');

    // 3. Concurrent last-owner demotion with FOR UPDATE OF m
    const attemptDemote = async (targetUserId) => {
      const client = await concPool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgAId]);
        const lockedOwners = await client.query(
          `SELECT m.id FROM public.org_memberships m
           INNER JOIN public.roles r ON r.id = m.role_id
           WHERE m.organization_id = $1::uuid AND r.code = 'ORG_OWNER' AND m.is_active = TRUE
           FOR UPDATE OF m`,
          [orgAId],
        );
        if (lockedOwners.rows.length <= 1) {
          await client.query('ROLLBACK');
          return 'LAST_OWNER_PROTECTED';
        }
        await client.query(
          `UPDATE public.org_memberships SET role_id = $1 WHERE organization_id = $2::uuid AND user_id = $3::uuid`,
          [adminRoleId, orgAId, targetUserId],
        );
        await client.query('COMMIT');
        return 'DEMOTED';
      } finally {
        client.release();
      }
    };

    const results = (await Promise.all([attemptDemote(u1), attemptDemote(u2)])).sort();
    assert.deepEqual(
      results,
      ['DEMOTED', 'LAST_OWNER_PROTECTED'],
      `Concurrent demotion must allow 1 and protect the last owner, got ${JSON.stringify(results)}`,
    );
    const remaining = await migrator.query(
      `SELECT m.user_id FROM public.org_memberships m INNER JOIN public.roles r ON r.id = m.role_id WHERE m.organization_id = $1 AND r.code = 'ORG_OWNER' AND m.is_active = TRUE`,
      [orgAId],
    );
    assert.equal(remaining.rows.length, 1, 'Exactly 1 active ORG_OWNER must remain');
    console.info('PASS [DB-2] Concurrent last-owner demotion serialized via FOR UPDATE OF m');
  } finally {
    if (orgAId) await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgAId]);
    if (orgBId) await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgBId]);
    await migrator.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2)`, [u1, u2]);
    await migrator.end();
    await pool.end();
    await concPool.end();
  }
}

main().catch((err) => {
  console.error('DB CLOSURE TEST FAILED:', err);
  process.exit(1);
});
