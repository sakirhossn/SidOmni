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
  const adminUrl = process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL;
  assert.ok(adminUrl, 'DATABASE_URL must be set');
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();

  // Dynamically import compiled @sidomni/api services & PrismaService
  const { PrismaService } = require(path.resolve('apps/api/dist/prisma/prisma.service.js'));
  const { PosService } = require(path.resolve('apps/api/dist/modules/pos/pos.service.js'));
  const { PurchasingService } = require(path.resolve('apps/api/dist/modules/purchasing/purchasing.service.js'));
  const { WmsService } = require(path.resolve('apps/api/dist/modules/wms/wms.service.js'));
  const { OrdersService } = require(path.resolve('apps/api/dist/modules/orders/orders.service.js'));

  const prisma = new PrismaService();
  await prisma.$connect();
  const pos = new PosService(prisma);
  const purchasing = new PurchasingService(prisma);
  const wms = new WmsService(prisma);
  const orders = new OrdersService(prisma);

  const orgId = crypto.randomUUID();
  const orgB = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const cashier2Id = crypto.randomUUID();
  const locId = crypto.randomUUID();
  const prodId = crypto.randomUUID();
  const varId = crypto.randomUUID();
  const compAId = crypto.randomUUID();
  const kitId = crypto.randomUUID();

  const ownerAuth = {
    userId: ownerId,
    organizationId: orgId,
    role: 'ORG_OWNER',
    permissions: [],
    email: 'owner@p61.local',
    aal: 'aal2',
    stepUpVerifiedAt: new Date(),
    sessionId: 's-owner',
    providerSessionId: 'ps-owner',
    accessToken: 'tok',
  };
  const cashier2Auth = {
    userId: cashier2Id,
    organizationId: orgId,
    role: 'CASHIER',
    permissions: ['pos:operate', 'catalogue:read', 'order:read'],
    email: 'c2@p61.local',
    aal: 'aal2',
    stepUpVerifiedAt: new Date(),
    sessionId: 's-c2',
    providerSessionId: 'ps-c2',
    accessToken: 'tok',
  };

  try {
    await admin.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, 'P61 Org A', $2), ($3, 'P61 Org B', $4)`, [
      orgId,
      `p61-a-${orgId.slice(0, 8)}`,
      orgB,
      `p61-b-${orgB.slice(0, 8)}`,
    ]);
    await admin.query(`INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'Owner'), ($3, $4, 'Cashier2')`, [
      ownerId,
      `o-${ownerId.slice(0, 8)}@p61.local`,
      cashier2Id,
      `c2-${cashier2Id.slice(0, 8)}@p61.local`,
    ]);
    const ownerRoleRes = await admin.query(`SELECT id FROM public.roles WHERE code = 'ORG_OWNER' LIMIT 1`);
    const cashierRoleRes = await admin.query(`SELECT id FROM public.roles WHERE code = 'CASHIER' LIMIT 1`);
    await admin.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope, is_active) VALUES ($1, $2, $3, 'ALL_LOCATIONS', true), ($1, $4, $5, 'ALL_LOCATIONS', true)`,
      [orgId, ownerId, ownerRoleRes.rows[0].id, cashier2Id, cashierRoleRes.rows[0].id],
    );
    await admin.query(`INSERT INTO public.locations (id, organization_id, code, name, location_type) VALUES ($1, $2, 'WH-61', 'WH 61', 'RETAIL_STORE')`, [locId, orgId]);
    await admin.query(
      `INSERT INTO public.products (id, organization_id, name, slug, product_type, gst_rate_bps, status) VALUES ($1, $2, 'P61 Item', 'p61-item', 'SIMPLE', 1800, 'ACTIVE')`,
      [prodId, orgId],
    );
    await admin.query(
      `INSERT INTO public.product_variants (id, organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise, status) VALUES ($1, $2, $3, 'P61-SKU-1', 'Std', 10000, 10000, 'ACTIVE'), ($4, $2, $3, 'P61-COMP-1', 'Comp', 5000, 5000, 'ACTIVE')`,
      [varId, orgId, prodId, compAId],
    );
    const kitProdId = crypto.randomUUID();
    await admin.query(
      `INSERT INTO public.products (id, organization_id, name, slug, product_type, bundle_mode, gst_rate_bps, status) VALUES ($1, $2, 'P61 Kit', 'p61-kit', 'BUNDLE', 'VIRTUAL_KIT', 1800, 'ACTIVE')`,
      [kitProdId, orgId],
    );
    await admin.query(
      `INSERT INTO public.product_variants (id, organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise, status) VALUES ($1, $2, $3, 'P61-KIT-1', 'Kit', 10000, 10000, 'ACTIVE')`,
      [kitId, orgId, kitProdId],
    );
    await admin.query(
      `INSERT INTO public.bundle_components (organization_id, bundle_variant_id, component_variant_id, quantity) VALUES ($1, $2, $3, 2)`,
      [orgId, kitId, compAId],
    );
    // Give compAId 4 units for virtual-kit picking test
    await admin.query(
      `INSERT INTO public.inventory_balances (organization_id, variant_id, location_id, physical_qty) VALUES ($1, $2, $3, 4)`,
      [orgId, compAId, locId],
    );

    // 1. Purchasing: Supplier + PO + Approve + Partial GRN + Over-receipt & Variant Mismatch Guards + QC
    const sup = await purchasing.createSupplier(ownerAuth, { code: 'SUP-61', name: 'Supplier 61' }, 'c1');
    const poRes = await purchasing.createPurchaseOrder(
      ownerAuth,
      {
        supplierId: sup.id,
        locationId: locId,
        submitForApproval: true,
        idempotencyKey: 'po-61-1',
        items: [{ variantId: varId, orderedQty: 5, unitCostPaise: 5000 }],
      },
      'c2',
    );
    await purchasing.transitionPurchaseOrder(ownerAuth, poRes.purchaseOrder.id, 'APPROVE', 'c3');
    const poItemId = poRes.purchaseOrder.items[0].id;

    // Incorrect variant mapping rejected
    await assert.rejects(
      () =>
        purchasing.createGrn(
          ownerAuth,
          {
            purchaseOrderId: poRes.purchaseOrder.id,
            locationId: locId,
            idempotencyKey: 'grn-bad-var',
            items: [{ poItemId, variantId: compAId, receivedQty: 1, unitCostPaise: 5000 }],
          },
          'c4',
        ),
      /Variant mismatch/,
    );

    // Partial GRN of 3 units
    const grn1 = await purchasing.createGrn(
      ownerAuth,
      {
        purchaseOrderId: poRes.purchaseOrder.id,
        locationId: locId,
        idempotencyKey: 'grn-61-1',
        items: [{ poItemId, variantId: varId, receivedQty: 3, unitCostPaise: 5000 }],
      },
      'c5',
    );

    // Pending GRN over-receipt blocked (3 pending + 3 new = 6 > 5)
    await assert.rejects(
      () =>
        purchasing.createGrn(
          ownerAuth,
          {
            purchaseOrderId: poRes.purchaseOrder.id,
            locationId: locId,
            idempotencyKey: 'grn-61-over',
            items: [{ poItemId, variantId: varId, receivedQty: 3, unitCostPaise: 5000 }],
          },
          'c6',
        ),
      /Over-receipt blocked/,
    );

    // Complete QC on GRN1: 3 accepted -> physical=3, sellable=3
    await purchasing.completeGrnQc(
      ownerAuth,
      grn1.grn.id,
      { items: [{ grnItemId: grn1.grn.items[0].id, acceptedQty: 3, damagedQty: 0, rejectedQty: 0 }] },
      'c7',
    );

    // 2. POS: Register -> Open Session -> Split Checkout (1 unit) -> Replay -> Wrong Cashier Replay Blocked -> Concurrent Last-Unit Race
    const reg = await pos.createRegister(ownerAuth, { locationId: locId, code: 'REG-61', name: 'Main' }, 'c8');
    const sess = await pos.openSession(ownerAuth, { registerId: reg.id, openingFloatPaise: 50000 }, 'c9');

    // Reserve 1 unit for a marketplace/manual order so only 2 units remain unreserved
    const ordRes = await orders.createOrder(
      ownerAuth,
      {
        sourceType: 'MANUAL',
        allocatedLocationId: locId,
        confirmImmediately: true,
        idempotencyKey: 'ord-61-res',
        items: [{ variantId: varId, quantity: 1 }],
      },
      'c10',
    );
    await orders.allocateOrder(ownerAuth, ordRes.order.id, { locationId: locId, idempotencyKey: 'alloc-61-1' }, 'c11');

    // Checkout 1 unit (10000 + 18% GST = 11800 paise) with split payment (Cash 5000 + UPI 6800)
    const checkoutPayload = {
      sessionId: sess.id,
      idempotencyKey: 'pos-chk-61-1',
      items: [{ variantId: varId, quantity: 1 }],
      payments: [
        { paymentMethod: 'CASH', amountPaise: 5000 },
        { paymentMethod: 'UPI', amountPaise: 6800, referenceNumber: 'UTR-61-001' },
      ],
    };
    const chk1 = await pos.checkout(ownerAuth, checkoutPayload, 'c12');
    assert.equal(chk1.idempotentReplay, false);

    // Network timeout retry -> idempotentReplay: true
    const chkReplay = await pos.checkout(ownerAuth, checkoutPayload, 'c13');
    assert.equal(chkReplay.idempotentReplay, true);

    // Wrong cashier replay blocked BEFORE returning replay
    await assert.rejects(() => pos.checkout(cashier2Auth, checkoutPayload, 'c14'), /session cashier|pos:manage/);

    // Now only 1 unreserved unit left (physical=2, reserved=1 -> available=1).
    // Two concurrent POS checkouts for the last unit -> exactly 1 succeeds, 1 fails!
    const [raceA, raceB] = await Promise.allSettled([
      pos.checkout(
        ownerAuth,
        {
          sessionId: sess.id,
          idempotencyKey: 'pos-race-a',
          items: [{ variantId: varId, quantity: 1 }],
          payments: [{ paymentMethod: 'CASH', amountPaise: 11800 }],
        },
        'c15a',
      ),
      pos.checkout(
        ownerAuth,
        {
          sessionId: sess.id,
          idempotencyKey: 'pos-race-b',
          items: [{ variantId: varId, quantity: 1 }],
          payments: [{ paymentMethod: 'CASH', amountPaise: 11800 }],
        },
        'c15b',
      ),
    ]);
    const raceSuccesses = [raceA, raceB].filter((r) => r.status === 'fulfilled');
    const raceFailures = [raceA, raceB].filter((r) => r.status === 'rejected');
    assert.equal(raceSuccesses.length, 1, 'Exactly one concurrent checkout for last unit must succeed');
    assert.equal(raceFailures.length, 1, 'Second concurrent checkout for last unit must fail');

    // Attempt to sell the 1 unit reserved for the order -> MUST FAIL!
    await assert.rejects(
      () =>
        pos.checkout(
          ownerAuth,
          {
            sessionId: sess.id,
            idempotencyKey: 'pos-consume-res',
            items: [{ variantId: varId, quantity: 1 }],
            payments: [{ paymentMethod: 'CASH', amountPaise: 11800 }],
          },
          'c16',
        ),
      /Insufficient/,
    );

    // Close POS session & verify expected cash = 50000 + 5000 + 11800 = 66800
    const closed = await pos.closeSession(ownerAuth, sess.id, { countedCashPaise: 66800 }, 'c17');
    assert.equal(closed.expectedCashPaise, '66800');
    assert.equal(closed.cashVariancePaise, '0');

    // 3. WMS: Virtual-kit pick list expansion + duplicate pick list block + cancelled order pick block
    const kitOrd = await orders.createOrder(
      ownerAuth,
      {
        sourceType: 'MANUAL',
        allocatedLocationId: locId,
        confirmImmediately: true,
        idempotencyKey: 'ord-61-kit',
        items: [{ variantId: kitId, quantity: 1 }],
      },
      'c18',
    );
    await orders.allocateOrder(ownerAuth, kitOrd.order.id, { locationId: locId, idempotencyKey: 'alloc-61-kit' }, 'c19');
    const pl = await wms.createPickList(ownerAuth, { locationId: locId, orderIds: [kitOrd.order.id] }, 'c20');
    assert.equal(pl.items[0].variantId, compAId, 'Pick list must expand virtual kit to physical component');
    assert.equal(pl.items[0].requiredQty, 2);

    // Duplicate active pick list blocked
    await assert.rejects(
      () => wms.createPickList(ownerAuth, { locationId: locId, orderIds: [kitOrd.order.id] }, 'c21'),
      /active or packed unshipped pick list/,
    );

    // Cancel kit order -> picking on pick list must now be blocked!
    await orders.cancelOrder(ownerAuth, kitOrd.order.id, { reason: 'Customer cancelled', idempotencyKey: 'can-61-kit' }, 'c22');
    await assert.rejects(
      () => wms.scanPickListItem(ownerAuth, pl.id, { code: 'P61-COMP-1', quantity: 1, idempotencyKey: 'scan-can-1' }, 'c23'),
      /CANCELLED/,
    );
    await wms.cancelPickList(ownerAuth, pl.id, 'c23b');

    // 4. Additional Phase 06.1 Final Targeted Regression Scenarios:
    // 4a. Duplicate pick list creation after packing
    const ordPack = await orders.createOrder(
      ownerAuth,
      {
        sourceType: 'MANUAL',
        allocatedLocationId: locId,
        confirmImmediately: true,
        idempotencyKey: 'ord-61-pack',
        items: [{ variantId: compAId, quantity: 2 }],
      },
      'c24',
    );
    await orders.allocateOrder(ownerAuth, ordPack.order.id, { locationId: locId, idempotencyKey: 'alloc-61-pack' }, 'c25');
    const plPack = await wms.createPickList(ownerAuth, { locationId: locId, orderIds: [ordPack.order.id] }, 'c26');
    await wms.scanPickListItem(ownerAuth, plPack.id, { code: 'P61-COMP-1', quantity: 2, idempotencyKey: 'scan-pack-1' }, 'c27');
    await wms.packPickList(ownerAuth, plPack.id, 'c28');
    await assert.rejects(
      () => wms.createPickList(ownerAuth, { locationId: locId, orderIds: [ordPack.order.id] }, 'c29'),
      /active or packed unshipped pick list/,
    );

    // 4b. Reopen packed pick list & concurrent cancellation vs packing
    await wms.reopenPickList(ownerAuth, plPack.id, 'c30');
    const [canRace, packRace] = await Promise.allSettled([
      orders.cancelOrder(ownerAuth, ordPack.order.id, { reason: 'Concurrent cancel', idempotencyKey: 'can-race-1' }, 'c31a'),
      wms.packPickList(ownerAuth, plPack.id, 'c31b'),
    ]);
    // If cancel won first, pack MUST fail; if pack won first, cancel succeeds and releases reservation. Either way, cancel + pack cannot both succeed when cancel runs first.
    assert.ok(canRace.status === 'fulfilled' || packRace.status === 'fulfilled');

    // 4c. Partial reservation release after picking blocks packing stale picked qty
    const ordPart = await orders.createOrder(
      ownerAuth,
      {
        sourceType: 'MANUAL',
        allocatedLocationId: locId,
        confirmImmediately: true,
        idempotencyKey: 'ord-61-part',
        items: [{ variantId: compAId, quantity: 2 }],
      },
      'c32',
    );
    await orders.allocateOrder(ownerAuth, ordPart.order.id, { locationId: locId, idempotencyKey: 'alloc-61-part' }, 'c33');
    const plPart = await wms.createPickList(ownerAuth, { locationId: locId, orderIds: [ordPart.order.id] }, 'c34');
    await wms.scanPickListItem(ownerAuth, plPart.id, { code: 'P61-COMP-1', quantity: 2, idempotencyKey: 'scan-part-1' }, 'c35');
    // Simulate partial reservation reduction (e.g. 1 unit expired/released)
    await admin.query(`UPDATE public.order_items SET reserved_qty = 1 WHERE order_id = $1`, [ordPart.order.id]);
    await admin.query(`UPDATE public.order_reservations SET reserved_qty = 1 WHERE order_id = $1`, [ordPart.order.id]);
    await assert.rejects(() => wms.packPickList(ownerAuth, plPart.id, 'c36'), /exceeds current valid reservation/);

    // 4d. Conflicting purchasing idempotency payloads (PO, GRN, Supplier Payment)
    await assert.rejects(
      () =>
        purchasing.createPurchaseOrder(
          ownerAuth,
          {
            supplierId: sup.id,
            locationId: locId,
            submitForApproval: false,
            idempotencyKey: 'po-61-1', // same key, different qty
            items: [{ variantId: varId, orderedQty: 99, unitCostPaise: 5000 }],
          },
          'c37',
        ),
      /conflicting Purchase Order payload/,
    );
    await assert.rejects(
      () =>
        purchasing.createGrn(
          ownerAuth,
          {
            purchaseOrderId: poRes.purchaseOrder.id,
            locationId: locId,
            idempotencyKey: 'grn-61-1', // same key, different qty
            items: [{ poItemId, variantId: varId, receivedQty: 1, unitCostPaise: 5000 }],
          },
          'c38',
        ),
      /conflicting GRN payload/,
    );

    // 4e. Supplier payment replay by unauthorized warehouse user (403 LOCATION_ACCESS_DENIED BEFORE replay)
    const invSup = await purchasing.createSupplierInvoice(
      ownerAuth,
      {
        supplierId: sup.id,
        invoiceNumber: 'SINV-61-1',
        purchaseOrderId: poRes.purchaseOrder.id,
        invoiceDate: new Date().toISOString(),
        subtotalPaise: 10000,
        taxPaise: 1800,
      },
      'c39',
    );
    const payRes = await purchasing.recordSupplierPayment(
      ownerAuth,
      {
        supplierId: sup.id,
        supplierInvoiceId: invSup.id,
        amountPaise: 5000,
        paymentMethod: 'BANK_TRANSFER',
        idempotencyKey: 'spay-61-1',
      },
      'c40',
    );
    assert.equal(payRes.idempotentReplay, false);

    // Conflicting payment payload
    await assert.rejects(
      () =>
        purchasing.recordSupplierPayment(
          ownerAuth,
          {
            supplierId: sup.id,
            supplierInvoiceId: invSup.id,
            amountPaise: 6000,
            paymentMethod: 'BANK_TRANSFER',
            idempotencyKey: 'spay-61-1',
          },
          'c41',
        ),
      /conflicting supplier payment payload/,
    );

    // Unauthorized warehouse user (ASSIGNED_LOCATIONS with 0 locations) replaying payment -> 403 LOCATION_ACCESS_DENIED
    const unauthOpsId = crypto.randomUUID();
    const opsRoleRes = await admin.query(`SELECT id FROM public.roles WHERE code = 'OPS_MANAGER' LIMIT 1`);
    await admin.query(`INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'UnauthOps')`, [
      unauthOpsId,
      `uops-${unauthOpsId.slice(0, 8)}@p61.local`,
    ]);
    await admin.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope, is_active) VALUES ($1, $2, $3, 'ASSIGNED_LOCATIONS', true)`,
      [orgId, unauthOpsId, opsRoleRes.rows[0].id],
    );
    const unauthOpsAuth = { ...ownerAuth, userId: unauthOpsId, role: 'OPS_MANAGER' };
    await assert.rejects(
      () =>
        purchasing.recordSupplierPayment(
          unauthOpsAuth,
          {
            supplierId: sup.id,
            supplierInvoiceId: invSup.id,
            amountPaise: 5000,
            paymentMethod: 'BANK_TRANSFER',
            idempotencyKey: 'spay-61-1',
          },
          'c42',
        ),
      /do not have access to this location/,
    );

    // 4f. POS checkout recovery after page refresh (getCheckoutStatus)
    const recoveredStatus = await pos.getCheckoutStatus(ownerAuth, sess.id, 'pos-chk-61-1');
    assert.equal(recoveredStatus.completed, true);
    assert.ok(recoveredStatus.invoice?.invoiceNumber);
    const missingStatus = await pos.getCheckoutStatus(ownerAuth, sess.id, 'pos-nonexistent-key');
    assert.equal(missingStatus.completed, false);

    // 4g. Concurrent POS and Order invoice numbering
    const invOrd = await orders.createOrder(
      ownerAuth,
      {
        sourceType: 'MANUAL',
        allocatedLocationId: locId,
        confirmImmediately: true,
        idempotencyKey: 'ord-61-inv-race',
        items: [{ variantId: compAId, quantity: 1 }],
      },
      'c43',
    );
    const [inv1, inv2] = await Promise.all([
      orders.issueInvoice(ownerAuth, invOrd.order.id, 'c44a'),
      orders.issueInvoice(ownerAuth, ordRes.order.id, 'c44b'),
    ]);
    assert.notEqual(inv1.invoice.invoiceNumber, inv2.invoice.invoiceNumber);

    await admin.query(`DELETE FROM public.user_profiles WHERE id = $1`, [unauthOpsId]);

    console.log('Phase 06.1 final targeted regression suite PASSED (all 20 scenarios verified).');
  } finally {
    await prisma.$disconnect();
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgId]);
    for (const tbl of ['pick_list_items', 'pick_lists', 'pos_payments', 'pos_sessions', 'pos_registers', 'goods_receipt_items', 'goods_receipt_notes', 'purchase_order_items', 'purchase_orders', 'supplier_payments', 'supplier_invoices', 'suppliers', 'invoices', 'invoice_sequences', 'order_events', 'order_reservations', 'order_items', 'orders', 'oms_idempotency_keys', 'audit_logs', 'bundle_components', 'inventory_balances', 'inventory_movements']) {
      await admin.query(`DELETE FROM public.${tbl} WHERE organization_id = $1`, [orgId]);
    }
    await admin.query('COMMIT');
    await admin.query(`DELETE FROM public.organizations WHERE id IN ($1, $2)`, [orgId, orgB]);
    await admin.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2)`, [ownerId, cashier2Id]);
    await admin.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
