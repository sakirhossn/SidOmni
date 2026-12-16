import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);
const { Client } = require(path.resolve('packages/database/node_modules/pg'));
const AdmZip = require(path.resolve('apps/api/node_modules/adm-zip'));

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

async function waitForJobCompletion(prisma, orgId, jobId, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await prisma.runInTenant(orgId, (tx) =>
      tx.importJob.findFirst({ where: { id: jobId, organizationId: orgId } }),
    );
    if (job && ['COMPLETED', 'PARTIALLY_FAILED', 'FAILED'].includes(job.status)) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for queued job ${jobId} to finish`);
}

async function main() {
  loadEnvLocal();

  const { PrismaService } = await import('../apps/api/dist/prisma/prisma.service.js');
  const { LocationsService } = await import('../apps/api/dist/modules/locations/locations.service.js');
  const { CatalogueService } = await import('../apps/api/dist/modules/catalogue/catalogue.service.js');
  const { InventoryService } = await import('../apps/api/dist/modules/inventory/inventory.service.js');
  const { ImportsService, validateXlsxZipArchive } = await import(
    '../apps/api/dist/modules/imports/imports.service.js'
  );
  const { processQueuedImportJob } = await import('../apps/worker/dist/main.js');
  const { ROLE_PERMISSIONS } = await import('../packages/shared/dist/index.js');

  const migrator = new Client({ connectionString: process.env.DIRECT_DATABASE_URL });
  await migrator.connect();

  const prisma = new PrismaService();
  await prisma.$connect();
  const locationsSvc = new LocationsService(prisma);
  const catalogueSvc = new CatalogueService(prisma, locationsSvc);
  const inventorySvc = new InventoryService(prisma, locationsSvc);
  const importsSvc = new ImportsService(prisma, catalogueSvc, inventorySvc, locationsSvc);

  // Start real worker process for genuine pg-boss end-to-end tests
  const workerProc = spawn(process.execPath, ['apps/worker/dist/main.js'], {
    cwd: process.cwd(),
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let workerReady = false;
  workerProc.stdout.on('data', (chunk) => {
    if (chunk.toString().includes('SidOmni worker started')) {
      workerReady = true;
    }
  });
  for (let i = 0; i < 40 && !workerReady; i++) {
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(workerReady, true, 'Background worker must start and listen on pg-boss');

  const ts = Date.now();
  const uOwner = crypto.randomUUID();
  const uStaff = crypto.randomUUID();
  let orgId = null;

  try {
    const orgRow = await migrator.query(
      `INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Phase02.2 Corrections ${ts}`, `p22-org-${ts}`],
    );
    orgId = orgRow.rows[0].id;

    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6)`,
      [uOwner, `p22.owner.${ts}@example.in`, 'Owner', uStaff, `p22.staff.${ts}@example.in`, 'Staff'],
    );

    const rolesRes = await migrator.query(
      `SELECT id, code FROM public.roles WHERE code IN ('ORG_OWNER', 'WAREHOUSE_STAFF')`,
    );
    const roleMap = new Map(rolesRes.rows.map((r) => [r.code, r.id]));
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope)
       VALUES ($1, $2, $3, 'ALL_LOCATIONS'), ($1, $4, $5, 'NO_LOCATIONS')`,
      [orgId, uOwner, roleMap.get('ORG_OWNER'), uStaff, roleMap.get('WAREHOUSE_STAFF')],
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
    const staffAuth = makeAuth(uStaff, 'WAREHOUSE_STAFF');

    // Setup 2 locations via service
    const locA = await locationsSvc.createLocation(
      ownerAuth,
      { code: 'WH-A', name: 'Warehouse A', locationType: 'WAREHOUSE' },
      'c-loc-a',
    );
    const locB = await locationsSvc.createLocation(
      ownerAuth,
      { code: 'WH-B', name: 'Warehouse B', locationType: 'WAREHOUSE' },
      'c-loc-b',
    );

    // 13 & 14: Location authorization & revocation of final location assignment
    // Staff starts with NO_LOCATIONS -> 0 locations visible, access denied on WH-A
    const initialStaffLocs = await locationsSvc.listLocations(staffAuth, true);
    assert.equal(initialStaffLocs.length, 0, 'NO_LOCATIONS user must see 0 locations (not unrestricted)');
    await assert.rejects(
      () =>
        prisma.runInTenant(orgId, (tx) => locationsSvc.assertLocationAccess(tx, staffAuth, locA.id)),
      /access/i,
    );

    // Assign WH-A -> ASSIGNED_LOCATIONS
    await locationsSvc.setUserLocationAccess(ownerAuth, uStaff, [locA.id], 'c-assign');
    const assignedLocs = await locationsSvc.listLocations(staffAuth, true);
    assert.equal(assignedLocs.length, 1);
    assert.equal(assignedLocs[0].id, locA.id);
    // Staff still cannot access WH-B
    await assert.rejects(
      () =>
        prisma.runInTenant(orgId, (tx) => locationsSvc.assertLocationAccess(tx, staffAuth, locB.id)),
      /access/i,
    );

    // Revoke final location assignment -> must revert to NO_LOCATIONS, NOT unrestricted!
    const revoked = await locationsSvc.setUserLocationAccess(ownerAuth, uStaff, [], 'c-revoke');
    assert.equal(revoked.locationScope, 'NO_LOCATIONS');
    const afterRevokeLocs = await locationsSvc.listLocations(staffAuth, true);
    assert.equal(afterRevokeLocs.length, 0, 'Revoking final location must result in NO_LOCATIONS');
    // Re-assign WH-A for staff export/import tests below
    await locationsSvc.setUserLocationAccess(ownerAuth, uStaff, [locA.id], 'c-reassign');
    console.log('PASS [13,14] Explicit location scopes & final-assignment revocation');

    // 5, 6, 7: All 5 import types via genuine pg-boss worker + sync
    // 7a. LOCATIONS via pg-boss worker
    const locCsv = `code,name,location_type,city,state,pincode,is_active\r\nWH-Q1,Queued WH,WAREHOUSE,Pune,MH,411001,true\r\n`;
    const locPrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'LOCATIONS',
      importMode: 'CREATE_ONLY',
      fileName: 'locs.csv',
      base64Data: Buffer.from(locCsv).toString('base64'),
      idempotencyKey: `imp-loc-${ts}`,
    });
    const locConf = await importsSvc.confirmImport(ownerAuth, locPrev.jobId, 'c-q-loc', { async: true });
    assert.equal(locConf.queued, true);
    const locDone = await waitForJobCompletion(prisma, orgId, locPrev.jobId);
    assert.equal(locDone.status, 'COMPLETED');
    assert.equal(locDone.appliedRows, 1);
    const createdLocQ1 = await prisma.runInTenant(orgId, (tx) =>
      tx.location.findUnique({ where: { organizationId_code: { organizationId: orgId, code: 'WH-Q1' } } }),
    );
    assert.ok(createdLocQ1, 'Queued LOCATIONS import must create WH-Q1 in PostgreSQL');

    // 7b. PRODUCTS via pg-boss worker
    const prodCsv = `product_name,product_type,master_sku,variant_name,mrp_inr,selling_price_inr,hsn_code,gst_rate_pct,unit_of_measurement,status\r\nWorker Tee,VARIABLE,SKU-P22-1,Default,599.00,499.00,61091000,5,PCS,ACTIVE\r\n`;
    const prodPrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'PRODUCTS',
      importMode: 'CREATE_ONLY',
      fileName: 'prods.csv',
      base64Data: Buffer.from(prodCsv).toString('base64'),
      idempotencyKey: `imp-prod-${ts}`,
    });
    await importsSvc.confirmImport(ownerAuth, prodPrev.jobId, 'c-q-prod', { async: true });
    const prodDone = await waitForJobCompletion(prisma, orgId, prodPrev.jobId);
    assert.equal(prodDone.status, 'COMPLETED');
    const createdProd = await prisma.runInTenant(orgId, (tx) =>
      tx.product.findFirst({ where: { organizationId: orgId, name: 'Worker Tee' } }),
    );
    assert.ok(createdProd, 'Queued PRODUCTS import must create product in PostgreSQL');

    // 5 & 7c. VARIANTS via pg-boss worker
    const varCsv = `product_slug,master_sku,variant_name,mrp_inr,selling_price_inr,weight_grams,reorder_level,safety_stock\r\n${createdProd.slug},SKU-P22-2,Large,649.00,549.00,250,5,2\r\n`;
    const varPrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'VARIANTS',
      importMode: 'CREATE_ONLY',
      fileName: 'vars.csv',
      base64Data: Buffer.from(varCsv).toString('base64'),
      idempotencyKey: `imp-var-${ts}`,
    });
    await importsSvc.confirmImport(ownerAuth, varPrev.jobId, 'c-q-var', { async: true });
    const varDone = await waitForJobCompletion(prisma, orgId, varPrev.jobId);
    assert.equal(varDone.status, 'COMPLETED');
    const variant1 = await prisma.runInTenant(orgId, (tx) =>
      tx.productVariant.findUnique({
        where: { organizationId_masterSku: { organizationId: orgId, masterSku: 'SKU-P22-2' } },
      }),
    );
    assert.ok(variant1, 'Queued VARIANTS import must create SKU-P22-2 in PostgreSQL');

    // 7d. OPENING_STOCK via pg-boss worker (20 units @ Rs 200)
    const openCsv = `master_sku,location_code,quantity,unit_cost_inr,reason\r\nSKU-P22-2,WH-A,20,200.00,Opening stock\r\n`;
    const openPrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'OPENING_STOCK',
      importMode: 'CREATE_ONLY',
      fileName: 'open.csv',
      base64Data: Buffer.from(openCsv).toString('base64'),
      idempotencyKey: `imp-open-${ts}`,
    });
    await importsSvc.confirmImport(ownerAuth, openPrev.jobId, 'c-q-open', { async: true });
    const openDone = await waitForJobCompletion(prisma, orgId, openPrev.jobId);
    assert.equal(openDone.status, 'COMPLETED');

    // 1, 2, 3, 4 & 7e. STOCK_ADJUSTMENTS (POSITIVE_ADJUSTMENT, NEGATIVE_ADJUSTMENT, STOCK_RECEIPT, STOCK_ISSUE) via pg-boss worker!
    const adjCsv = [
      'master_sku,location_code,movement_type,quantity,unit_cost_inr,reason',
      'SKU-P22-2,WH-A,POSITIVE_ADJUSTMENT,10,200.00,Cycle gain',
      'SKU-P22-2,WH-A,NEGATIVE_ADJUSTMENT,4,,Cycle loss',
      'SKU-P22-2,WH-A,STOCK_RECEIPT,6,250.00,PO receipt',
      'SKU-P22-2,WH-A,STOCK_ISSUE,2,,Sample issue',
    ].join('\r\n');
    const adjPrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'STOCK_ADJUSTMENTS',
      importMode: 'CREATE_ONLY',
      fileName: 'adj.csv',
      base64Data: Buffer.from(adjCsv).toString('base64'),
      idempotencyKey: `imp-adj-${ts}`,
    });
    await importsSvc.confirmImport(ownerAuth, adjPrev.jobId, 'c-q-adj', { async: true });
    const adjDone = await waitForJobCompletion(prisma, orgId, adjPrev.jobId);
    assert.equal(adjDone.status, 'COMPLETED');
    assert.equal(adjDone.appliedRows, 4);

    // Verify final balance: 20 + 10 - 4 + 6 - 2 = 30
    const balAfter = await prisma.runInTenant(orgId, (tx) =>
      tx.inventoryBalance.findFirst({
        where: { organizationId: orgId, variantId: variant1.id, locationId: locA.id, binId: null },
      }),
    );
    assert.equal(balAfter.physicalQty, 30, '20 + 10 - 4 + 6 - 2 must equal 30');
    console.log('PASS [1-7] All 5 import types + pos/neg adjustments + receipt/issue via pg-boss worker');

    // 8. Queue submission failure -> job must NOT stay stranded in QUEUED
    const failQueuePrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'LOCATIONS',
      importMode: 'CREATE_ONLY',
      fileName: 'qfail.csv',
      base64Data: Buffer.from(`code,name,location_type\r\nWH-QFAIL,Fail,WAREHOUSE\r\n`).toString('base64'),
      idempotencyKey: `imp-qfail-${ts}`,
    });
    const origGetBoss = importsSvc.getBoss.bind(importsSvc);
    importsSvc.getBoss = async () => null;
    await assert.rejects(
      () => importsSvc.confirmImport(ownerAuth, failQueuePrev.jobId, 'c-qfail', { async: true }),
      /enqueue/i,
    );
    importsSvc.getBoss = origGetBoss;
    const strandedCheck = await prisma.runInTenant(orgId, (tx) =>
      tx.importJob.findUnique({ where: { id: failQueuePrev.jobId } }),
    );
    assert.equal(strandedCheck.status, 'FAILED', 'Failed queue dispatch must mark job FAILED, never QUEUED');
    assert.ok(strandedCheck.lastError, 'lastError must be recorded on queue dispatch failure');
    console.log('PASS [8] Queue submission failure marks job FAILED (no stranded QUEUED)');

    // 9 & 10. Worker interruption & recovery + duplicate job execution
    const recPrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'STOCK_ADJUSTMENTS',
      importMode: 'CREATE_ONLY',
      fileName: 'rec.csv',
      base64Data: Buffer.from(
        [
          'master_sku,location_code,movement_type,quantity,unit_cost_inr,reason',
          'SKU-P22-2,WH-A,POSITIVE_ADJUSTMENT,5,200.00,Row 1',
          'SKU-P22-2,WH-A,POSITIVE_ADJUSTMENT,3,200.00,Row 2',
        ].join('\r\n'),
      ).toString('base64'),
      idempotencyKey: `imp-rec-${ts}`,
    });
    // Simulate crash: mark job PROCESSING with stale claimed_at and row 1 already APPLIED
    const recRows = await prisma.runInTenant(orgId, (tx) =>
      tx.importJobRow.findMany({ where: { jobId: recPrev.jobId }, orderBy: { rowNumber: 'asc' } }),
    );
    await prisma.runInTenant(orgId, async (tx) => {
      await tx.$executeRaw`
        UPDATE public.import_jobs SET status = 'PROCESSING', claimed_at = NOW() - INTERVAL '10 minutes', claimed_by = 'crashed-worker'
        WHERE id = ${recPrev.jobId}::uuid
      `;
      await tx.importJobRow.update({ where: { id: recRows[0].id }, data: { status: 'APPLIED', appliedAt: new Date() } });
    });
    const recovered = await processQueuedImportJob(
      prisma,
      { organizationId: orgId, jobId: recPrev.jobId, actorUserId: uOwner },
      'recovery-worker',
      'corr-rec',
    );
    assert.equal(recovered.status, 'COMPLETED');
    assert.equal(recovered.applied, 2);
    // Only row 2 (+3) should have been applied -> 30 + 3 = 33
    const balRec = await prisma.runInTenant(orgId, (tx) =>
      tx.inventoryBalance.findFirst({
        where: { organizationId: orgId, variantId: variant1.id, locationId: locA.id, binId: null },
      }),
    );
    assert.equal(balRec.physicalQty, 33, 'Recovery must only execute PENDING row 2 (+3), not duplicate row 1');
    // Duplicate execution check
    const dupExec = await processQueuedImportJob(
      prisma,
      { organizationId: orgId, jobId: recPrev.jobId, actorUserId: uOwner },
      'dup-worker',
      'corr-dup',
    );
    assert.equal(dupExec.status, 'SKIPPED_ALREADY_CLAIMED');
    console.log('PASS [9,10] Worker interruption recovery & duplicate job execution prevention');

    // 11 & 12. Partial import failure, safe retry & invalid stock/cost values
    const partialCsv = [
      'master_sku,location_code,movement_type,quantity,unit_cost_inr,reason',
      'SKU-P22-2,WH-A,POSITIVE_ADJUSTMENT,2,200.00,Valid row',
      'SKU-P22-2,WH-A,NEGATIVE_ADJUSTMENT,9999,,Exceeds stock',
      'SKU-P22-2,WH-A,POSITIVE_ADJUSTMENT,-5,abc,Invalid qty and cost',
    ].join('\r\n');
    const partPrev = await importsSvc.previewImport(ownerAuth, {
      jobType: 'STOCK_ADJUSTMENTS',
      importMode: 'CREATE_ONLY',
      fileName: 'partial.csv',
      base64Data: Buffer.from(partialCsv).toString('base64'),
      idempotencyKey: `imp-part-${ts}`,
    });
    assert.equal(partPrev.errorRows, 1, 'Invalid negative qty and cost abc must be rejected in preview');
    const partExec = await importsSvc.confirmImport(ownerAuth, partPrev.jobId, 'c-part', { async: false });
    assert.equal(partExec.job.status, 'PARTIALLY_FAILED');
    assert.equal(partExec.job.appliedRows, 1);
    assert.equal(partExec.job.failedRows, 2);
    // Retry: row 1 (+2 -> 35) must NOT be re-applied; row 2 still fails negative stock
    const retryExec = await importsSvc.retryImport(ownerAuth, partPrev.jobId, 'c-retry');
    assert.equal(retryExec.newlyApplied, 0);
    assert.equal(retryExec.job.status, 'PARTIALLY_FAILED');
    const balPart = await prisma.runInTenant(orgId, (tx) =>
      tx.inventoryBalance.findFirst({
        where: { organizationId: orgId, variantId: variant1.id, locationId: locA.id, binId: null },
      }),
    );
    assert.equal(balPart.physicalQty, 35, 'Partial retry must not duplicate already-applied row (+2)');
    console.log('PASS [11,12] Partial import failure, safe retry & invalid value rejection');

    // 15. Permission changes after export generation (cost permission & location scope)
    const mgrAuth = makeAuth(uStaff, 'INVENTORY_MANAGER');
    await migrator.query(
      `UPDATE public.org_memberships SET role_id = (SELECT id FROM public.roles WHERE code = 'INVENTORY_MANAGER')
       WHERE organization_id = $1 AND user_id = $2`,
      [orgId, uStaff],
    );
    const expJob = await importsSvc.createExportJob(mgrAuth, 'INVENTORY', 'csv', {});
    // Revoke WH-A from manager -> downloadExportJob must reject with 403!
    await locationsSvc.setUserLocationAccess(ownerAuth, uStaff, [], 'c-revoke-exp');
    await assert.rejects(
      () => importsSvc.downloadExportJob(mgrAuth, expJob.id),
      /narrowed|revoked|403/i,
    );
    // Also verify cost permission revocation rejects download even if location restored
    await locationsSvc.setUserLocationAccess(ownerAuth, uStaff, [locA.id], 'c-restore-exp');
    const downgradedAuth = { ...mgrAuth, role: 'CATALOGUE_MANAGER' };
    await assert.rejects(
      () => importsSvc.downloadExportJob(downgradedAuth, expJob.id),
      /FORBIDDEN|permission|requires/i,
    );
    console.log('PASS [15] Export download revalidates location scope & cost permissions');

    // 16. Full ledger and valuation reconciliation
    const cleanRec = await inventorySvc.reconcileBalancesWithLedger(ownerAuth);
    assert.equal(cleanRec.balanced, true, `Ledger and balances must reconcile before tamper test: ${JSON.stringify(cleanRec)}`);
    // Simulate balance value mismatch via migrator (bypassing app service) and verify detection
    const updRes = await migrator.query(
      `UPDATE public.inventory_balances SET total_value_paise = total_value_paise + 500
       WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3 AND bin_id IS NULL`,
      [orgId, variant1.id, locA.id],
    );
    assert.equal(updRes.rowCount, 1, 'Tamper update must affect 1 balance row');
    const dirtyRec = await inventorySvc.reconcileBalancesWithLedger(ownerAuth);
    assert.equal(dirtyRec.balanced, false, `Expected dirtyRec.balanced=false, got ${JSON.stringify(dirtyRec)}`);
    assert.ok(
      dirtyRec.mismatches.some((m) => m.mismatchType === 'BALANCE_LEDGER_DIVERGENCE'),
      'Reconciliation must detect BALANCE_LEDGER_DIVERGENCE without silently altering history',
    );
    console.log('PASS [16] Full ledger and valuation reconciliation (clean + mismatch detection)');

    // 17. Bounded spreadsheet decompression (> 20 MB uncompressed DEFLATE payload rejected while streaming)
    const bombBuf = Buffer.alloc(21 * 1024 * 1024, 0x41);
    const bombZip = new AdmZip();
    bombZip.addFile('xl/worksheets/sheet1.xml', bombBuf);
    const bombArchive = bombZip.toBuffer();
    assert.ok(bombArchive.length < 5 * 1024 * 1024, 'Compressed bomb is < 5 MB');
    await assert.rejects(
      () => validateXlsxZipArchive(bombArchive),
      /safety limit|compression ratio/i,
    );
    console.log('PASS [17] Bounded streaming XLSX decompression rejects >20 MB / high-ratio payload');

    console.log('\nALL 17 PHASE 02.2 MANDATORY REGRESSION CHECKS PASSED.');
  } finally {
    workerProc.kill('SIGTERM');
    const { QueueService } = require(path.resolve('apps/api/dist/common/queue.service.js'));
    await QueueService.getSharedFallback().onModuleDestroy().catch(() => undefined);
    if (orgId) {
      await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => undefined);
    }
    await migrator
      .query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2)`, [uOwner, uStaff])
      .catch(() => undefined);
    await prisma.$disconnect();
    await migrator.end();
  }
}

main().catch((err) => {
  console.error('Phase 02.2 verification failed:', err);
  process.exit(1);
});
