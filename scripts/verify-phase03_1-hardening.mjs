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
  for (let i = 0; i < 50 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(ready, true, 'Worker must start');
  return proc;
}

async function main() {
  loadEnvLocal();
  const { PrismaService } = await import('../apps/api/dist/prisma/prisma.service.js');
  const { LocationsService } = await import('../apps/api/dist/modules/locations/locations.service.js');
  const { CatalogueService } = await import('../apps/api/dist/modules/catalogue/catalogue.service.js');
  const { InventoryService } = await import('../apps/api/dist/modules/inventory/inventory.service.js');
  const { ImportsService } = await import('../apps/api/dist/modules/imports/imports.service.js');
  const { OrdersService } = await import('../apps/api/dist/modules/orders/orders.service.js');
  const { renderSanitizedHtmlToPdf } = await import('../apps/api/dist/modules/orders/orders-pdf.js');
  const { processQueuedImportJob, recoverAbandonedOutboxJobs, releaseExpiredOrderReservations } = await import(
    '../apps/worker/dist/main.js'
  );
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
  const uWhAMgr = crypto.randomUUID();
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
      [`Phase03.1 Org ${ts}`, `p31-${ts}`],
    );
    orgId = orgRow.rows[0].id;
    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)`,
      [
        uOwner,
        `p31.owner.${ts}@example.in`,
        'Owner',
        uWhAMgr,
        `p31.wha.${ts}@example.in`,
        'WH-A Manager',
        uAcct,
        `p31.acct.${ts}@example.in`,
        'Accountant',
      ],
    );
    const rolesRes = await migrator.query(
      `SELECT id, code FROM public.roles WHERE code IN ('ORG_OWNER', 'OPS_MANAGER', 'ACCOUNTANT')`,
    );
    const roleMap = new Map(rolesRes.rows.map((r) => [r.code, r.id]));
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope)
       VALUES ($1, $2, $3, 'ALL_LOCATIONS'), ($1, $4, $5, 'ASSIGNED_LOCATIONS'), ($1, $6, $7, 'ALL_LOCATIONS')`,
      [orgId, uOwner, roleMap.get('ORG_OWNER'), uWhAMgr, roleMap.get('OPS_MANAGER'), uAcct, roleMap.get('ACCOUNTANT')],
    );

    const owner = makeAuth(uOwner, orgId, 'ORG_OWNER');
    const whAMgr = makeAuth(uWhAMgr, orgId, 'OPS_MANAGER');

    const whA = await locationsSvc.createLocation(owner, { code: 'WH-A', name: 'Warehouse A', locationType: 'WAREHOUSE' }, 'c-wha');
    const whB = await locationsSvc.createLocation(owner, { code: 'WH-B', name: 'Warehouse B', locationType: 'WAREHOUSE' }, 'c-whb');
    await locationsSvc.setUserLocationAccess(owner, uWhAMgr, [whA.id], 'c-acc');

    const prod = await catalogueSvc.createProduct(
      owner,
      {
        name: 'Hardened Test Shirt',
        productType: 'SIMPLE',
        hsnCode: '62052000',
        gstRateBps: 1200,
        variants: [{ masterSku: 'SHIRT-31', variantName: 'L', mrpPaise: 150000, sellingPricePaise: 100000 }],
      },
      'c-prod',
    );
    const variantId = prod.variants[0].id;
    await inventorySvc.mutateStock(
      owner,
      { variantId, locationId: whA.id, movementType: 'OPENING_STOCK', quantity: 50, unitCostPaise: 40000, reason: 'Open WH-A', idempotencyKey: `open-a-${ts}` },
      'c-oa',
    );
    await inventorySvc.mutateStock(
      owner,
      { variantId, locationId: whB.id, movementType: 'OPENING_STOCK', quantity: 50, unitCostPaise: 40000, reason: 'Open WH-B', idempotencyKey: `open-b-${ts}` },
      'c-ob',
    );

    // -----------------------------------------------------------------------
    // Test 1: Concurrent allocations for the SAME order with sufficient stock
    // -----------------------------------------------------------------------
    const ord1 = (
      await ordersSvc.createOrder(
        owner,
        {
          sourceType: 'MANUAL',
          confirmImmediately: true,
          idempotencyKey: `t1-ord-${ts}`,
          items: [{ variantId, quantity: 4 }],
        },
        'c-t1',
      )
    ).order;

    // Payload-hash idempotency conflict check
    await assert.rejects(
      () =>
        ordersSvc.createOrder(
          owner,
          {
            sourceType: 'MANUAL',
            confirmImmediately: true,
            idempotencyKey: `t1-ord-${ts}`,
            items: [{ variantId, quantity: 5 }],
          },
          'c-t1-conf',
        ),
      (err) => err?.status === 409,
    );

    const allocResults = await Promise.all([
      ordersSvc.allocateOrder(owner, ord1.id, { locationId: whA.id, idempotencyKey: `t1-a1-${ts}` }, 'c-a1'),
      ordersSvc.allocateOrder(owner, ord1.id, { locationId: whA.id, idempotencyKey: `t1-a2-${ts}` }, 'c-a2'),
    ]);
    const ord1AfterAlloc = await ordersSvc.getOrder(owner, ord1.id);
    assert.equal(allocResults.length, 2);
    assert.equal(ord1AfterAlloc.items[0].reservedQty, 4, 'Concurrent allocations must not double-reserve order item');
    assert.equal(
      ord1AfterAlloc.reservations.filter((r) => r.status === 'ACTIVE').reduce((s, r) => s + r.reservedQty, 0),
      4,
      'Exactly 4 units reserved in order_reservations',
    );

    // Prevent direct RELEASE of order-owned reservation
    await assert.rejects(
      () =>
        inventorySvc.mutateStock(
          owner,
          {
            variantId,
            locationId: whA.id,
            movementType: 'RELEASE',
            quantity: 1,
            reason: 'Unauthorized direct release',
            referenceType: 'order_cancel',
            idempotencyKey: `t1-bad-rel-${ts}`,
          },
          'c-bad-rel',
        ),
      (err) => err?.status === 409,
    );
    console.log('1. Concurrent allocations + payload-hash idempotency + direct RELEASE guard PASSED');

    // -----------------------------------------------------------------------
    // Test 2: Concurrent shipments for the SAME order
    // -----------------------------------------------------------------------
    const ord1ItemId = ord1AfterAlloc.items[0].id;
    const shipRace = await Promise.allSettled([
      ordersSvc.createAndDispatchShipment(
        owner,
        ord1.id,
        { locationId: whA.id, idempotencyKey: `t2-s1-${ts}`, items: [{ orderItemId: ord1ItemId, quantity: 3 }] },
        'c-s1',
      ),
      ordersSvc.createAndDispatchShipment(
        owner,
        ord1.id,
        { locationId: whA.id, idempotencyKey: `t2-s2-${ts}`, items: [{ orderItemId: ord1ItemId, quantity: 3 }] },
        'c-s2',
      ),
    ]);
    if (shipRace.filter((r) => r.status === 'fulfilled').length !== 1) {
      console.error('shipRace results:', shipRace.map((r) => (r.status === 'rejected' ? r.reason : 'OK')));
    }
    assert.equal(shipRace.filter((r) => r.status === 'fulfilled').length, 1, 'Only 1 of 2 concurrent 3-unit shipments on 4-unit order can succeed');
    assert.equal(shipRace.filter((r) => r.status === 'rejected').length, 1);

    const ord1AfterPartialShip = await ordersSvc.getOrder(owner, ord1.id);
    assert.equal(ord1AfterPartialShip.items[0].shippedQty, 3);
    assert.equal(ord1AfterPartialShip.items[0].reservedQty, 1);
    assert.equal(ord1AfterPartialShip.reservations[0].reservedQty, 1, 'Individual reservation row must be decremented to 1');
    console.log('2. Concurrent shipments + partial reservation decrement PASSED');

    // -----------------------------------------------------------------------
    // Test 3: Concurrent shipment and cancellation
    // -----------------------------------------------------------------------
    const ord2 = (
      await ordersSvc.createOrder(
        owner,
        { sourceType: 'MANUAL', confirmImmediately: true, idempotencyKey: `t3-ord-${ts}`, items: [{ variantId, quantity: 2 }] },
        'c-t3',
      )
    ).order;
    await ordersSvc.allocateOrder(owner, ord2.id, { locationId: whA.id, idempotencyKey: `t3-a-${ts}` }, 'c-t3a');
    const shipCancelRace = await Promise.allSettled([
      ordersSvc.createAndDispatchShipment(
        owner,
        ord2.id,
        { locationId: whA.id, idempotencyKey: `t3-s-${ts}`, items: [{ orderItemId: ord2.items[0].id, quantity: 2 }] },
        'c-t3s',
      ),
      ordersSvc.cancelOrder(owner, ord2.id, { reason: 'Race cancel', idempotencyKey: `t3-c-${ts}` }, 'c-t3c'),
    ]);
    const fulfilledShipCancel = shipCancelRace.filter((r) => r.status === 'fulfilled').length;
    assert.ok(fulfilledShipCancel >= 1 && fulfilledShipCancel <= 2);
    const ord2Final = await ordersSvc.getOrder(owner, ord2.id);
    assert.equal(ord2Final.items[0].shippedQty + ord2Final.items[0].cancelledQty, 2);
    assert.equal(ord2Final.items[0].reservedQty, 0);
    console.log('3. Concurrent shipment and cancellation PASSED');

    // -----------------------------------------------------------------------
    // Test 4 & 5: Concurrent/duplicate return receipt + excessive cumulative refund
    // -----------------------------------------------------------------------
    const ret1 = await ordersSvc.createReturn(
      owner,
      ord1.id,
      {
        locationId: whA.id,
        disposition: 'RESTOCK',
        reason: 'Partial return 1 unit',
        idempotencyKey: `t4-r1-${ts}`,
        items: [{ orderItemId: ord1ItemId, quantity: 1 }],
      },
      'c-r1',
    );
    // Pending return accounting: shipped=3, pending=1 -> cannot request 3 more
    await assert.rejects(
      () =>
        ordersSvc.createReturn(
          owner,
          ord1.id,
          {
            locationId: whA.id,
            disposition: 'RESTOCK',
            reason: 'Exceeds pending + shipped',
            idempotencyKey: `t4-r-bad-${ts}`,
            items: [{ orderItemId: ord1ItemId, quantity: 3 }],
          },
          'c-r-bad',
        ),
      (err) => err?.status === 409,
    );

    const recRace = await Promise.allSettled([
      ordersSvc.approveAndReceiveReturn(owner, ret1.id, 'c-rec1', `t4-rec-1-${ts}`),
      ordersSvc.approveAndReceiveReturn(owner, ret1.id, 'c-rec2', `t4-rec-2-${ts}`),
    ]);
    assert.equal(recRace.filter((r) => r.status === 'fulfilled').length, 1, 'Only 1 concurrent return receipt can succeed');

    const ord1AfterRet = await ordersSvc.getOrder(owner, ord1.id);
    assert.equal(ord1AfterRet.returnStatus, 'PARTIAL_RETURNED');
    assert.notEqual(ord1AfterRet.status, 'RETURNED', 'Partial return must not close entire order');

    // Excessive cumulative refund check
    await assert.rejects(
      () =>
        ordersSvc.createReturn(
          owner,
          ord1.id,
          {
            locationId: whA.id,
            disposition: 'RESTOCK',
            reason: 'Excessive refund',
            refundAmountPaise: 99999999,
            idempotencyKey: `t5-r-ex-${ts}`,
            items: [{ orderItemId: ord1ItemId, quantity: 1 }],
          },
          'c-r-ex',
        ),
      (err) => err?.status === 409,
    );

    const refundRes = await ordersSvc.recordRefund(owner, ret1.id, { refundReference: `UTR-${ts}-01` }, 'c-ref1');
    assert.equal(refundRes.refundMode, 'MANUAL_RECORD');
    // Duplicate refund attempt
    await assert.rejects(
      () => ordersSvc.recordRefund(owner, ret1.id, { refundReference: `UTR-${ts}-02`, idempotencyKey: `t5-dup-${ts}` }, 'c-ref2'),
      (err) => err?.status === 409,
    );
    console.log('4 & 5. Concurrent/duplicate return receipt + partial return + excessive refund PASSED');

    // -----------------------------------------------------------------------
    // Test 6: Same-tenant restricted warehouse access (WH-A mgr vs WH-B order)
    // -----------------------------------------------------------------------
    const ordB = (
      await ordersSvc.createOrder(
        owner,
        {
          sourceType: 'MANUAL',
          externalOrderId: `WHB-SEARCH-${ts}`,
          allocatedLocationId: whB.id,
          confirmImmediately: true,
          idempotencyKey: `t6-ordb-${ts}`,
          items: [{ variantId, quantity: 2 }],
        },
        'c-t6',
      )
    ).order;
    await ordersSvc.allocateOrder(owner, ordB.id, { locationId: whB.id, idempotencyKey: `t6-ab-${ts}` }, 'c-t6a');
    const invB = (await ordersSvc.issueInvoice(owner, ordB.id, 'c-t6inv')).invoice;

    // Order search OR-filter overwrite fix: searching for WHB-SEARCH must NOT leak ordB to whAMgr
    const searchRes = await ordersSvc.listOrders(whAMgr, { q: `WHB-SEARCH-${ts}` });
    assert.equal(searchRes.data.length, 0, 'Order search with ?q must NOT bypass warehouse scope');

    await assert.rejects(() => ordersSvc.getOrder(whAMgr, ordB.id), (err) => err?.status === 403);
    await assert.rejects(() => ordersSvc.renderInvoiceHtml(whAMgr, invB.id), (err) => err?.status === 403);
    await assert.rejects(() => ordersSvc.renderInvoicePdf(whAMgr, invB.id), (err) => err?.status === 403);
    await assert.rejects(
      () => ordersSvc.allocateOrder(whAMgr, ordB.id, { locationId: whA.id, idempotencyKey: `t6-realloc-${ts}` }, 'c-t6r'),
      (err) => err?.status === 403,
    );
    console.log('6. Same-tenant restricted warehouse search, view, invoice & reallocation isolation PASSED');

    // -----------------------------------------------------------------------
    // Test 7: Reservation expiry and automatic release
    // -----------------------------------------------------------------------
    const ordExp = (
      await ordersSvc.createOrder(
        owner,
        { sourceType: 'MANUAL', confirmImmediately: true, idempotencyKey: `t7-ord-${ts}`, items: [{ variantId, quantity: 2 }] },
        'c-t7',
      )
    ).order;
    await ordersSvc.allocateOrder(owner, ordExp.id, { locationId: whA.id, idempotencyKey: `t7-a-${ts}` }, 'c-t7a');
    // Force expires_at into the past
    await migrator.query(`UPDATE public.order_reservations SET expires_at = NOW() - INTERVAL '5 minutes' WHERE order_id = $1`, [ordExp.id]);
    const swept = await releaseExpiredOrderReservations(prisma, 'test-expiry-worker');
    assert.ok(swept >= 1, 'Expired reservation must be swept');
    const ordExpAfter = await ordersSvc.getOrder(owner, ordExp.id);
    assert.equal(ordExpAfter.items[0].reservedQty, 0);
    assert.equal(ordExpAfter.reservations[0].status, 'EXPIRED');
    console.log('7. Reservation expiry and automatic release PASSED');

    // -----------------------------------------------------------------------
    // Test 8 & 9: Permission revocation during active import + real worker crash & recovery
    // -----------------------------------------------------------------------
    const csvRows = ['code,name,location_type,city,state,pincode,is_active'];
    for (let i = 1; i <= 5; i++) {
      csvRows.push(`WH-IMP-${ts}-${i},Import WH ${i},WAREHOUSE,Mumbai,Maharashtra,400001,true`);
    }
    const prevImp = await importsSvc.previewImport(whAMgr, {
      jobType: 'LOCATIONS',
      importMode: 'CREATE_ONLY',
      fileName: 'locs.csv',
      base64Data: Buffer.from(csvRows.join('\n')).toString('base64'),
      idempotencyKey: `t8-imp-${ts}`,
    });
    // Revoke whAMgr's role to ACCOUNTANT (lacks location:manage & import:execute) before worker runs
    await migrator.query(
      `UPDATE public.org_memberships SET role_id = $1 WHERE organization_id = $2 AND user_id = $3`,
      [roleMap.get('ACCOUNTANT'), orgId, uWhAMgr],
    );
    await migrator.query(`UPDATE public.import_jobs SET status = 'QUEUED' WHERE id = $1`, [prevImp.jobId]);
    const revRes = await processQueuedImportJob(prisma, { organizationId: orgId, jobId: prevImp.jobId }, 'w-rev', 'corr-rev');
    assert.equal(revRes.status, 'FAILED', 'Job must fail when creator permission is revoked');
    // Restore whAMgr role
    await migrator.query(
      `UPDATE public.org_memberships SET role_id = $1 WHERE organization_id = $2 AND user_id = $3`,
      [roleMap.get('OPS_MANAGER'), orgId, uWhAMgr],
    );

    // Exhausted outbox attempts -> visible FAILED state + real worker crash test
    const prevCrash = await importsSvc.previewImport(owner, {
      jobType: 'LOCATIONS',
      importMode: 'CREATE_ONLY',
      fileName: 'crash.csv',
      base64Data: Buffer.from(`code,name,location_type,city,state,pincode,is_active\nWH-CR-${ts},Crash WH,WAREHOUSE,Delhi,Delhi,110001,true`).toString('base64'),
      idempotencyKey: `t9-crash-${ts}`,
    });
    await migrator.query(
      `UPDATE public.import_jobs SET status = 'PROCESSING', claimed_at = NOW() - INTERVAL '5 minutes', claimed_by = 'dead-worker', outbox_attempts = 5 WHERE id = $1`,
      [prevCrash.jobId],
    );
    const { PgBoss } = await import('../apps/worker/node_modules/pg-boss/dist/index.js');
    const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, createSchema: false });
    await boss.start();
    await recoverAbandonedOutboxJobs(prisma, boss, 'w-rec');
    const exhaustedJob = await prisma.runInTenant(orgId, (tx) => tx.importJob.findUnique({ where: { id: prevCrash.jobId } }));
    assert.equal(exhaustedJob.status, 'FAILED', 'Exhausted recovery attempts must transition to visible FAILED');
    await boss.stop({ graceful: false });

    // Real worker process start + SIGKILL + restart
    const workerProc = await startWorker();
    const prevLive = await importsSvc.previewImport(owner, {
      jobType: 'LOCATIONS',
      importMode: 'CREATE_ONLY',
      fileName: 'live-crash.csv',
      base64Data: Buffer.from(`code,name,location_type,city,state,pincode,is_active\nWH-LV-${ts},Live WH,WAREHOUSE,Pune,Maharashtra,411001,true`).toString('base64'),
      idempotencyKey: `t9-live-${ts}`,
    });
    await importsSvc.confirmImport(owner, prevLive.jobId, 'c-live', { async: true });
    workerProc.kill('SIGKILL');
    const workerProc2 = await startWorker();
    let liveDone = null;
    for (let i = 0; i < 40; i++) {
      liveDone = await prisma.runInTenant(orgId, (tx) => tx.importJob.findUnique({ where: { id: prevLive.jobId } }));
      if (liveDone?.status === 'COMPLETED') break;
      await new Promise((r) => setTimeout(r, 300));
    }
    workerProc2.kill('SIGTERM');
    assert.equal(liveDone?.status, 'COMPLETED', 'Restarted worker must complete job after SIGKILL');
    console.log('8 & 9. Permission revocation + exhausted recovery + real SIGKILL crash recovery PASSED');

    // -----------------------------------------------------------------------
    // Test 10: Cross-channel duplicate external order IDs
    // -----------------------------------------------------------------------
    const bulkCsv = [
      'external_order_id,channel_code,master_sku,quantity,unit_price_inr,discount_inr,gst_type',
      `EXT-${ts},AMAZON,SHIRT-31,1,1000.00,0.00,INTRA_STATE`,
      `EXT-${ts},FLIPKART,SHIRT-31,2,1000.00,0.00,INTER_STATE`,
    ].join('\n');
    const bulkRes = await ordersSvc.bulkImportOrders(
      owner,
      { base64Data: Buffer.from(bulkCsv).toString('base64'), idempotencyKey: `t10-bulk-${ts}` },
      'c-t10',
    );
    assert.equal(bulkRes.importedCount, 2, 'Same external_order_id across AMAZON and FLIPKART must create 2 distinct orders');
    assert.equal(bulkRes.errorCount, 0);
    console.log('10. Cross-channel duplicate external order IDs PASSED');

    // -----------------------------------------------------------------------
    // Test 11 & 12: Concurrent invoices + invoice accuracy after partial cancel + PDF SSRF
    // -----------------------------------------------------------------------
    // Partially cancel ord1 (4 ordered, 3 shipped -> cancel remaining 1)
    await ordersSvc.cancelOrder(owner, ord1.id, { reason: 'Cancel remaining 1 unit', idempotencyKey: `t12-can-${ts}` }, 'c-t12');
    const inv1 = (await ordersSvc.issueInvoice(owner, ord1.id, 'c-t12inv')).invoice;
    // Active qty = 3, unitPrice = 100000 (1000 INR) -> subtotal = 300000, 12% GST = 36000, total = 336000
    assert.equal(inv1.subtotalPaise, '300000', 'Invoice must exclude cancelled quantities');
    assert.equal(inv1.totalPaise, '336000');

    // Concurrent invoice issuance for different orders
    const [oA, oB] = bulkRes.orders.map((r) => r.order);
    const [iA, iB] = await Promise.all([
      ordersSvc.issueInvoice(owner, oA.id, 'c-ia'),
      ordersSvc.issueInvoice(owner, oB.id, 'c-ib'),
    ]);
    assert.notEqual(iA.invoice.invoiceNumber, iB.invoice.invoiceNumber, 'Concurrent invoices must get unique sequential numbers');

    // Concurrent invoice issuance for SAME order
    const [same1, same2] = await Promise.all([
      ordersSvc.issueInvoice(owner, ordExp.id, 'c-s1'),
      ordersSvc.issueInvoice(owner, ordExp.id, 'c-s2'),
    ]);
    assert.equal(same1.invoice.invoiceNumber, same2.invoice.invoiceNumber);

    // Mutate org name and verify issued invoice snapshot stays immutable
    await migrator.query(`UPDATE public.organizations SET name = 'Mutated Org Name' WHERE id = $1`, [orgId]);
    const invHtml = await ordersSvc.renderInvoiceHtml(owner, inv1.id);
    assert.ok(invHtml.includes(`Phase03.1 Org ${ts}`), 'Issued invoice must render immutable seller snapshot');

    // PDF + SSRF block test (both CSP and Playwright page.route defense-in-depth)
    const blockedUrls = [];
    const pdfBuf = await renderSanitizedHtmlToPdf(invHtml, { onBlockedRequest: (u) => blockedUrls.push(u) });
    assert.ok(pdfBuf.subarray(0, 4).toString('ascii') === '%PDF', 'Output must be valid PDF');
    await renderSanitizedHtmlToPdf(
      `<html><body><img src="http://169.254.169.254/latest/meta-data/" /></body></html>`,
      { onBlockedRequest: (u) => blockedUrls.push(u) },
    );
    assert.ok(blockedUrls.some((u) => u.includes('169.254.169.254')), 'SSRF metadata URL must be intercepted and blocked by route handler');

    // Credit note & void
    const cn = await ordersSvc.issueCreditNote(owner, inv1.id, { reason: 'Return credit', idempotencyKey: `t12-cn-${ts}` }, 'c-cn');
    assert.equal(cn.documentType, 'CREDIT_NOTE');
    assert.ok(cn.invoiceNumber.startsWith('CN/'));
    console.log('11 & 12. Concurrent invoices + partial cancel invoice accuracy + immutable snapshots + PDF SSRF + Credit Note PASSED');

    // -----------------------------------------------------------------------
    // Test 13: Full order & inventory reconciliation
    // -----------------------------------------------------------------------
    const rec = await ordersSvc.reconcileOrdersAndInventory(owner);
    assert.equal(rec.balanced, true, `Reconciliation mismatches: ${JSON.stringify(rec.mismatches)}`);
    console.log('13. Complete order and inventory reconciliation PASSED');
  } finally {
    if (orgId) {
      await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => undefined);
    }
    await migrator.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2, $3)`, [uOwner, uWhAMgr, uAcct]).catch(() => undefined);
    await prisma.$disconnect();
    await migrator.end();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
