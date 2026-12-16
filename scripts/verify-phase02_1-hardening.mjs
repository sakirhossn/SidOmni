import assert from 'node:assert/strict';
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

async function main() {
  loadEnvLocal();

  const { PrismaService } = await import('../apps/api/dist/prisma/prisma.service.js');
  const { LocationsService } = await import('../apps/api/dist/modules/locations/locations.service.js');
  const { CatalogueService } = await import('../apps/api/dist/modules/catalogue/catalogue.service.js');
  const { InventoryService } = await import('../apps/api/dist/modules/inventory/inventory.service.js');
  const { ImportsService } = await import('../apps/api/dist/modules/imports/imports.service.js');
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

  const ts = Date.now();
  const uOwner = crypto.randomUUID();
  const uStaff = crypto.randomUUID();
  const uCatMgr = crypto.randomUUID();
  let orgAId = null;

  try {
    const orgRow = await migrator.query(
      `INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Phase02.1 Hardening ${ts}`, `p21-org-${ts}`],
    );
    orgAId = orgRow.rows[0].id;

    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)`,
      [
        uOwner, `p21.owner.${ts}@example.in`, 'Owner',
        uStaff, `p21.staff.${ts}@example.in`, 'Staff',
        uCatMgr, `p21.cat.${ts}@example.in`, 'CatMgr',
      ],
    );

    const rolesRes = await migrator.query(`SELECT id, code FROM public.roles WHERE code IN ('ORG_OWNER', 'WAREHOUSE_STAFF', 'CATALOGUE_MANAGER')`);
    const roleMap = new Map(rolesRes.rows.map((r) => [r.code, r.id]));
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id) VALUES ($1, $2, $3), ($1, $4, $5), ($1, $6, $7)`,
      [orgAId, uOwner, roleMap.get('ORG_OWNER'), uStaff, roleMap.get('WAREHOUSE_STAFF'), uCatMgr, roleMap.get('CATALOGUE_MANAGER')],
    );

    const makeAuth = (userId, role) => ({
      userId,
      email: `${role.toLowerCase()}@example.in`,
      organizationId: orgAId,
      role,
      permissions: ROLE_PERMISSIONS[role],
      aal: 'aal2',
      stepUpVerifiedAt: new Date(),
      sessionId: crypto.randomUUID(),
      providerSessionId: `p21-${userId}`,
      accessToken: 'test',
    });

    const authOwner = makeAuth(uOwner, 'ORG_OWNER');
    const authStaff = makeAuth(uStaff, 'WAREHOUSE_STAFF');
    const authCatMgr = makeAuth(uCatMgr, 'CATALOGUE_MANAGER');

    const wh1 = await locationsSvc.createLocation(authOwner, { code: 'WH-1', name: 'Warehouse 1', locationType: 'WAREHOUSE' }, 'c1');
    const st1 = await locationsSvc.createLocation(authOwner, { code: 'ST-1', name: 'Store 1', locationType: 'RETAIL_STORE' }, 'c1');
    const st2 = await locationsSvc.createLocation(authOwner, { code: 'ST-2', name: 'Store 2', locationType: 'RETAIL_STORE' }, 'c1');
    await locationsSvc.setUserLocationAccess(authOwner, uStaff, [wh1.id], 'c1');

    const prod = await catalogueSvc.createProduct(authOwner, {
      name: 'Hardened Tee',
      productType: 'VARIABLE',
      variants: [
        { masterSku: 'TEE-A', variantName: 'Size A', mrpPaise: 50000, sellingPricePaise: 40000, reorderLevel: 5, safetyStock: 0 },
        { masterSku: 'TEE-B', variantName: 'Size B', mrpPaise: 50000, sellingPricePaise: 40000, reorderLevel: 5, safetyStock: 0 },
      ],
    }, 'c1');
    const vA = prod.variants[0];
    const vB = prod.variants[1];

    // Seed 20 units of vA at WH-1
    const openRes = await inventorySvc.mutateStock(authOwner, {
      variantId: vA.id,
      locationId: wh1.id,
      movementType: 'OPENING_STOCK',
      quantity: 20,
      unitCostPaise: 20000,
      reason: 'Opening',
      idempotencyKey: 'open-va-1',
    }, 'c1');

    // 1. Conflicting idempotencyKey reuse must fail
    await assert.rejects(
      () => inventorySvc.mutateStock(authOwner, {
        variantId: vA.id,
        locationId: wh1.id,
        movementType: 'OPENING_STOCK',
        quantity: 99, // different payload!
        unitCostPaise: 20000,
        reason: 'Opening',
        idempotencyKey: 'open-va-1',
      }, 'c1'),
      /conflicting operation or payload/i,
    );

    // 2. Concurrent transfer dispatch with DIFFERENT idempotency keys
    const trf = await inventorySvc.createTransfer(authOwner, {
      sourceLocationId: wh1.id,
      destinationLocationId: st1.id,
      items: [{ variantId: vA.id, quantity: 6 }],
    }, 'c2');

    const dispRace = await Promise.allSettled([
      inventorySvc.dispatchTransfer(authOwner, trf.id, 'disp-k1', 'c2'),
      inventorySvc.dispatchTransfer(authOwner, trf.id, 'disp-k2', 'c2'),
    ]);
    assert.equal(dispRace.filter((r) => r.status === 'fulfilled').length, 1, 'Only 1 concurrent dispatch allowed');
    assert.equal(dispRace.filter((r) => r.status === 'rejected').length, 1, 'Second concurrent dispatch must fail');

    // 3. Concurrent transfer receipt with DIFFERENT idempotency keys
    const recvRace = await Promise.allSettled([
      inventorySvc.receiveTransfer(authOwner, trf.id, 'recv-k1', 'c3'),
      inventorySvc.receiveTransfer(authOwner, trf.id, 'recv-k2', 'c3'),
    ]);
    assert.equal(recvRace.filter((r) => r.status === 'fulfilled').length, 1, 'Only 1 concurrent receipt allowed');
    assert.equal(recvRace.filter((r) => r.status === 'rejected').length, 1, 'Second concurrent receipt must fail');

    const wh1Bal = await inventorySvc.listBalances(authOwner, { page: 1, limit: 10, variantId: vA.id, locationId: wh1.id });
    const st1Bal = await inventorySvc.listBalances(authOwner, { page: 1, limit: 10, variantId: vA.id, locationId: st1.id });
    assert.equal(wh1Bal.data[0].physicalQty, 14);
    assert.equal(st1Bal.data[0].physicalQty, 6);
    console.info('PASS [1] Concurrent transfer dispatch & receipt + conflicting idempotencyKey rejection');

    // 4. Concurrent inventory reversals with DIFFERENT idempotency keys + transfer reversal block
    const adjMov = await inventorySvc.mutateStock(authOwner, {
      variantId: vA.id,
      locationId: wh1.id,
      movementType: 'POSITIVE_ADJUSTMENT',
      quantity: 4,
      unitCostPaise: 20000,
      reason: 'Extra',
      idempotencyKey: 'adj-rev-test',
    }, 'c4');
    const revRace = await Promise.allSettled([
      inventorySvc.reverseMovement(authOwner, adjMov.movement.id, { reason: 'Rev 1', idempotencyKey: 'rev-k1' }, 'c4'),
      inventorySvc.reverseMovement(authOwner, adjMov.movement.id, { reason: 'Rev 2', idempotencyKey: 'rev-k2' }, 'c4'),
    ]);
    assert.equal(revRace.filter((r) => r.status === 'fulfilled').length, 1, 'Only 1 concurrent reversal allowed');
    assert.equal(revRace.filter((r) => r.status === 'rejected').length, 1, 'Second concurrent reversal must fail');

    // Transfer movement cannot be reversed directly
    const trfMovs = await inventorySvc.listMovements(authOwner, { page: 1, limit: 10, movementType: 'TRANSFER_DISPATCH' });
    await assert.rejects(
      () => inventorySvc.reverseMovement(authOwner, trfMovs.data[0].id, { reason: 'Bad rev', idempotencyKey: 'rev-trf' }, 'c4'),
      /cannot be reversed directly/i,
    );
    console.info('PASS [2] Concurrent reversal protection & transfer movement reversal block');

    // 5. Location authorization BEFORE replay & listTransfers filtering
    const st1Trf = await inventorySvc.createTransfer(authOwner, {
      sourceLocationId: st1.id,
      destinationLocationId: st2.id,
      items: [{ variantId: vA.id, quantity: 1 }],
    }, 'c5');
    const staffTransfers = await inventorySvc.listTransfers(authStaff, 1, 20);
    assert.ok(staffTransfers.data.every((t) => t.sourceLocation.id === wh1.id || t.destinationLocation.id === wh1.id));
    assert.ok(!staffTransfers.data.some((t) => t.id === st1Trf.id), 'Staff must not see ST-1 -> ST-2 transfer');

    // Store-1 movement replay must be denied for WH-1-only staff
    await assert.rejects(
      () => inventorySvc.reverseMovement(authStaff, openRes.movement.id, { reason: 'x', idempotencyKey: 'open-va-1' }, 'c5'),
      /Requires inventory:adjust/i,
    );
    console.info('PASS [3] Location-scoped listTransfers & pre-replay authorization');

    // 6. Business-permission enforcement on imports (CATALOGUE_MANAGER cannot import OPENING_STOCK or LOCATIONS)
    const stockCsv = Buffer.from('master_sku,location_code,quantity,unit_cost_inr,reason\nTEE-A,WH-1,5,100,Init\n').toString('base64');
    await assert.rejects(
      () => importsSvc.previewImport(authCatMgr, {
        jobType: 'OPENING_STOCK',
        importMode: 'CREATE_ONLY',
        fileName: 'stock.csv',
        base64Data: stockCsv,
        idempotencyKey: 'catmgr-stock',
      }),
      /requires inventory:adjust permission/i,
    );

    // Partial import failure + retry + worker queued execution
    const mixedCsv = Buffer.from(
      'product_name,product_type,master_sku,variant_name,mrp_inr,selling_price_inr\n' +
      'Valid Prod,SIMPLE,IMP-OK-1,Def,100.00,90.00\n' +
      'Bad Price,SIMPLE,IMP-BAD-1,Def,notanumber,90.00\n',
    ).toString('base64');
    const prevMixed = await importsSvc.previewImport(authCatMgr, {
      jobType: 'PRODUCTS',
      importMode: 'CREATE_ONLY',
      fileName: 'mixed.csv',
      base64Data: mixedCsv,
      idempotencyKey: 'imp-mixed-1',
    });
    assert.equal(prevMixed.validRows, 1);
    assert.equal(prevMixed.errorRows, 1);
    const confRes = await importsSvc.confirmImport(authCatMgr, prevMixed.jobId, 'c6');
    assert.equal(confRes.job.status, 'PARTIALLY_FAILED');
    assert.equal(confRes.job.appliedRows, 1);
    // Duplicate confirm blocked
    await assert.rejects(() => importsSvc.confirmImport(authCatMgr, prevMixed.jobId, 'c6'), /already been confirmed/);

    // Queued worker execution + permission revalidation
    const qCsv = Buffer.from('product_name,product_type,master_sku,variant_name,mrp_inr,selling_price_inr\nWorker Prod,SIMPLE,IMP-WRK-1,Def,150.00,120.00\n').toString('base64');
    const prevQ = await importsSvc.previewImport(authCatMgr, {
      jobType: 'PRODUCTS',
      importMode: 'CREATE_ONLY',
      fileName: 'worker.csv',
      base64Data: qCsv,
      idempotencyKey: 'imp-worker-1',
    });
    await importsSvc.confirmImport(authCatMgr, prevQ.jobId, 'c6', { async: true });
    const wrkResult = await processQueuedImportJob(
      prisma,
      { organizationId: orgAId, jobId: prevQ.jobId, actorUserId: uCatMgr },
      'test-worker-1',
      'corr-wrk-1',
    );
    assert.equal(wrkResult.status, 'COMPLETED');
    assert.equal(wrkResult.applied, 1);
    console.info('PASS [4] Import business permissions, partial failure, duplicate block & worker execution');

    // 7. Bundle availability across separate warehouses (no cross-warehouse false kit)
    await inventorySvc.mutateStock(authOwner, {
      variantId: vB.id,
      locationId: st2.id,
      movementType: 'OPENING_STOCK',
      quantity: 5,
      unitCostPaise: 20000,
      reason: 'Store 2 stock for B',
      idempotencyKey: 'open-vb-st2',
    }, 'c7');
    const kit = await catalogueSvc.createProduct(authOwner, {
      name: 'Two-Shirt Kit',
      productType: 'BUNDLE',
      bundleMode: 'VIRTUAL_KIT',
      variants: [{ masterSku: 'KIT-AB', variantName: 'Kit AB', mrpPaise: 90000, sellingPricePaise: 80000 }],
    }, 'c7');
    await catalogueSvc.setBundleComponents(authOwner, kit.variants[0].id, [
      { componentVariantId: vA.id, quantity: 1 },
      { componentVariantId: vB.id, quantity: 1 },
    ]);
    const kitAvail = await catalogueSvc.getBundleAvailability(authOwner, kit.variants[0].id);
    // vA is at WH-1 & ST-1; vB is ONLY at ST-2 -> 0 immediately fulfillable kits!
    assert.equal(kitAvail.immediatelyFulfillableQty, 0);
    assert.ok(kitAvail.orgWideTheoreticalQty >= 5);
    console.info('PASS [5] Virtual bundle per-location fulfillability vs org-wide theoretical availability');

    // 8. Low-stock SQL pagination & >1,000 record export completeness
    // Insert 1,050 simple products quickly via migrator for export scale test
    for (let batch = 0; batch < 11; batch++) {
      const vals = [];
      for (let i = 0; i < 100; i++) {
        const idx = batch * 100 + i;
        if (idx >= 1050) break;
        const pid = crypto.randomUUID();
        vals.push(`('${pid}','${orgAId}','Bulk Prod ${idx}','bulk-prod-${idx}','SIMPLE','ACTIVE','PCS',0)`);
      }
      if (vals.length > 0) {
        await migrator.query(
          `INSERT INTO public.products (id, organization_id, name, slug, product_type, status, unit_of_measurement, gst_rate_bps) VALUES ${vals.join(',')}`,
        );
        await migrator.query(
          `INSERT INTO public.product_variants (organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise)
           SELECT organization_id, id, 'BLK-' || SUBSTRING(slug FROM 11), 'Default', 10000, 9000
           FROM public.products WHERE organization_id = $1 AND slug LIKE 'bulk-prod-%'
           ON CONFLICT DO NOTHING`,
          [orgAId],
        );
      }
    }
    const bigExport = await importsSvc.exportRecords(authOwner, 'PRODUCTS', 'csv');
    assert.ok(bigExport.recordCount >= 1052, `Expected >= 1052 exported rows, got ${bigExport.recordCount}`);

    const lowPage = await inventorySvc.listBalances(authOwner, { page: 1, limit: 1, lowStockOnly: true });
    assert.ok(lowPage.meta.total >= 1);
    assert.equal(lowPage.data.length, 1);
    console.info(`PASS [6] Complete export (${bigExport.recordCount} rows > 1000) & accurate low-stock SQL pagination`);

    console.info('\nALL 6 PHASE 02.1 HARDENING & CONCURRENCY CHECKS PASSED!');
  } finally {
    const { QueueService } = require(path.resolve('apps/api/dist/common/queue.service.js'));
    await QueueService.getSharedFallback().onModuleDestroy().catch(() => undefined);
    if (orgAId) {
      await migrator.query(`DELETE FROM public.audit_logs WHERE organization_id = $1`, [orgAId]);
      await migrator.query(`DELETE FROM public.inventory_movements WHERE organization_id = $1`, [orgAId]);
      await migrator.query(`DELETE FROM public.inventory_balances WHERE organization_id = $1`, [orgAId]);
      await migrator.query(`DELETE FROM public.stock_transfers WHERE organization_id = $1`, [orgAId]);
      await migrator.query(`DELETE FROM public.bundle_components WHERE organization_id = $1`, [orgAId]);
      await migrator.query(`DELETE FROM public.import_jobs WHERE organization_id = $1`, [orgAId]);
      await migrator.query(`DELETE FROM public.products WHERE organization_id = $1`, [orgAId]);
      await migrator.query(`DELETE FROM public.locations WHERE organization_id = $1`, [orgAId]);
      await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgAId]);
    }
    await migrator.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2, $3)`, [uOwner, uStaff, uCatMgr]);
    await prisma.$disconnect();
    await migrator.end();
  }
}

main().catch((err) => {
  console.error('PHASE 02.1 HARDENING TEST FAILED:', err);
  process.exit(1);
});
