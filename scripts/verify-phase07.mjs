import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Client } = require(path.resolve('packages/database/node_modules/pg'));
const { PrismaService } = require(path.resolve('apps/api/dist/prisma/prisma.service.js'));
const { OrdersService } = require(path.resolve('apps/api/dist/modules/orders/orders.service.js'));
const { FinanceService } = require(path.resolve('apps/api/dist/modules/finance/finance.service.js'));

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
  const dbUrl = process.env.DATABASE_URL;
  const adminUrl = process.env.DIRECT_DATABASE_URL ?? dbUrl;
  assert.ok(dbUrl, 'DATABASE_URL must be set');

  const appClient = new Client({ connectionString: dbUrl });
  const adminClient = new Client({ connectionString: adminUrl });
  await appClient.connect();
  await adminClient.connect();

  const prisma = new PrismaService();
  await prisma.$connect();
  const orders = new OrdersService(prisma);
  const finance = new FinanceService(prisma);

  const orgA = crypto.randomUUID();
  const orgB = crypto.randomUUID();
  const userA = crypto.randomUUID();
  const locA = crypto.randomUUID();
  const damagedBinId = crypto.randomUUID();
  const prodA = crypto.randomUUID();
  const varA = crypto.randomUUID();
  const prodKit = crypto.randomUUID();
  const varKit = crypto.randomUUID();
  const custA = crypto.randomUUID();

  const authA = {
    userId: userA,
    organizationId: orgA,
    role: 'ORG_OWNER',
    email: `phase07-owner-${userA.slice(0, 8)}@sidomni.test`,
    sessionId: crypto.randomUUID(),
    authTime: Math.floor(Date.now() / 1000),
  };

  try {
    // 1. Seed Org A, Org B, User A, Location A, Damaged Bin, Products (simple + virtual kit), Customer
    await adminClient.query(
      `INSERT INTO public.organizations (id, name, slug) VALUES ($1, 'P7 Org A', $2), ($3, 'P7 Org B', $4)`,
      [orgA, `p7-a-${orgA.slice(0, 8)}`, orgB, `p7-b-${orgB.slice(0, 8)}`],
    );
    await adminClient.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'P7 Owner')`,
      [userA, authA.email],
    );
    await adminClient.query(
      `INSERT INTO public.locations (id, organization_id, code, name, location_type, is_active)
       VALUES ($1, $2, 'P7-WH', 'P7 Main Warehouse', 'WAREHOUSE', true)`,
      [locA, orgA],
    );
    await adminClient.query(
      `INSERT INTO public.products (id, organization_id, name, slug, product_type, bundle_mode, hsn_code, gst_rate_bps, status)
       VALUES ($1, $2, '=FormulaBook', $3, 'SIMPLE', NULL, '4901', 1200, 'ACTIVE'),
              ($4, $2, 'Kit Box', $5, 'BUNDLE', 'VIRTUAL_KIT', '4901', 1200, 'ACTIVE')`,
      [prodA, orgA, `formula-book-${orgA.slice(0, 8)}`, prodKit, `kit-box-${orgA.slice(0, 8)}`],
    );
    await adminClient.query(
      `INSERT INTO public.product_variants (id, organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise, avg_cost_paise, status)
       VALUES ($1, $2, $3, $4, 'Standard', 25000, 20000, 10000, 'ACTIVE'),
              ($5, $2, $6, $7, '2x Kit', 50000, 40000, 20000, 'ACTIVE')`,
      [varA, orgA, prodA, `P7-SKU-${varA.slice(0, 6)}`, varKit, prodKit, `P7-KIT-${varKit.slice(0, 6)}`],
    );
    await adminClient.query(
      `INSERT INTO public.bundle_components (organization_id, bundle_variant_id, component_variant_id, quantity)
       VALUES ($1, $2, $3, 2)`,
      [orgA, varKit, varA],
    );
    await adminClient.query(
      `INSERT INTO public.customers (id, organization_id, customer_code, full_name, is_active)
       VALUES ($1, $2, $3, '@MaliciousCustomer', true)`,
      [custA, orgA, `CUST-${custA.slice(0, 6)}`],
    );
    // Receive 10 units of varA at unit_cost_paise = 10000
    await adminClient.query(
      `INSERT INTO public.inventory_balances (organization_id, variant_id, location_id, bin_id, physical_qty, reserved_qty, damaged_qty, avg_cost_paise, avg_cost_exact, total_value_paise)
       VALUES ($1, $2, $3, NULL, 10, 0, 0, 10000, 10000, 100000)`,
      [orgA, varA, locA],
    );
    await adminClient.query(
      `INSERT INTO public.inventory_movements (organization_id, idempotency_key, variant_id, location_id, bin_id, movement_type, quantity_delta, reserved_delta, balance_after_physical, balance_after_reserved, balance_after_damaged, balance_after_in_transit, unit_cost_paise, reason, actor_user_id)
       VALUES ($1, $2, $3, $4, NULL, 'OPENING_STOCK', 10, 0, 10, 0, 0, 0, 10000, 'Initial Phase 07 seed', $5)`,
      [orgA, `seed-${varA}`, varA, locA, userA],
    );

    // 2. Verify RLS isolation on marketplace_settlements & marketplace_settlement_lines
    const settId = crypto.randomUUID();
    await adminClient.query(
      `INSERT INTO public.marketplace_settlements (id, organization_id, platform, settlement_ref, settlement_date, file_hash, gross_sales_paise, net_settlement_paise, actual_paid_paise, imported_by_user_id)
       VALUES ($1, $2, 'AMAZON', $3, NOW(), $4, 20000, 18000, 18000, $5)`,
      [settId, orgA, `RLS-SET-${settId.slice(0, 6)}`, `hash-${settId}`, userA],
    );
    await appClient.query('BEGIN');
    await appClient.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgB]);
    const crossRead = await appClient.query(`SELECT id FROM public.marketplace_settlements WHERE id = $1`, [settId]);
    assert.equal(crossRead.rows.length, 0, 'Org B must not see Org A settlements under RLS');
    await appClient.query('COMMIT');
    console.log('✓ RLS isolation verified for marketplace_settlements');

    // 3. Create Order 1 (varA qty 3), allocate, ship, issue invoice
    const ord1Res = await orders.createOrder(
      authA,
      {
        sourceType: 'MARKETPLACE',
        channelCode: 'AMAZON',
        externalOrderId: `AMZ-P7-${ord1External()}`,
        customerId: custA,
        allocatedLocationId: locA,
        gstType: 'INTRA_STATE',
        confirmImmediately: true,
        idempotencyKey: `p7-ord1-${orgA}`,
        items: [{ variantId: varA, quantity: 3, unitPricePaise: 20000 }],
      },
      'corr-p7-1',
    );
    function ord1External() {
      return orgA.slice(0, 8);
    }
    const order1 = ord1Res.order;
    await orders.allocateOrder(authA, order1.id, { locationId: locA, idempotencyKey: `p7-alloc1-${orgA}` }, 'corr-p7-2');
    await orders.createAndDispatchShipment(
      authA,
      order1.id,
      {
        locationId: locA,
        awbNumber: `AWB-${orgA.slice(0, 8)}`,
        courierName: 'BlueDart',
        idempotencyKey: `p7-ship1-${orgA}`,
        items: [{ orderItemId: order1.items[0].id, quantity: 3 }],
      },
      'corr-p7-3',
    );
    const inv1 = await orders.issueInvoice(authA, order1.id, 'corr-p7-4', `p7-inv1-${orgA}`);
    assert.ok(inv1.invoice?.id, 'Invoice must be issued for Order 1');

    // 4. Partial Return + Split Inspection (restockQty=1, damagedQty=1, rejectedQty=0)
    const ret1 = await orders.createReturn(
      authA,
      order1.id,
      {
        locationId: locA,
        returnType: 'CUSTOMER_RETURN',
        reason: 'Size/Damaged test',
        idempotencyKey: `p7-ret1-${orgA}`,
        items: [{ orderItemId: order1.items[0].id, quantity: 2 }],
      },
      'corr-p7-5',
    );
    const retItem1Id = ret1.items[0].id;
    const inspected1 = await orders.approveAndReceiveReturn(
      authA,
      ret1.id,
      'corr-p7-6',
      `p7-insp1-${orgA}`,
      {
        inspectionNotes: '1 good, 1 torn cover',
        items: [{ returnItemId: retItem1Id, restockQty: 1, damagedQty: 1, rejectedQty: 0, condition: 'PARTIAL_DAMAGE' }],
      },
    );
    assert.equal(inspected1.status, 'RECEIVED');

    // Verify stock balances: started 10, shipped 3 (=7), restocked 1 (=8 sellable), damaged 1 (=1 damaged)
    const balSellable = await adminClient.query(
      `SELECT physical_qty, damaged_qty FROM public.inventory_balances WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3 AND bin_id IS NULL`,
      [orgA, varA, locA],
    );
    const sellable1 = Number(balSellable.rows[0]?.physical_qty ?? 0) - Number(balSellable.rows[0]?.damaged_qty ?? 0);
    assert.equal(sellable1, 8, 'Sellable balance (physical - damaged) must be 8 after 10-3+1');
    assert.equal(Number(balSellable.rows[0]?.damaged_qty ?? 0), 1, 'Damaged qty must be 1 unit');
    console.log('✓ Partial return + split inspection (restock + damaged) verified');

    // 5. Refund + duplicate refund prevention + credit note + replacement order
    await orders.recordRefund(authA, ret1.id, { refundReference: `REF-${orgA.slice(0, 8)}`, idempotencyKey: `p7-ref1-${orgA}` }, 'corr-p7-7');
    await assert.rejects(
      () => orders.recordRefund(authA, ret1.id, { refundReference: `REF2-${orgA.slice(0, 8)}`, idempotencyKey: `p7-ref2-${orgA}` }, 'corr-p7-8'),
      /RECEIVED|REFUNDED|Conflict/i,
      'Duplicate refund must be rejected',
    );
    const cn1 = await orders.issueCreditNote(authA, inv1.invoice.id, { reason: 'Customer return', idempotencyKey: `p7-cn1-${orgA}` }, 'corr-p7-9');
    assert.ok(cn1.creditNote?.id || cn1.id, 'Credit note must be issued');

    // Refunded return must block replacement order (refund-vs-replacement exclusivity)
    await assert.rejects(
      () => orders.createReplacementOrder(authA, ret1.id, { locationId: locA, idempotencyKey: `p7-repl-blk-${orgA}` }, 'corr-p7-10a'),
      { name: 'ConflictException' },
      'Replacement order after refund must be rejected',
    );

    // Create a second return on the 3rd unit of Order 1 to test replacement order creation
    const retRepl = await orders.createReturn(
      authA,
      order1.id,
      {
        locationId: locA,
        returnType: 'CUSTOMER_RETURN',
        reason: 'Replacement requested',
        idempotencyKey: `p7-ret-repl-${orgA}`,
        items: [{ orderItemId: order1.items[0].id, quantity: 1 }],
      },
      'corr-p7-10b',
    );
    await orders.approveAndReceiveReturn(authA, retRepl.id, 'corr-p7-10c', `p7-rec-repl-${orgA}`, {
      items: [{ returnItemId: retRepl.items[0].id, restockQty: 1, damagedQty: 0, rejectedQty: 0, condition: 'GOOD' }],
    });
    const repl1 = await orders.createReplacementOrder(authA, retRepl.id, { locationId: locA, idempotencyKey: `p7-repl1-${orgA}` }, 'corr-p7-10');
    assert.ok(repl1.replacementOrder?.id, 'Replacement order must be created');
    await assert.rejects(
      () => orders.createReplacementOrder(authA, retRepl.id, { locationId: locA, idempotencyKey: `p7-repl2-${orgA}` }, 'corr-p7-11'),
      /already exists/i,
      'Duplicate replacement order must be rejected',
    );
    console.log('✓ Duplicate refund prevention, credit note, and replacement order verified');

    // 6. Virtual-kit RTO return
    const ord2Res = await orders.createOrder(
      authA,
      {
        sourceType: 'MARKETPLACE',
        channelCode: 'FLIPKART',
        externalOrderId: `FK-P7-${orgA.slice(0, 8)}`,
        customerId: custA,
        allocatedLocationId: locA,
        gstType: 'INTRA_STATE',
        confirmImmediately: true,
        idempotencyKey: `p7-ord2-${orgA}`,
        items: [{ variantId: varKit, quantity: 1, unitPricePaise: 40000 }],
      },
      'corr-p7-12',
    );
    const order2 = ord2Res.order;
    await orders.allocateOrder(authA, order2.id, { locationId: locA, idempotencyKey: `p7-alloc2-${orgA}` }, 'corr-p7-13');
    await orders.createAndDispatchShipment(
      authA,
      order2.id,
      {
        locationId: locA,
        awbNumber: `AWB2-${orgA.slice(0, 8)}`,
        courierName: 'Ekart',
        idempotencyKey: `p7-ship2-${orgA}`,
        items: [{ orderItemId: order2.items[0].id, quantity: 1 }],
      },
      'corr-p7-14',
    );
    const rto = await orders.createReturn(
      authA,
      order2.id,
      {
        locationId: locA,
        returnType: 'RTO',
        reason: 'Undeliverable RTO',
        idempotencyKey: `p7-rto-${orgA}`,
        items: [{ orderItemId: order2.items[0].id, quantity: 1 }],
      },
      'corr-p7-15',
    );
    await orders.approveAndReceiveReturn(
      authA,
      rto.id,
      'corr-p7-16',
      `p7-rto-insp-${orgA}`,
      {
        items: [{ returnItemId: rto.items[0].id, restockQty: 1, damagedQty: 0, rejectedQty: 0, condition: 'GOOD' }],
      },
    );
    const balAfterRto = await adminClient.query(
      `SELECT physical_qty, damaged_qty FROM public.inventory_balances WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3 AND bin_id IS NULL`,
      [orgA, varA, locA],
    );
    const sellableAfterRto = Number(balAfterRto.rows[0]?.physical_qty ?? 0) - Number(balAfterRto.rows[0]?.damaged_qty ?? 0);
    assert.equal(sellableAfterRto, 9, 'Virtual kit RTO must restore 2 component units back to sellable=9');
    console.log('✓ Virtual-kit RTO expansion verified');

    // 7. Settlement import, duplicate prevention, unmatched resolution, reconciliation
    const settRef = `AMZ-SET-${orgA.slice(0, 8)}`;
    const csv = [
      'external_order_id,gross_sales_inr,commission_inr,shipping_fee_inr,collection_fee_inr,ad_deduction_inr,refund_deduction_inr,tcs_inr,tds_inr,other_adjustment_inr,net_amount_inr',
      `${order1.externalOrderId},600.00,60.00,30.00,10.00,0,0,6.00,6.00,0,488.00`,
      `EXT-UNMATCHED-999,100.00,10.00,5.00,0,0,0,1.00,1.00,0,83.00`,
    ].join('\n');
    const imp = await finance.importSettlement(
      authA,
      {
        platform: 'AMAZON',
        settlementRef: settRef,
        settlementDate: '2026-12-10',
        actualPaidPaise: 57100,
        csvText: csv,
        idempotencyKey: `p7-set-${orgA}`,
      },
      'corr-p7-17',
    );
    assert.equal(imp.unmatchedCount, 1);
    await assert.rejects(
      () =>
        finance.importSettlement(
          authA,
          {
            platform: 'AMAZON',
            settlementRef: settRef,
            settlementDate: '2026-12-10',
            actualPaidPaise: 57100,
            csvText: csv,
            idempotencyKey: `p7-set-dup-${orgA}`,
          },
          'corr-p7-18',
        ),
      { name: 'ConflictException' },
      'Duplicate settlement import must be rejected',
    );
    const unmatchedLine = imp.lines.find((l) => l.matchStatus === 'UNMATCHED');
    await finance.resolveSettlementLine(authA, unmatchedLine.id, { action: 'ADJUSTMENT', notes: 'Promo fee' }, 'corr-p7-19');
    const rec = await finance.reconcileSettlement(authA, imp.id, { notes: 'Verified' }, 'corr-p7-20');
    assert.equal(rec.status, 'RECONCILED');
    console.log('✓ Settlement import, duplicate prevention, unmatched resolution, and reconciliation verified');

    // 8. GST export formula neutralization + Historical COGS invariance
    const gstCsv = await finance.exportGstCsv(authA, { financialYear: '2026-27' });
    const csvStr = typeof gstCsv === 'string' ? gstCsv : (gstCsv.content ?? gstCsv.csv ?? '');
    assert.ok(csvStr.length > 0 && !csvStr.includes(',=FormulaBook') && !csvStr.includes(',@MaliciousCustomer'), 'CSV export must neutralize leading =/@ formulas');

    const analyticsBefore = await finance.getAnalytics(authA, {});
    assert.ok(BigInt(analyticsBefore.summary.issuedCogsPaise) > 0n, 'issuedCogsPaise must be > 0');
    await adminClient.query(`UPDATE public.product_variants SET avg_cost_paise = 99999 WHERE id = $1`, [varA]);
    const analyticsAfter = await finance.getAnalytics(authA, {});
    assert.equal(
      analyticsBefore.summary.issuedCogsPaise,
      analyticsAfter.summary.issuedCogsPaise,
      'Historical COGS must use STOCK_ISSUE movement snapshots and remain invariant to current avg_cost_paise edits',
    );
    assert.equal(analyticsBefore.summary.historicalCogsPaise, analyticsAfter.summary.historicalCogsPaise);
    console.log('✓ GST CSV formula-injection protection & historical COGS invariance verified');
    console.log('ALL PHASE 07 DB + SERVICE + RLS CHECKS PASSED!');
  } finally {
    await adminClient.query(`DELETE FROM public.organizations WHERE id IN ($1, $2)`, [orgA, orgB]).catch(() => {});
    await adminClient.query(`DELETE FROM public.user_profiles WHERE id = $1`, [userA]).catch(() => {});
    await prisma.$disconnect();
    await appClient.end();
    await adminClient.end();
  }
}

main().catch((err) => {
  console.error('PHASE 07 VERIFICATION FAILED:', err);
  process.exit(1);
});
