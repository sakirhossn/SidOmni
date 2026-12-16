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
  const { OrdersService } = await import('../apps/api/dist/modules/orders/orders.service.js');
  const { ROLE_PERMISSIONS } = await import('../packages/shared/dist/index.js');

  const migrator = new Client({ connectionString: process.env.DIRECT_DATABASE_URL });
  await migrator.connect();
  const prisma = new PrismaService();
  await prisma.$connect();

  const locationsSvc = new LocationsService(prisma);
  const catalogueSvc = new CatalogueService(prisma, locationsSvc);
  const inventorySvc = new InventoryService(prisma, locationsSvc);
  const ordersSvc = new OrdersService(prisma);

  const ts = Date.now();
  const uOwnerA = crypto.randomUUID();
  const uStaffA = crypto.randomUUID();
  const uOwnerB = crypto.randomUUID();
  let orgAId = null;
  let orgBId = null;

  try {
    const [orgARow, orgBRow] = await Promise.all([
      migrator.query(`INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`, [`OMS Org A ${ts}`, `oms-a-${ts}`]),
      migrator.query(`INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`, [`OMS Org B ${ts}`, `oms-b-${ts}`]),
    ]);
    orgAId = orgARow.rows[0].id;
    orgBId = orgBRow.rows[0].id;

    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)`,
      [uOwnerA, `oms.a.${ts}@example.in`, 'Owner A', uStaffA, `oms.staff.${ts}@example.in`, 'Staff A', uOwnerB, `oms.b.${ts}@example.in`, 'Owner B'],
    );
    const rolesRes = await migrator.query(`SELECT id, code FROM public.roles WHERE code IN ('ORG_OWNER', 'WAREHOUSE_STAFF')`);
    const roleMap = new Map(rolesRes.rows.map((r) => [r.code, r.id]));
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope)
       VALUES ($1, $2, $3, 'ALL_LOCATIONS'), ($1, $4, $5, 'NO_LOCATIONS'), ($6, $7, $3, 'ALL_LOCATIONS')`,
      [orgAId, uOwnerA, roleMap.get('ORG_OWNER'), uStaffA, roleMap.get('WAREHOUSE_STAFF'), orgBId, uOwnerB],
    );

    const makeAuth = (userId, orgId, role) => ({
      userId,
      email: `${role.toLowerCase()}@example.in`,
      organizationId: orgId,
      role,
      permissions: ROLE_PERMISSIONS[role],
      aal: 'aal2',
      stepUpVerifiedAt: Math.floor(Date.now() / 1000),
      sessionId: `sess-${userId}`,
    });
    const ownerA = makeAuth(uOwnerA, orgAId, 'ORG_OWNER');
    const staffA = makeAuth(uStaffA, orgAId, 'WAREHOUSE_STAFF');
    const ownerB = makeAuth(uOwnerB, orgBId, 'ORG_OWNER');

    // Setup warehouse + product + 10 units opening stock
    const locA = await locationsSvc.createLocation(ownerA, { code: 'WH-OMS-1', name: 'OMS WH 1', locationType: 'WAREHOUSE' }, 'c-loc');
    const prod = await catalogueSvc.createProduct(
      ownerA,
      {
        name: 'OMS Kurta <script>alert(1)</script>',
        productType: 'SIMPLE',
        hsnCode: '62052000',
        gstRateBps: 1200, // 12%
        variants: [{ masterSku: 'KURTA-OMS-1', variantName: 'M', mrpPaise: 199900, sellingPricePaise: 100000 }],
      },
      'c-prod',
    );
    const variantId = prod.variants[0].id;
    await inventorySvc.mutateStock(
      ownerA,
      { variantId, locationId: locA.id, movementType: 'OPENING_STOCK', quantity: 10, unitCostPaise: 50000, reason: 'Initial OMS stock', idempotencyKey: `oms-open-${ts}` },
      'c-open',
    );

    // 1. Customer & Address + Order Creation + GST Exact Math (12% on Rs 1000 * 4 - Rs 200 discount = Rs 3800 taxable -> 456 tax = 4256 + 100 shipping = 4356)
    const cust = await ordersSvc.createCustomer(
      ownerA,
      { fullName: 'Aarav Traders', gstin: '29ABCDE1234F1Z5', customerType: 'WHOLESALE', address: { line1: 'MG Road', city: 'Bengaluru', state: 'Karnataka', stateCode: '29', pincode: '560001' } },
      'c-cust',
    );
    const ordRes = await ordersSvc.createOrder(
      ownerA,
      {
        sourceType: 'WHOLESALE',
        channelCode: 'WHOLESALE',
        externalOrderId: `WS-${ts}`,
        customerId: cust.id,
        shippingAddressId: cust.addresses[0].id,
        gstType: 'INTRA_STATE',
        shippingPaise: 10000,
        confirmImmediately: true,
        idempotencyKey: `ord-1-${ts}`,
        items: [{ variantId, quantity: 4, unitPricePaise: 100000, discountPaise: 20000 }],
      },
      'c-ord1',
    );
    assert.equal(ordRes.order.taxPaise, '45600');
    assert.equal(ordRes.order.totalPaise, '435600');

    // Duplicate externalOrderId & payload-hash idempotencyKey checks
    const replayOrd = await ordersSvc.createOrder(
      ownerA,
      {
        sourceType: 'WHOLESALE',
        channelCode: 'WHOLESALE',
        externalOrderId: `WS-${ts}`,
        customerId: cust.id,
        shippingAddressId: cust.addresses[0].id,
        gstType: 'INTRA_STATE',
        shippingPaise: 10000,
        confirmImmediately: true,
        idempotencyKey: `ord-1-${ts}`,
        items: [{ variantId, quantity: 4, unitPricePaise: 100000, discountPaise: 20000 }],
      },
      'c-rep',
    );
    assert.equal(replayOrd.idempotentReplay, true);
    await assert.rejects(
      () =>
        ordersSvc.createOrder(
          ownerA,
          { sourceType: 'WHOLESALE', channelCode: 'WHOLESALE', idempotencyKey: `ord-1-${ts}`, items: [{ variantId, quantity: 1 }] },
          'c-rep-conflict',
        ),
      /conflicting/i,
    );
    await assert.rejects(
      () =>
        ordersSvc.createOrder(
          ownerA,
          { sourceType: 'WHOLESALE', channelCode: 'WHOLESALE', externalOrderId: `WS-${ts}`, idempotencyKey: `ord-dup-${ts}`, items: [{ variantId, quantity: 1 }] },
          'c-dup',
        ),
      /Duplicate external order/i,
    );
    console.log('PASS [1] Customer, GST exact BigInt math, idempotency & duplicate external order block');

    // 2. Allocate 4 units & test concurrent overselling prevention (two concurrent orders each trying to allocate 7 units out of 6 remaining ATS)
    await ordersSvc.allocateOrder(ownerA, ordRes.order.id, { locationId: locA.id, idempotencyKey: `alloc-1-${ts}` }, 'c-alloc1');
    const concA = await ordersSvc.createOrder(ownerA, { sourceType: 'MANUAL', confirmImmediately: true, idempotencyKey: `conc-a-${ts}`, items: [{ variantId, quantity: 6 }] }, 'ca');
    const concB = await ordersSvc.createOrder(ownerA, { sourceType: 'MANUAL', confirmImmediately: true, idempotencyKey: `conc-b-${ts}`, items: [{ variantId, quantity: 6 }] }, 'cb');
    const [rA, rB] = await Promise.allSettled([
      ordersSvc.allocateOrder(ownerA, concA.order.id, { locationId: locA.id, idempotencyKey: `alloc-ca-${ts}` }, 'aca'),
      ordersSvc.allocateOrder(ownerA, concB.order.id, { locationId: locA.id, idempotencyKey: `alloc-cb-${ts}` }, 'acb'),
    ]);
    const fulfilledCount = [rA, rB].filter((r) => r.status === 'fulfilled').length;
    assert.equal(fulfilledCount, 1, 'Exactly 1 concurrent 6-unit allocation may succeed out of 6 ATS');
    const winnerId = rA.status === 'fulfilled' ? concA.order.id : concB.order.id;
    // Cancel winner to free the 6 units back for remaining tests
    await ordersSvc.cancelOrder(ownerA, winnerId, { reason: 'Release conc test', idempotencyKey: `can-w-${ts}` }, 'cw');
    console.log('PASS [2] Concurrent order allocation prevents overselling');

    // 3. Partial shipment (ship 2 of 4) + cancel remaining 2 unfulfilled -> releases 2 reserved, consumes 2 physical (10 - 2 = 8 physical, 0 reserved)
    const ordItemId = ordRes.order.items[0].id;
    const shipRes = await ordersSvc.createAndDispatchShipment(
      ownerA,
      ordRes.order.id,
      { locationId: locA.id, carrierName: 'BlueDart', trackingNumber: 'BD123', idempotencyKey: `ship-1-${ts}`, items: [{ orderItemId: ordItemId, quantity: 2 }] },
      'c-ship1',
    );
    assert.equal(shipRes.orderStatus, 'PARTIALLY_SHIPPED');
    const canPartial = await ordersSvc.cancelOrder(
      ownerA,
      ordRes.order.id,
      { reason: 'Customer reduced qty', idempotencyKey: `can-p-${ts}` },
      'c-canp',
    );
    assert.equal(canPartial.order.status, 'SHIPPED');
    const balAfterShipCancel = await prisma.runInTenant(orgAId, (tx) =>
      tx.inventoryBalance.findFirst({ where: { organizationId: orgAId, variantId, locationId: locA.id, binId: null } }),
    );
    assert.equal(balAfterShipCancel.physicalQty, 8);
    assert.equal(balAfterShipCancel.reservedQty, 0);
    console.log('PASS [3] Partial shipment + unfulfilled cancellation releases reservations & consumes physical');

    // 4. Return & Restock (1 RESTOCK, 1 DAMAGED) + Refund
    const retRes = await ordersSvc.createReturn(
      ownerA,
      ordRes.order.id,
      { locationId: locA.id, disposition: 'RESTOCK', reason: 'Size mismatch', idempotencyKey: `ret-1-${ts}`, items: [{ orderItemId: ordItemId, quantity: 1 }] },
      'c-ret1',
    );
    await ordersSvc.approveAndReceiveReturn(ownerA, retRes.id, 'c-recv1');
    await ordersSvc.recordRefund(ownerA, retRes.id, { refundReference: 'UTR-998877' }, 'c-ref1');
    const balAfterRet = await prisma.runInTenant(orgAId, (tx) =>
      tx.inventoryBalance.findFirst({ where: { organizationId: orgAId, variantId, locationId: locA.id, binId: null } }),
    );
    assert.equal(balAfterRet.physicalQty, 9, 'Restock return must increment physicalQty from 8 to 9');
    console.log('PASS [4] Controlled return-to-stock & refund workflow');

    // 5. Concurrency-safe Invoice Issuance + Duplicate Invoice Prevention + CSP/XSS-safe HTML
    const invRes = await ordersSvc.issueInvoice(ownerA, ordRes.order.id, 'c-inv');
    assert.match(invRes.invoice.invoiceNumber, /^INV\/\d{4}-\d{2}\/00001$/);
    const invReplay = await ordersSvc.issueInvoice(ownerA, ordRes.order.id, 'c-inv2');
    assert.equal(invReplay.idempotentReplay, true);
    const html = await ordersSvc.renderInvoiceHtml(ownerA, invRes.invoice.id);
    assert.ok(html.includes("default-src 'none'"), 'Invoice HTML must enforce strict CSP');
    assert.ok(!html.includes('<script>alert(1)</script>'), 'Invoice HTML must escape XSS payloads');
    console.log('PASS [5] Sequential invoice numbering, duplicate prevention & XSS/CSP-safe HTML');

    // 6. Bulk Order CSV Import
    const bulkCsv = `external_order_id,channel_code,master_sku,quantity,unit_price_inr,discount_inr,gst_type\r\nAMZ-${ts}-1,AMAZON,KURTA-OMS-1,1,1000.00,0.00,INTER_STATE\r\n`;
    const bulkRes = await ordersSvc.bulkImportOrders(
      ownerA,
      { base64Data: Buffer.from(bulkCsv).toString('base64'), idempotencyKey: `bulk-${ts}` },
      'c-bulk',
    );
    assert.equal(bulkRes.importedCount, 1);
    console.log('PASS [6] Bulk order CSV import');

    // 7. Cross-Tenant Isolation, RBAC & Append-only order_events
    await assert.rejects(() => ordersSvc.getOrder(ownerB, ordRes.order.id), /not found/i);
    await assert.rejects(
      () => ordersSvc.createOrder(staffA, { sourceType: 'MANUAL', idempotencyKey: `st-${ts}`, items: [{ variantId, quantity: 1 }] }, 'cs'),
      /order:manage/i,
    );
    await assert.rejects(
      () =>
        prisma.runInTenant(orgAId, (tx) =>
          tx.$executeRaw`UPDATE public.order_events SET summary = 'tampered' WHERE organization_id = ${orgAId}::uuid`,
        ),
      /permission denied/i,
    );
    console.log('PASS [7] Cross-tenant isolation, RBAC & append-only order_events (sidomni_app)');

    // 8. Full Inventory Ledger Reconciliation after all OMS operations
    const rec = await inventorySvc.reconcileBalancesWithLedger(ownerA);
    assert.equal(rec.balanced, true, `Ledger must reconcile after OMS lifecycle: ${JSON.stringify(rec)}`);
    console.log('PASS [8] Full inventory ledger & valuation reconciliation');

    console.log('\nALL 8 PHASE 03 OMS INTEGRATION, CONCURRENCY & SECURITY CHECKS PASSED.');
  } finally {
    if (orgAId) await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgAId]).catch(() => undefined);
    if (orgBId) await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgBId]).catch(() => undefined);
    await migrator.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2, $3)`, [uOwnerA, uStaffA, uOwnerB]).catch(() => undefined);
    await prisma.$disconnect();
    await migrator.end();
  }
}

main().catch((err) => {
  console.error('Phase 03 OMS verification failed:', err);
  process.exit(1);
});
