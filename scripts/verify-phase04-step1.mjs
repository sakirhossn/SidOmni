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
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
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
  const { OrdersService } = await import('../apps/api/dist/modules/orders/orders.service.js');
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
  const ordersSvc = new OrdersService(prisma);

  const ts = Date.now();
  const uOwner = crypto.randomUUID();
  const uMgr = crypto.randomUUID();
  const uAcct = crypto.randomUUID();
  let orgId = null;

  const makeAuth = (userId, org, role) => ({
    userId,
    email: `${role.toLowerCase()}@example.in`,
    organizationId: org,
    role,
    permissions: ROLE_PERMISSIONS[role],
    aal: 'aal2',
    stepUpVerifiedAt: Math.floor(Date.now() / 1000),
    sessionId: `sess-${userId}`,
  });

  try {
    const orgRow = await migrator.query(
      `INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Phase04 Step1 ${ts}`, `p4s1-${ts}`],
    );
    orgId = orgRow.rows[0].id;
    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)`,
      [uOwner, `p4s1.o.${ts}@example.in`, 'Owner', uMgr, `p4s1.m.${ts}@example.in`, 'Mgr', uAcct, `p4s1.a.${ts}@example.in`, 'Acct'],
    );
    const rolesRes = await migrator.query(`SELECT id, code FROM public.roles WHERE code IN ('ORG_OWNER', 'OPS_MANAGER', 'ACCOUNTANT')`);
    const roleMap = new Map(rolesRes.rows.map((r) => [r.code, r.id]));
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope)
       VALUES ($1, $2, $3, 'ALL_LOCATIONS'), ($1, $4, $5, 'ASSIGNED_LOCATIONS'), ($1, $6, $7, 'ALL_LOCATIONS')`,
      [orgId, uOwner, roleMap.get('ORG_OWNER'), uMgr, roleMap.get('OPS_MANAGER'), uAcct, roleMap.get('ACCOUNTANT')],
    );

    const owner = makeAuth(uOwner, orgId, 'ORG_OWNER');
    const mgr = makeAuth(uMgr, orgId, 'OPS_MANAGER');
    const acct = makeAuth(uAcct, orgId, 'ACCOUNTANT');

    const whA = await locationsSvc.createLocation(owner, { code: 'WH-S1A', name: 'WH A', locationType: 'WAREHOUSE' }, 'c1');
    await locationsSvc.setUserLocationAccess(owner, uMgr, [whA.id], 'c2');

    const compProd = await catalogueSvc.createProduct(
      owner,
      {
        name: 'Component Mug',
        productType: 'SIMPLE',
        gstRateBps: 1200,
        variants: [{ masterSku: `MUG-${ts}`, variantName: 'Std', mrpPaise: 50000, sellingPricePaise: 40000 }],
      },
      'c3',
    );
    const compVariantId = compProd.variants[0].id;
    await inventorySvc.mutateStock(
      owner,
      { variantId: compVariantId, locationId: whA.id, movementType: 'OPENING_STOCK', quantity: 20, unitCostPaise: 15000, reason: 'Open comp', idempotencyKey: `s1-open-${ts}` },
      'c4',
    );

    const kitProd = await catalogueSvc.createProduct(
      owner,
      {
        name: 'Gift Mug Set',
        productType: 'BUNDLE',
        bundleMode: 'VIRTUAL_KIT',
        gstRateBps: 1200,
        variants: [{ masterSku: `KIT-${ts}`, variantName: '2-Pack', mrpPaise: 100000, sellingPricePaise: 80000 }],
      },
      'c5',
    );
    const kitVariantId = kitProd.variants[0].id;
    await catalogueSvc.setBundleComponents(owner, kitVariantId, [{ componentVariantId: compVariantId, quantity: 2 }], 'c5-kit');

    // 1. Virtual-kit immutable snapshot + direct component RELEASE block
    const kitOrd = (
      await ordersSvc.createOrder(
        owner,
        { sourceType: 'MANUAL', confirmImmediately: true, idempotencyKey: `s1-kit-ord-${ts}`, items: [{ variantId: kitVariantId, quantity: 2 }] },
        'c6',
      )
    ).order;
    await ordersSvc.allocateOrder(mgr, kitOrd.id, { locationId: whA.id, idempotencyKey: `s1-kit-alloc-${ts}` }, 'c7');

    // Mutate bundle recipe AFTER allocation (2 -> 5): in-flight order must still use snapshot=2!
    await migrator.query(
      `UPDATE public.bundle_components SET quantity = 5 WHERE organization_id = $1 AND bundle_variant_id = $2`,
      [orgId, kitVariantId],
    );

    // Direct RELEASE on component variant must be blocked while virtual-kit reservation is active
    await assert.rejects(
      () =>
        inventorySvc.mutateStock(
          owner,
          { variantId: compVariantId, locationId: whA.id, movementType: 'RELEASE', quantity: 1, reason: 'Direct release component', idempotencyKey: `s1-bad-rel-${ts}` },
          'c8',
        ),
      (err) => err?.status === 409,
    );

    // Ship 1 kit (consumes 2 component units via snapshot, NOT 5)
    await ordersSvc.createAndDispatchShipment(
      owner,
      kitOrd.id,
      { locationId: whA.id, idempotencyKey: `s1-kit-ship-${ts}`, items: [{ orderItemId: kitOrd.items[0].id, quantity: 1 }] },
      'c9',
    );
    // Cancel remaining 1 kit (releases 2 component units via snapshot)
    await ordersSvc.cancelOrder(owner, kitOrd.id, { reason: 'Cancel 1 kit', idempotencyKey: `s1-kit-can-${ts}` }, 'c10');

    // 2. Role permission consistency: ACCOUNTANT (refund:approve, no inventory:adjust) can receive return
    const ret = await ordersSvc.createReturn(
      owner,
      kitOrd.id,
      { locationId: whA.id, disposition: 'RESTOCK', reason: 'Return 1 kit', idempotencyKey: `s1-kit-ret-${ts}`, items: [{ orderItemId: kitOrd.items[0].id, quantity: 1 }] },
      'c11',
    );
    await ordersSvc.approveAndReceiveReturn(acct, ret.id, 'c12', `s1-acct-rec-${ts}`);

    // 3. Eligible refund limit check on partial return
    const twoItemOrd = (
      await ordersSvc.createOrder(
        owner,
        {
          sourceType: 'MANUAL',
          confirmImmediately: true,
          shippingPaise: 10000,
          idempotencyKey: `s1-2ord-${ts}`,
          items: [{ variantId: compVariantId, quantity: 2, unitPricePaise: 40000 }],
        },
        'c13',
      )
    ).order;
    await ordersSvc.allocateOrder(owner, twoItemOrd.id, { locationId: whA.id, idempotencyKey: `s1-2alloc-${ts}` }, 'c14');
    await ordersSvc.createAndDispatchShipment(
      owner,
      twoItemOrd.id,
      { locationId: whA.id, idempotencyKey: `s1-2ship-${ts}`, items: [{ orderItemId: twoItemOrd.items[0].id, quantity: 2 }] },
      'c15',
    );
    // Partial return of 1 unit (lineTotal/2 = 44800) cannot request 80000 refund
    await assert.rejects(
      () =>
        ordersSvc.createReturn(
          owner,
          twoItemOrd.id,
          { locationId: whA.id, disposition: 'RESTOCK', reason: 'Over-refund', refundAmountPaise: 80000, idempotencyKey: `s1-overref-${ts}`, items: [{ orderItemId: twoItemOrd.items[0].id, quantity: 1 }] },
          'c16',
        ),
      (err) => err?.status === 409,
    );

    // 4. Duplicate & excessive credit notes blocked
    const inv = (await ordersSvc.issueInvoice(owner, twoItemOrd.id, 'c17')).invoice;
    const cn1 = await ordersSvc.issueCreditNote(acct, inv.id, { reason: 'Partial credit', amountPaise: 50000, idempotencyKey: `s1-cn1-${ts}` }, 'c18');
    assert.equal(cn1.totalPaise, '50000');
    await assert.rejects(
      () => ordersSvc.issueCreditNote(acct, inv.id, { reason: 'Excess credit', amountPaise: 60000, idempotencyKey: `s1-cn2-${ts}` }, 'c19'),
      (err) => err?.status === 409,
    );
    const invTotal = Number(inv.totalPaise);
    const cn2 = await ordersSvc.issueCreditNote(acct, inv.id, { reason: 'Remaining credit', amountPaise: invTotal - 50000, idempotencyKey: `s1-cn3-${ts}` }, 'c20');
    assert.equal(cn2.totalPaise, String(invTotal - 50000));
    await assert.rejects(
      () => ordersSvc.issueCreditNote(acct, inv.id, { reason: 'Duplicate full credit', idempotencyKey: `s1-cn4-${ts}` }, 'c21'),
      (err) => err?.status === 409,
    );

    // 5. Historical & current warehouse authorization on idempotent replay
    await locationsSvc.setUserLocationAccess(owner, uMgr, [], 'c22');
    await assert.rejects(
      () => ordersSvc.allocateOrder(mgr, kitOrd.id, { locationId: whA.id, idempotencyKey: `s1-kit-alloc-${ts}` }, 'c23'),
      (err) => err?.status === 403,
    );

    // 6. Worker lease fencing test
    const prevFence = await importsSvc.previewImport(owner, {
      jobType: 'LOCATIONS',
      importMode: 'CREATE_ONLY',
      fileName: 'fence.csv',
      base64Data: Buffer.from(`code,name,location_type,city,state,pincode,is_active\nWH-F-${ts},Fence WH,WAREHOUSE,Pune,MH,411001,true`).toString('base64'),
      idempotencyKey: `s1-fence-${ts}`,
    });
    await migrator.query(`UPDATE public.import_jobs SET status = 'QUEUED' WHERE id = $1`, [prevFence.jobId]);
    // Simulate worker-1 claiming, then worker-2 stealing after stale timeout
    await migrator.query(
      `UPDATE public.import_jobs SET status = 'PROCESSING', claimed_at = NOW() - INTERVAL '5 minutes', claimed_by = 'worker-stale', lease_token = 'tok-1' WHERE id = $1`,
      [prevFence.jobId],
    );
    const w2Res = await processQueuedImportJob(prisma, { organizationId: orgId, jobId: prevFence.jobId }, 'worker-2', 'c-w2');
    assert.equal(w2Res.status, 'COMPLETED');

    const rec = await ordersSvc.reconcileOrdersAndInventory(owner);
    assert.equal(rec.balanced, true, `Reconciliation failed: ${JSON.stringify(rec.mismatches)}`);
    console.log('ALL PHASE 04 STEP 1 MANDATORY OMS CORRECTIONS PASSED.');
  } finally {
    if (orgId) await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => undefined);
    await migrator.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2, $3)`, [uOwner, uMgr, uAcct]).catch(() => undefined);
    await prisma.$disconnect();
    await migrator.end();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
