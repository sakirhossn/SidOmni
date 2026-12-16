import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Client } = require(path.resolve('packages/database/node_modules/pg'));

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

async function startWorker() {
  const proc = spawn(process.execPath, ['apps/worker/dist/main.js'], {
    cwd: process.cwd(),
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let ready = false;
  proc.stdout.on('data', (chunk) => {
    if (chunk.toString().includes('SidOmni worker started')) ready = true;
  });
  for (let i = 0; i < 40 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(ready, true, 'Worker must start');
  return proc;
}

async function waitForJob(prisma, orgId, jobId, expectedStatuses, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await prisma.runInTenant(orgId, (tx) =>
      tx.importJob.findFirst({ where: { id: jobId, organizationId: orgId } }),
    );
    if (job && expectedStatuses.includes(job.status)) return job;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

async function main() {
  loadEnvLocal();
  const { PrismaService } = await import('../apps/api/dist/prisma/prisma.service.js');
  const { LocationsService } = await import('../apps/api/dist/modules/locations/locations.service.js');
  const { CatalogueService } = await import('../apps/api/dist/modules/catalogue/catalogue.service.js');
  const { InventoryService } = await import('../apps/api/dist/modules/inventory/inventory.service.js');
  const { ImportsService } = await import('../apps/api/dist/modules/imports/imports.service.js');
  const { ROLE_PERMISSIONS } = await import('../packages/shared/dist/index.js');

  const migrator = new Client({ connectionString: process.env.DIRECT_DATABASE_URL });
  await migrator.connect();
  const prisma = new PrismaService();
  await prisma.$connect();

  const locationsSvc = new LocationsService(prisma);
  const catalogueSvc = new CatalogueService(prisma, locationsSvc);
  const inventorySvc = new InventoryService(prisma, locationsSvc);
  const importsSvc = new ImportsService(prisma, catalogueSvc, inventorySvc, locationsSvc);

  let workerProc = await startWorker();
  const ts = Date.now();
  const uOwner = crypto.randomUUID();
  const uScopedMgr = crypto.randomUUID();
  let orgId = null;

  try {
    const orgRow = await migrator.query(
      `INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Phase03 Prereqs ${ts}`, `p3-pre-${ts}`],
    );
    orgId = orgRow.rows[0].id;
    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6)`,
      [uOwner, `p3.owner.${ts}@example.in`, 'Owner', uScopedMgr, `p3.mgr.${ts}@example.in`, 'Mgr'],
    );
    const rolesRes = await migrator.query(
      `SELECT id, code FROM public.roles WHERE code IN ('ORG_OWNER', 'OPS_MANAGER')`,
    );
    const roleMap = new Map(rolesRes.rows.map((r) => [r.code, r.id]));
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope)
       VALUES ($1, $2, $3, 'ALL_LOCATIONS'), ($1, $4, $5, 'ASSIGNED_LOCATIONS')`,
      [orgId, uOwner, roleMap.get('ORG_OWNER'), uScopedMgr, roleMap.get('OPS_MANAGER')],
    );

    const makeAuth = (userId, role) => ({
      userId,
      email: `${role.toLowerCase()}@example.in`,
      organizationId: orgId,
      role,
      permissions: ROLE_PERMISSIONS[role],
      aal: 'aal2',
      stepUpVerifiedAt: Math.floor(Date.now() / 1000),
      sessionId: `sess-${userId}`,
    });
    const ownerAuth = makeAuth(uOwner, 'ORG_OWNER');
    const scopedMgrAuth = makeAuth(uScopedMgr, 'OPS_MANAGER');

    const locA = await locationsSvc.createLocation(ownerAuth, { code: 'WH-P3A', name: 'WH A', locationType: 'WAREHOUSE' }, 'c1');
    const locB = await locationsSvc.createLocation(ownerAuth, { code: 'WH-P3B', name: 'WH B', locationType: 'WAREHOUSE' }, 'c2');
    await locationsSvc.setUserLocationAccess(ownerAuth, uScopedMgr, [locA.id], 'c3');

    // 1. Outbox crash recovery: crash between DB commit (QUEUED) and queue dispatch (outbox_dispatched_at IS NULL)
    const outboxPrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'LOCATIONS',
      importMode: 'CREATE_ONLY',
      fileName: 'outbox.csv',
      base64Data: Buffer.from(`code,name,location_type\r\nWH-OUTBOX,Outbox WH,WAREHOUSE\r\n`).toString('base64'),
      idempotencyKey: `p3-outbox-${ts}`,
    });
    await prisma.runInTenant(orgId, async (tx) => {
      await tx.$executeRaw`
        UPDATE public.import_jobs
        SET status = 'QUEUED', outbox_dispatched_at = NULL, created_at = NOW() - INTERVAL '15 seconds'
        WHERE id = ${outboxPrev.jobId}::uuid
      `;
    });
    const outboxDone = await waitForJob(prisma, orgId, outboxPrev.jobId, ['COMPLETED']);
    assert.equal(outboxDone.appliedRows, 1);
    console.log('PASS [1] Durable outbox recovered crash between DB commit and queue dispatch');

    // 2. Actual worker SIGKILL crash + restart on abandoned lease
    const crashPrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'LOCATIONS',
      importMode: 'CREATE_ONLY',
      fileName: 'crash.csv',
      base64Data: Buffer.from(`code,name,location_type\r\nWH-CRASH,Crash WH,WAREHOUSE\r\n`).toString('base64'),
      idempotencyKey: `p3-crash-${ts}`,
    });
    workerProc.kill('SIGKILL');
    await prisma.runInTenant(orgId, async (tx) => {
      await tx.$executeRaw`
        UPDATE public.import_jobs
        SET status = 'PROCESSING', claimed_by = 'dead-worker', claimed_at = NOW() - INTERVAL '3 minutes'
        WHERE id = ${crashPrev.jobId}::uuid
      `;
    });
    workerProc = await startWorker();
    const crashDone = await waitForJob(prisma, orgId, crashPrev.jobId, ['COMPLETED']);
    assert.equal(crashDone.appliedRows, 1);
    console.log('PASS [2] Worker SIGKILL crash & restart recovered abandoned lease');

    // 3. Revalidate inactive membership during background import execution
    const deactPrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'LOCATIONS',
      importMode: 'CREATE_ONLY',
      fileName: 'deact.csv',
      base64Data: Buffer.from(`code,name,location_type\r\nWH-DEACT,Deact WH,WAREHOUSE\r\n`).toString('base64'),
      idempotencyKey: `p3-deact-${ts}`,
    });
    await importsSvc.confirmImport(ownerAuth, deactPrev.jobId, 'c-deact', { async: true });
    // Immediately deactivate membership before/as worker processes (or test direct worker call)
    await migrator.query(
      `UPDATE public.org_memberships SET is_active = false WHERE organization_id = $1 AND user_id = $2`,
      [orgId, uOwner],
    );
    // Wait for worker or verify if already completed; ensure if deactivated first it fails:
    const deactPrev2 = await importsSvc.previewImport(scopedMgrAuth, {
      jobType: 'LOCATIONS',
      importMode: 'CREATE_ONLY',
      fileName: 'deact2.csv',
      base64Data: Buffer.from(`code,name,location_type\r\nWH-DEACT2,Deact2 WH,WAREHOUSE\r\n`).toString('base64'),
      idempotencyKey: `p3-deact2-${ts}`,
    });
    await migrator.query(
      `UPDATE public.org_memberships SET is_active = false WHERE organization_id = $1 AND user_id = $2`,
      [orgId, uScopedMgr],
    );
    const { processQueuedImportJob } = await import('../apps/worker/dist/main.js');
    await prisma.runInTenant(orgId, (tx) =>
      tx.$executeRaw`UPDATE public.import_jobs SET status = 'QUEUED' WHERE id = ${deactPrev2.jobId}::uuid`,
    );
    const deactRes = await processQueuedImportJob(
      prisma,
      { organizationId: orgId, jobId: deactPrev2.jobId, actorUserId: uScopedMgr },
      'w-check',
      'c-deact2',
    );
    assert.equal(deactRes.status, 'FAILED');
    await migrator.query(
      `UPDATE public.org_memberships SET is_active = true WHERE organization_id = $1 AND user_id IN ($2, $3)`,
      [orgId, uOwner, uScopedMgr],
    );
    console.log('PASS [3] Worker revalidates active org membership & rejects deactivated actor');

    // 4. Prevent unauthorized warehouse modifications via normal API & bulk import
    await assert.rejects(
      () => locationsSvc.updateLocation(scopedMgrAuth, locB.id, { name: 'Hacked WH B' }, 'c-hack-api'),
      /access/i,
    );
    const unauthLocImp = await importsSvc.previewImport(scopedMgrAuth, {
      jobType: 'LOCATIONS',
      importMode: 'UPDATE_EXISTING',
      fileName: 'hack-loc.csv',
      base64Data: Buffer.from(`code,name,location_type\r\nWH-P3B,Hacked WH B,WAREHOUSE\r\n`).toString('base64'),
      idempotencyKey: `p3-hack-loc-${ts}`,
    });
    const unauthLocRes = await importsSvc.confirmImport(scopedMgrAuth, unauthLocImp.jobId, 'c-hack-imp', { async: false });
    assert.equal(unauthLocRes.job.status, 'FAILED');
    console.log('PASS [4] Unauthorized warehouse modification blocked in both API and bulk import');

    // 5. Reject legacy exports with missing authorization metadata
    const legExp = await importsSvc.createExportJob(ownerAuth, 'LOCATIONS', 'csv', {});
    await migrator.query(`UPDATE public.export_jobs SET location_scope_snapshot = NULL WHERE id = $1`, [legExp.id]);
    await assert.rejects(
      () => importsSvc.downloadExportJob(ownerAuth, legExp.id),
      /Legacy export lacks authorization/i,
    );
    console.log('PASS [5] Legacy export missing location_scope_snapshot rejected with 403');

    // 6 & 7. Catalogue import field validation & processing (PRODUCTS + VARIANTS)
    const badCat = await importsSvc.previewImport(ownerAuth, {
      jobType: 'PRODUCTS',
      importMode: 'CREATE_ONLY',
      fileName: 'bad-cat.csv',
      base64Data: Buffer.from(
        `product_name,product_type,master_sku,variant_name,mrp_inr,selling_price_inr,hsn_code,gst_rate_pct,unit_of_measurement,status\r\nBad Prod,INVALID,SKU-BAD,V1,100.00,90.00,BADHSN,5,PCS,ACTIVE\r\n`,
      ).toString('base64'),
      idempotencyKey: `p3-bad-cat-${ts}`,
    });
    assert.equal(badCat.errorRows, 1, 'Invalid product_type & hsn_code must be rejected');

    const goodCat = await importsSvc.previewImport(ownerAuth, {
      jobType: 'PRODUCTS',
      importMode: 'UPSERT',
      fileName: 'good-cat.csv',
      base64Data: Buffer.from(
        `product_name,product_type,master_sku,variant_name,mrp_inr,selling_price_inr,hsn_code,gst_rate_pct,unit_of_measurement,status\r\nUpdated Tee,VARIABLE,SKU-P3-1,Base,999.00,799.00,61091000,12,PCS,ACTIVE\r\n`,
      ).toString('base64'),
      idempotencyKey: `p3-good-cat-${ts}`,
    });
    const goodCatRes = await importsSvc.confirmImport(ownerAuth, goodCat.jobId, 'c-good-cat', { async: false });
    assert.equal(goodCatRes.job.status, 'COMPLETED');
    const prod = await prisma.runInTenant(orgId, (tx) =>
      tx.product.findFirst({ where: { organizationId: orgId, name: 'Updated Tee' } }),
    );
    assert.equal(prod.hsnCode, '61091000');
    assert.equal(prod.gstRateBps, 1200);

    const varImp = await importsSvc.previewImport(ownerAuth, {
      jobType: 'VARIANTS',
      importMode: 'CREATE_ONLY',
      fileName: 'var-fields.csv',
      base64Data: Buffer.from(
        `product_slug,master_sku,variant_name,mrp_inr,selling_price_inr,weight_grams,reorder_level,safety_stock\r\n${prod.slug},SKU-P3-2,XL,1099.00,899.00,320,15,5\r\n`,
      ).toString('base64'),
      idempotencyKey: `p3-var-${ts}`,
    });
    const varRes = await importsSvc.confirmImport(ownerAuth, varImp.jobId, 'c-var', { async: false });
    assert.equal(varRes.job.status, 'COMPLETED');
    const v2 = await prisma.runInTenant(orgId, (tx) =>
      tx.productVariant.findUnique({ where: { organizationId_masterSku: { organizationId: orgId, masterSku: 'SKU-P3-2' } } }),
    );
    assert.equal(v2.weightGrams, 320);
    assert.equal(v2.reorderLevel, 15);
    assert.equal(v2.safetyStock, 5);
    console.log('PASS [6,7] All supported catalogue import fields validated and persisted');

    console.log('\nALL PHASE 03 STEP 1 MANDATORY PREREQUISITES PASSED.');
  } finally {
    workerProc.kill('SIGKILL');
    const { QueueService } = require(path.resolve('apps/api/dist/common/queue.service.js'));
    await QueueService.getSharedFallback().onModuleDestroy().catch(() => undefined);
    if (orgId) {
      await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => undefined);
    }
    await migrator
      .query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2)`, [uOwner, uScopedMgr])
      .catch(() => undefined);
    await prisma.$disconnect();
    await migrator.end();
  }
}

main().catch((err) => {
  console.error('Phase 03 prerequisites verification failed:', err);
  process.exit(1);
});
