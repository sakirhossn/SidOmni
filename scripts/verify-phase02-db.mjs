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

  // Dynamic import of compiled workspace packages & NestJS services
  const { PrismaService } = await import('../apps/api/dist/prisma/prisma.service.js');
  const { LocationsService } = await import('../apps/api/dist/modules/locations/locations.service.js');
  const { CatalogueService } = await import('../apps/api/dist/modules/catalogue/catalogue.service.js');
  const { InventoryService } = await import('../apps/api/dist/modules/inventory/inventory.service.js');
  const { ImportsService } = await import('../apps/api/dist/modules/imports/imports.service.js');

  const migrator = new Client({ connectionString: process.env.DIRECT_DATABASE_URL });
  const appDb = new Client({ connectionString: process.env.DATABASE_URL });
  await migrator.connect();
  await appDb.connect();

  const prisma = new PrismaService();
  await prisma.$connect();
  const locationsSvc = new LocationsService(prisma);
  const catalogueSvc = new CatalogueService(prisma, locationsSvc);
  const inventorySvc = new InventoryService(prisma, locationsSvc);
  const importsSvc = new ImportsService(prisma, catalogueSvc, inventorySvc, locationsSvc);

  const ts = Date.now();
  const uOwner = crypto.randomUUID();
  const uStaff = crypto.randomUUID();
  let orgAId = null;
  let orgBId = null;

  try {
    const orgARow = await migrator.query(
      `INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Phase02 Org A ${ts}`, `p2-org-a-${ts}`],
    );
    orgAId = orgARow.rows[0].id;
    const orgBRow = await migrator.query(
      `INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Phase02 Org B ${ts}`, `p2-org-b-${ts}`],
    );
    orgBId = orgBRow.rows[0].id;

    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6)`,
      [uOwner, `p2.owner.${ts}@example.in`, 'P2 Owner', uStaff, `p2.staff.${ts}@example.in`, 'P2 Staff'],
    );
    const ownerRole = await migrator.query(`SELECT id FROM public.roles WHERE code = 'ORG_OWNER'`);
    const staffRole = await migrator.query(`SELECT id FROM public.roles WHERE code = 'WAREHOUSE_STAFF'`);
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id) VALUES ($1, $2, $3), ($1, $4, $5)`,
      [orgAId, uOwner, ownerRole.rows[0].id, uStaff, staffRole.rows[0].id],
    );

    const authA = {
      userId: uOwner,
      email: `p2.owner.${ts}@example.in`,
      organizationId: orgAId,
      role: 'ORG_OWNER',
      permissions: ['catalogue:read', 'catalogue:write', 'catalogue:archive', 'inventory:read', 'inventory:cost:read', 'inventory:adjust', 'inventory:transfer', 'location:manage', 'import:execute', 'export:catalogue'],
      aal: 'aal2',
      stepUpVerifiedAt: new Date(),
      sessionId: crypto.randomUUID(),
      providerSessionId: `p2-${ts}`,
      accessToken: 'test',
    };
    const authStaff = {
      ...authA,
      userId: uStaff,
      role: 'WAREHOUSE_STAFF',
      permissions: ['catalogue:read', 'inventory:read', 'inventory:transfer', 'warehouse:operate'],
    };
    const authB = { ...authA, organizationId: orgBId };

    // 1. Locations, Bins & Location Access
    const wh1 = await locationsSvc.createLocation(authA, { code: 'WH-01', name: 'Main WH', locationType: 'WAREHOUSE', isDefault: true }, 'corr-1');
    const st1 = await locationsSvc.createLocation(authA, { code: 'ST-01', name: 'Retail Store', locationType: 'RETAIL_STORE' }, 'corr-1');
    await locationsSvc.createBin(authA, wh1.id, { code: 'A1-01', name: 'Rack A1' });
    await locationsSvc.setUserLocationAccess(authA, uStaff, [wh1.id], 'corr-1');

    // Staff denied access to st1
    await assert.rejects(
      () => inventorySvc.listBalances(authStaff, { page: 1, limit: 10, locationId: st1.id }),
      /do not have access to this location/,
    );
    console.info('PASS [1] Locations, bins & location-level authorization');

    // 2. Product CRUD, SKU uniqueness (org-scoped), Barcodes & SVG
    const prodA = await catalogueSvc.createProduct(authA, {
      name: 'Cotton Kurta',
      productType: 'VARIABLE',
      hsnCode: '62052000',
      gstRateBps: 500,
      variants: [
        { masterSku: 'KURTA-M', variantName: 'Medium', mrpPaise: 149900, sellingPricePaise: 119900, safetyStock: 2, generateInternalBarcode: true },
        { masterSku: 'KURTA-L', variantName: 'Large', mrpPaise: 149900, sellingPricePaise: 119900, safetyStock: 1 },
      ],
    }, 'corr-2');
    const vM = prodA.variants[0];
    const vL = prodA.variants[1];

    // Duplicate SKU in Org A blocked; same SKU in Org B allowed
    await assert.rejects(
      () => catalogueSvc.createProduct(authA, {
        name: 'Dup',
        productType: 'SIMPLE',
        variants: [{ masterSku: 'KURTA-M', variantName: 'Default', mrpPaise: 100, sellingPricePaise: 100 }],
      }, 'corr-2b'),
      /already exists/,
    );
    await catalogueSvc.createProduct(authB, {
      name: 'Org B Kurta',
      productType: 'SIMPLE',
      variants: [{ masterSku: 'KURTA-M', variantName: 'Default', mrpPaise: 100, sellingPricePaise: 100 }],
    }, 'corr-2c');

    // Shared external barcode & SVG generation
    const bc1 = await catalogueSvc.assignBarcode(authA, vM.id, { barcodeType: 'EAN13', barcodeValue: '4006381333931', allowShared: true });
    await catalogueSvc.assignBarcode(authA, vL.id, { barcodeType: 'EAN13', barcodeValue: '4006381333931', allowShared: true });
    const searchBc = await catalogueSvc.searchBarcodes(authA, '4006381333931');
    assert.equal(searchBc.isAmbiguous, true);
    assert.equal(searchBc.matches.length, 2);
    const svg = await catalogueSvc.renderBarcodeSvg(authA, bc1.id, { heightMm: 15 });
    assert.ok(svg.includes('<svg'));
    console.info('PASS [2] Product CRUD, tenant-scoped SKU uniqueness, shared barcodes & SVG');

    // 3. Weighted Average Costing, Idempotency & Append-Only Ledger
    await inventorySvc.mutateStock(authA, {
      variantId: vM.id,
      locationId: wh1.id,
      movementType: 'OPENING_STOCK',
      quantity: 10,
      unitCostPaise: 10000, // ₹100.00
      reason: 'Opening',
      idempotencyKey: 'open-m-1',
    }, 'corr-3');
    // Idempotent replay
    const replay = await inventorySvc.mutateStock(authA, {
      variantId: vM.id,
      locationId: wh1.id,
      movementType: 'OPENING_STOCK',
      quantity: 10,
      unitCostPaise: 10000,
      reason: 'Opening',
      idempotencyKey: 'open-m-1',
    }, 'corr-3');
    assert.equal(replay.idempotentReplay, true);

    // Receipt 5 @ ₹130.00 -> total 15 @ ₹110.00
    await inventorySvc.mutateStock(authA, {
      variantId: vM.id,
      locationId: wh1.id,
      movementType: 'STOCK_RECEIPT',
      quantity: 5,
      unitCostPaise: 13000,
      reason: 'GRN-1',
      idempotencyKey: 'rcpt-m-1',
    }, 'corr-3');

    const balOwner = await inventorySvc.listBalances(authA, { page: 1, limit: 10, variantId: vM.id, locationId: wh1.id });
    assert.equal(balOwner.data[0].physicalQty, 15);
    assert.equal(balOwner.data[0].avgCostPaise, 11000);
    assert.equal(balOwner.data[0].availableToSellQty, 13); // 15 - 2 safety stock

    // Cost redaction for WAREHOUSE_STAFF
    const balStaff = await inventorySvc.listBalances(authStaff, { page: 1, limit: 10, variantId: vM.id, locationId: wh1.id });
    assert.equal(balStaff.data[0].avgCostPaise, undefined);

    // Append-only enforcement on inventory_movements as sidomni_app
    await assert.rejects(
      async () => {
        await appDb.query('BEGIN');
        await appDb.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgAId]);
        await appDb.query(`UPDATE public.inventory_movements SET quantity_delta = 999`);
      },
      /permission denied for table inventory_movements/,
    );
    await appDb.query('ROLLBACK');
    console.info('PASS [3] Weighted avg costing, idempotency, cost redaction & append-only ledger');

    // 4. Negative stock prevention & Concurrent stock deduction race
    // Currently 15 units at wh1. Issue 5 -> 10 left.
    await inventorySvc.mutateStock(authA, {
      variantId: vM.id,
      locationId: wh1.id,
      movementType: 'STOCK_ISSUE',
      quantity: 5,
      reason: 'Issue 5',
      idempotencyKey: 'iss-m-1',
    }, 'corr-4');

    // Concurrent race: two simultaneous 7-unit deductions from 10 units -> 1 succeeds, 1 fails
    const raceResults = await Promise.allSettled([
      inventorySvc.mutateStock(authA, {
        variantId: vM.id,
        locationId: wh1.id,
        movementType: 'NEGATIVE_ADJUSTMENT',
        quantity: 7,
        reason: 'Race 1',
        idempotencyKey: 'race-1',
      }, 'corr-4'),
      inventorySvc.mutateStock(authA, {
        variantId: vM.id,
        locationId: wh1.id,
        movementType: 'NEGATIVE_ADJUSTMENT',
        quantity: 7,
        reason: 'Race 2',
        idempotencyKey: 'race-2',
      }, 'corr-4'),
    ]);
    const fulfilled = raceResults.filter((r) => r.status === 'fulfilled').length;
    const rejected = raceResults.filter((r) => r.status === 'rejected').length;
    assert.equal(fulfilled, 1, 'Exactly 1 concurrent deduction should succeed');
    assert.equal(rejected, 1, 'Exactly 1 concurrent deduction should be blocked');

    const postRace = await inventorySvc.listBalances(authA, { page: 1, limit: 10, variantId: vM.id, locationId: wh1.id });
    assert.equal(postRace.data[0].physicalQty, 3);
    console.info('PASS [4] Concurrent stock deduction race & negative-stock block');

    // 5. Dispatched transfer lifecycle (in-transit, no double counting) + Reconciliation
    const trf = await inventorySvc.createTransfer(authA, {
      sourceLocationId: wh1.id,
      destinationLocationId: st1.id,
      items: [{ variantId: vM.id, quantity: 2 }],
    }, 'corr-5');
    await inventorySvc.dispatchTransfer(authA, trf.id, 'trf-disp-1', 'corr-5');

    const srcAfterDisp = await inventorySvc.listBalances(authA, { page: 1, limit: 10, variantId: vM.id, locationId: wh1.id });
    const dstAfterDisp = await inventorySvc.listBalances(authA, { page: 1, limit: 10, variantId: vM.id, locationId: st1.id });
    assert.equal(srcAfterDisp.data[0].physicalQty, 1);
    assert.equal(dstAfterDisp.data[0].physicalQty, 0);
    assert.equal(dstAfterDisp.data[0].inTransitQty, 2);

    await inventorySvc.receiveTransfer(authA, trf.id, 'trf-recv-1', 'corr-5');
    const dstAfterRecv = await inventorySvc.listBalances(authA, { page: 1, limit: 10, variantId: vM.id, locationId: st1.id });
    assert.equal(dstAfterRecv.data[0].physicalQty, 2);
    assert.equal(dstAfterRecv.data[0].inTransitQty, 0);

    const recon = await inventorySvc.reconcileBalancesWithLedger(authA);
    assert.equal(recon.balanced, true);
    console.info('PASS [5] Transfer in-transit lifecycle & ledger-to-balance reconciliation');

    // 6. Deletion protection for referenced products & locations
    await assert.rejects(
      () => catalogueSvc.deleteProduct(authA, prodA.id, 'corr-6'),
      /Cannot delete product referenced/,
    );
    await assert.rejects(
      () => locationsSvc.deleteLocation(authA, wh1.id, 'corr-6'),
      /Cannot delete a location with stock/,
    );
    console.info('PASS [6] Referenced product and location deletion protection');

    // 7. Bundles: circular detection & virtual kit availability
    const bundle1 = await catalogueSvc.createProduct(authA, {
      name: 'Kurta Combo',
      productType: 'BUNDLE',
      bundleMode: 'VIRTUAL_KIT',
      variants: [{ masterSku: 'COMBO-1', variantName: 'Combo', mrpPaise: 200000, sellingPricePaise: 179900 }],
    }, 'corr-7');
    const bVar = bundle1.variants[0];
    await catalogueSvc.setBundleComponents(authA, bVar.id, [{ componentVariantId: vM.id, quantity: 1 }]);

    // vM has 1 at wh1 (safety 2 -> 0) and 2 at st1 -> total physical 3 - safety 2 = 1 available!
    const bAvail = await catalogueSvc.getBundleAvailability(authA, bVar.id);
    assert.equal(bAvail.availableQty, 1);

    // Circular check
    await assert.rejects(
      () => catalogueSvc.setBundleComponents(authA, bVar.id, [{ componentVariantId: bVar.id, quantity: 1 }]),
      /cannot contain itself/,
    );
    console.info('PASS [7] Virtual bundle availability & circular bundle prevention');

    // 8. Imports: CSV formula injection rejection, malicious upload rejection & sanitized export
    const maliciousB64 = Buffer.from([0x4d, 0x5a, 0x90, 0x00]).toString('base64');
    await assert.rejects(
      () => importsSvc.previewImport(authA, {
        jobType: 'PRODUCTS',
        importMode: 'CREATE_ONLY',
        fileName: 'evil.csv',
        base64Data: maliciousB64,
        idempotencyKey: 'imp-evil',
      }),
      /Unsupported or spoofed file signature/,
    );

    const formulaCsv = Buffer.from('product_name,product_type,master_sku,variant_name,mrp_inr,selling_price_inr\n=CMD,SIMPLE,SKU-EVIL,Def,100,90\n').toString('base64');
    const prevFormula = await importsSvc.previewImport(authA, {
      jobType: 'PRODUCTS',
      importMode: 'CREATE_ONLY',
      fileName: 'formula.csv',
      base64Data: formulaCsv,
      idempotencyKey: 'imp-formula',
    });
    assert.equal(prevFormula.errorRows, 1);

    // Cross-tenant RLS fail-closed check on Phase 02 tables
    const unsetProds = await appDb.query('SELECT id FROM public.products');
    assert.equal(unsetProds.rows.length, 0);
    console.info('PASS [8] Import security, formula protection & Phase 02 FORCE RLS');

    console.info('\nALL 8 PHASE 02 DB & CONCURRENCY INTEGRATION CHECKS PASSED!');
  } finally {
    const orgIds = [orgAId, orgBId].filter(Boolean);
    for (const oid of orgIds) {
      await migrator.query(`DELETE FROM public.audit_logs WHERE organization_id = $1`, [oid]);
      await migrator.query(`DELETE FROM public.inventory_movements WHERE organization_id = $1`, [oid]);
      await migrator.query(`DELETE FROM public.inventory_balances WHERE organization_id = $1`, [oid]);
      await migrator.query(`DELETE FROM public.stock_transfers WHERE organization_id = $1`, [oid]);
      await migrator.query(`DELETE FROM public.bundle_components WHERE organization_id = $1`, [oid]);
      await migrator.query(`DELETE FROM public.products WHERE organization_id = $1`, [oid]);
      await migrator.query(`DELETE FROM public.locations WHERE organization_id = $1`, [oid]);
      await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [oid]);
    }
    await migrator.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2)`, [uOwner, uStaff]);
    await prisma.$disconnect();
    await migrator.end();
    await appDb.end();
  }
}

main().catch((err) => {
  console.error('PHASE 02 DB VERIFICATION FAILED:', err);
  process.exit(1);
});
