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
  const adminUrl = process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL;
  assert.ok(adminUrl, 'DATABASE_URL must be set');
  const adminClient = new Client({ connectionString: adminUrl });
  await adminClient.connect();

  const prisma = new PrismaService();
  await prisma.$connect();
  const orders = new OrdersService(prisma);
  const finance = new FinanceService(prisma);

  const orgId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const whMgrId = crypto.randomUUID();
  const locA = crypto.randomUUID();
  const locB = crypto.randomUUID();
  const prodId = crypto.randomUUID();
  const varId = crypto.randomUUID();
  const kitProdId = crypto.randomUUID();
  const kitVarId = crypto.randomUUID();
  const acc1Id = crypto.randomUUID();
  const acc2Id = crypto.randomUUID();
  const custId = crypto.randomUUID();

  const authOwner = {
    userId: ownerId,
    organizationId: orgId,
    role: 'ORG_OWNER',
    email: `p71-owner-${ownerId.slice(0, 8)}@sidomni.test`,
    sessionId: crypto.randomUUID(),
    authTime: Math.floor(Date.now() / 1000),
  };

  const authWhMgrA = {
    userId: whMgrId,
    organizationId: orgId,
    role: 'ACCOUNTANT',
    email: `p71-whmgr-${whMgrId.slice(0, 8)}@sidomni.test`,
    sessionId: crypto.randomUUID(),
    authTime: Math.floor(Date.now() / 1000),
  };

  try {
    // 1. Seed org, users, warehouse scopes, products, virtual kit, 2 channel accounts, customer, initial stock
    await adminClient.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, 'P71 Org', $2)`, [
      orgId,
      `p71-${orgId.slice(0, 8)}`,
    ]);
    await adminClient.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'P71 Owner'), ($3, $4, 'P71 WH Mgr A')`,
      [ownerId, authOwner.email, whMgrId, authWhMgrA.email],
    );
    await adminClient.query(
      `INSERT INTO public.locations (id, organization_id, code, name, location_type, is_active)
       VALUES ($1, $2, 'P71-WHA', 'Warehouse A', 'WAREHOUSE', true), ($3, $2, 'P71-WHB', 'Warehouse B', 'WAREHOUSE', true)`,
      [locA, orgId, locB],
    );
    await adminClient.query(
      `INSERT INTO public.user_location_access (organization_id, user_id, location_id) VALUES ($1, $2, $3)`,
      [orgId, whMgrId, locA],
    );
    await adminClient.query(
      `INSERT INTO public.products (id, organization_id, name, slug, product_type, bundle_mode, hsn_code, gst_rate_bps, status)
       VALUES ($1, $2, 'P71 Book', $3, 'SIMPLE', NULL, '4901', 1200, 'ACTIVE'),
              ($4, $2, 'P71 Kit', $5, 'BUNDLE', 'VIRTUAL_KIT', '4901', 1200, 'ACTIVE')`,
      [prodId, orgId, `p71-book-${orgId.slice(0, 8)}`, kitProdId, `p71-kit-${orgId.slice(0, 8)}`],
    );
    await adminClient.query(
      `INSERT INTO public.product_variants (id, organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise, avg_cost_paise, status)
       VALUES ($1, $2, $3, $4, 'Std', 15000, 10000, 5000, 'ACTIVE'),
              ($5, $2, $6, $7, '2x Kit', 30000, 20000, 10000, 'ACTIVE')`,
      [varId, orgId, prodId, `P71-SKU-${varId.slice(0, 6)}`, kitVarId, kitProdId, `P71-KIT-${kitVarId.slice(0, 6)}`],
    );
    await adminClient.query(
      `INSERT INTO public.bundle_components (organization_id, bundle_variant_id, component_variant_id, quantity) VALUES ($1, $2, $3, 2)`,
      [orgId, kitVarId, varId],
    );
    await adminClient.query(
      `INSERT INTO public.channel_accounts (id, organization_id, platform, account_name, status, created_by_user_id)
       VALUES ($1, $2, 'AMAZON', 'Amazon Store 1', 'CONNECTED', $4), ($3, $2, 'AMAZON', 'Amazon Store 2', 'CONNECTED', $4)`,
      [acc1Id, orgId, acc2Id, ownerId],
    );
    await adminClient.query(
      `INSERT INTO public.customers (id, organization_id, customer_code, full_name, is_active) VALUES ($1, $2, $3, 'P71 Customer', true)`,
      [custId, orgId, `C-${custId.slice(0, 6)}`],
    );
    await adminClient.query(
      `INSERT INTO public.inventory_balances (organization_id, variant_id, location_id, bin_id, physical_qty, reserved_qty, damaged_qty, avg_cost_paise, avg_cost_exact, total_value_paise)
       VALUES ($1, $2, $3, NULL, 100, 0, 0, 5000, 5000, 500000)`,
      [orgId, varId, locA],
    );
    await adminClient.query(
      `INSERT INTO public.inventory_movements (organization_id, idempotency_key, variant_id, location_id, bin_id, movement_type, quantity_delta, reserved_delta, balance_after_physical, balance_after_reserved, balance_after_damaged, balance_after_in_transit, unit_cost_paise, reason, actor_user_id)
       VALUES ($1, $2, $3, $4, NULL, 'OPENING_STOCK', 100, 0, 100, 0, 0, 0, 5000, 'P71 Seed', $5)`,
      [orgId, `p71-seed-${varId}`, varId, locA, ownerId],
    );

    // 2. Test > 200 sales and invoices + > 50 settlements aggregate accuracy
    const bulkOrders = [];
    const bulkInvoices = [];
    for (let i = 0; i < 205; i++) {
      const oid = crypto.randomUUID();
      bulkOrders.push(
        `('${oid}','${orgId}','p71-bulk-${i}','ORD-B-${i}','MANUAL','DIRECT','CONFIRMED','${locA}',10000,0,1200,0,11200,'INTRA_STATE','${ownerId}')`,
      );
      bulkInvoices.push(
        `('${crypto.randomUUID()}','${orgId}','${oid}','INV-B-${i}','2026-27','TAX_INVOICE','ISSUED',10000,0,600,600,0,0,11200,'{}','{}','[]','${ownerId}')`,
      );
    }
    await adminClient.query(
      `INSERT INTO public.orders (id, organization_id, idempotency_key, order_number, source_type, channel_code, status, allocated_location_id, subtotal_paise, discount_paise, tax_paise, shipping_paise, total_paise, gst_type, created_by_user_id)
       VALUES ${bulkOrders.join(',')}`,
    );
    await adminClient.query(
      `INSERT INTO public.invoices (id, organization_id, order_id, invoice_number, financial_year, document_type, status, subtotal_paise, discount_paise, cgst_paise, sgst_paise, igst_paise, shipping_paise, total_paise, gst_summary_json, seller_snapshot_json, items_snapshot_json, issued_by_user_id)
       VALUES ${bulkInvoices.join(',')}`,
    );

    const bulkSetts = [];
    for (let i = 0; i < 55; i++) {
      bulkSetts.push(
        `('${crypto.randomUUID()}','${orgId}','${locA}','AMAZON','SET-B-${i}',NOW(),10000,1000,9000,9000,'hash-b-${i}','${ownerId}','RECONCILED')`,
      );
    }
    await adminClient.query(
      `INSERT INTO public.marketplace_settlements (id, organization_id, location_id, platform, settlement_ref, settlement_date, gross_sales_paise, commission_paise, net_settlement_paise, actual_paid_paise, file_hash, imported_by_user_id, status)
       VALUES ${bulkSetts.join(',')}`,
    );

    const ov = await finance.getFinancialOverview(authOwner, { page: 1, limit: 50 });
    assert.equal(ov.summary.totalOrders, 205, 'Overview must aggregate all 205 orders beyond pagination limit');
    assert.equal(BigInt(ov.summary.grossSalesPaise), 205n * 11200n, 'Gross sales must equal exact 205-order sum');
    assert.equal(ov.salesRegister.length, 50, 'Paginated sales register must stay at 50 rows');
    assert.equal(BigInt(ov.summary.marketplaceFeesPaise), 55n * 1000n, 'Marketplace fees must aggregate all 55 settlements');
    const settList = await finance.listSettlements(authOwner, { page: 1, limit: 20 });
    assert.equal(settList.meta.total, 55, 'listSettlements must report total 55 settlements');
    console.log('✓ >200 sales/invoices & >50 settlements aggregate + pagination accuracy verified');

    // 3. Conflicting externalOrderId across 2 channel accounts + duplicate content w/ different ref
    const sharedExtId = `AMZ-SHARED-${orgId.slice(0, 6)}`;
    const oAcc1 = await orders.createOrder(
      authOwner,
      {
        sourceType: 'MARKETPLACE',
        channelCode: 'AMAZON',
        channelAccountId: acc1Id,
        externalOrderId: sharedExtId,
        allocatedLocationId: locA,
        gstType: 'INTRA_STATE',
        confirmImmediately: true,
        idempotencyKey: `p71-oacc1-${orgId}`,
        items: [{ variantId: varId, quantity: 2, unitPricePaise: 10000 }],
      },
      'c-p71-1',
    );
    await orders.createOrder(
      authOwner,
      {
        sourceType: 'MARKETPLACE',
        channelCode: 'AMAZON',
        channelAccountId: acc2Id,
        externalOrderId: sharedExtId,
        allocatedLocationId: locA,
        gstType: 'INTRA_STATE',
        confirmImmediately: true,
        idempotencyKey: `p71-oacc2-${orgId}`,
        items: [{ variantId: varId, quantity: 1, unitPricePaise: 10000 }],
      },
      'c-p71-2',
    );

    const previewAmb = await finance.previewSettlement(authOwner, {
      platform: 'AMAZON',
      locationId: locA,
      settlementRef: `PREV-AMB-${orgId.slice(0, 6)}`,
      settlementDate: '2026-12-15',
      actualPaidPaise: 18000,
      rows: [
        {
          externalOrderId: sharedExtId,
          grossSalesPaise: 20000,
          commissionPaise: 2000,
          shippingFeePaise: 0,
          collectionFeePaise: 0,
          adsDeductionPaise: 0,
          refundDeductionPaise: 0,
          tdsPaise: 0,
          tcsPaise: 0,
          otherAdjustmentPaise: 0,
        },
      ],
    });
    assert.equal(previewAmb.summary.ambiguousCount, 1, 'Preview must flag ambiguous match when channelAccountId is omitted');

    const impAcc1 = await finance.importSettlement(
      authOwner,
      {
        platform: 'AMAZON',
        channelAccountId: acc1Id,
        locationId: locA,
        settlementRef: `IMP-ACC1-${orgId.slice(0, 6)}`,
        settlementDate: '2026-12-15',
        actualPaidPaise: 18000,
        rows: [
          {
            transactionId: `TX-${orgId.slice(0, 6)}`,
            externalOrderId: sharedExtId,
            grossSalesPaise: 20000,
            commissionPaise: 2000,
            shippingFeePaise: 0,
            collectionFeePaise: 0,
            adsDeductionPaise: 0,
            refundDeductionPaise: 0,
            tdsPaise: 0,
            tcsPaise: 0,
            otherAdjustmentPaise: 0,
          },
        ],
      },
      'c-p71-3',
    );
    assert.equal(impAcc1.matchedCount, 1, 'Scoped channelAccountId must unambiguously match Acc1 order');
    assert.equal(impAcc1.status, 'RECONCILED');

    await assert.rejects(
      () =>
        finance.importSettlement(
          authOwner,
          {
            platform: 'AMAZON',
            channelAccountId: acc1Id,
            locationId: locA,
            settlementRef: `DIFFERENT-REF-${orgId.slice(0, 6)}`,
            settlementDate: '2026-12-15',
            actualPaidPaise: 18000,
            rows: [
              {
                transactionId: `TX-${orgId.slice(0, 6)}`,
                externalOrderId: sharedExtId,
                grossSalesPaise: 20000,
                commissionPaise: 2000,
                shippingFeePaise: 0,
                collectionFeePaise: 0,
                adsDeductionPaise: 0,
                refundDeductionPaise: 0,
                tdsPaise: 0,
                tcsPaise: 0,
                otherAdjustmentPaise: 0,
              },
            ],
          },
          'c-p71-4',
        ),
      { name: 'ConflictException' },
      'Duplicate settlement content with a different settlementRef must be rejected',
    );

    // Finalized settlement cannot be modified via reconcile; audited correction works
    await assert.rejects(
      () => finance.reconcileSettlement(authOwner, impAcc1.id, { notes: 'Edit' }, 'c-p71-5'),
      { name: 'ConflictException' },
    );
    const corrected = await finance.correctSettlement(
      authOwner,
      impAcc1.id,
      { actualPaidPaise: 17900, reason: 'Bank fee ₹1.00 confirmed' },
      'c-p71-6',
    );
    assert.equal(corrected.correctionCount, 1);
    console.log('✓ Conflicting channel accounts, duplicate content w/ different ref, and audited correction verified');

    // 4. Restricted warehouse finance access
    await assert.rejects(
      () => finance.getFinancialOverview(authWhMgrA, { locationId: locB }),
      { name: 'ForbiddenException' },
      'Warehouse-restricted user must not access unauthorized warehouse finance',
    );
    console.log('✓ Restricted warehouse finance access verified');

    // 5. Partial credit notes, cumulative limits, GST reconciliation, historical COGS + restocked returns, refund vs replacement
    await orders.allocateOrder(authOwner, oAcc1.order.id, { locationId: locA, idempotencyKey: `p71-al-${orgId}` }, 'c-p71-7');
    await orders.createAndDispatchShipment(
      authOwner,
      oAcc1.order.id,
      {
        locationId: locA,
        awbNumber: `AWB71-${orgId.slice(0, 6)}`,
        courierName: 'Delhivery',
        idempotencyKey: `p71-sh-${orgId}`,
        items: [{ orderItemId: oAcc1.order.items[0].id, quantity: 2 }],
      },
      'c-p71-8',
    );
    const inv = await orders.issueInvoice(authOwner, oAcc1.order.id, 'c-p71-9', `p71-inv-${orgId}`);
    const partialCn = await orders.issueCreditNote(
      authOwner,
      inv.invoice.id,
      { reason: 'Partial goodwill', amountPaise: 5000, idempotencyKey: `p71-cn1-${orgId}` },
      'c-p71-10',
    );
    assert.equal(BigInt(partialCn.totalPaise), 5000n);
    const cnSum =
      BigInt(partialCn.subtotalPaise) -
      BigInt(partialCn.discountPaise) +
      BigInt(partialCn.cgstPaise) +
      BigInt(partialCn.sgstPaise) +
      BigInt(partialCn.igstPaise) +
      BigInt(partialCn.shippingPaise);
    assert.equal(cnSum, 5000n, 'Partial credit note header components must sum exactly to totalPaise');
    await assert.rejects(
      () =>
        orders.issueCreditNote(
          authOwner,
          inv.invoice.id,
          { reason: 'Over-credit', amountPaise: Number(inv.invoice.totalPaise), idempotencyKey: `p71-cn2-${orgId}` },
          'c-p71-11',
        ),
      { name: 'ConflictException' },
      'Cumulative credit notes exceeding invoice total must be rejected',
    );

    const ret = await orders.createReturn(
      authOwner,
      oAcc1.order.id,
      {
        locationId: locA,
        returnType: 'CUSTOMER_RETURN',
        reason: '1 unit returned',
        idempotencyKey: `p71-ret-${orgId}`,
        items: [{ orderItemId: oAcc1.order.items[0].id, quantity: 1 }],
      },
      'c-p71-12',
    );
    await orders.approveAndReceiveReturn(authOwner, ret.id, 'c-p71-13', `p71-rec-${orgId}`, {
      items: [{ returnItemId: ret.items[0].id, restockQty: 1, damagedQty: 0, rejectedQty: 0, condition: 'GOOD' }],
    });

    // Check historicalCogsPaise = 2 issued (10000) - 1 restocked (5000) = 5000, and invariant to avg_cost_paise update
    const an1 = await finance.getAnalytics(authOwner, { channelCode: 'AMAZON', locationId: locA });
    assert.equal(BigInt(an1.summary.issuedCogsPaise), 10000n);
    assert.equal(BigInt(an1.summary.restockedCogsPaise), 5000n);
    assert.equal(BigInt(an1.summary.historicalCogsPaise), 5000n);
    await adminClient.query(`UPDATE public.product_variants SET avg_cost_paise = 88888 WHERE id = $1`, [varId]);
    const an2 = await finance.getAnalytics(authOwner, { channelCode: 'AMAZON', locationId: locA });
    assert.equal(an2.summary.historicalCogsPaise, an1.summary.historicalCogsPaise);

    // Refund vs replacement exclusivity
    await orders.createReplacementOrder(authOwner, ret.id, { locationId: locA, idempotencyKey: `p71-rep-${orgId}` }, 'c-p71-14');
    await assert.rejects(
      () => orders.recordRefund(authOwner, ret.id, { refundReference: `REF-${orgId.slice(0, 6)}`, idempotencyKey: `p71-rf-${orgId}` }, 'c-p71-15'),
      { name: 'ConflictException' },
      'Cannot record monetary refund after replacement order is created',
    );

    // Monthly & annual GST filtering + HSN reconciliation
    const gstAnnual = await finance.getGstReport(authOwner, { financialYear: '2026-27', locationId: locA });
    const gstMonth12 = await finance.getGstReport(authOwner, { financialYear: '2026-27', month: '12', locationId: locA });
    assert.ok(BigInt(gstAnnual.summary.outputTaxablePaise) > 0n);
    assert.ok(BigInt(gstMonth12.summary.netOutputTaxPaise) >= 0n);
    console.log('✓ Partial credit notes, historical COGS w/ restock, refund/replacement exclusivity, and GST filtering verified');
    console.log('ALL PHASE 07.1 INTEGRATION CHECKS PASSED!');
  } finally {
    await adminClient.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => {});
    await adminClient.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2)`, [ownerId, whMgrId]).catch(() => {});
    await prisma.$disconnect();
    await adminClient.end();
  }
}

main().catch((err) => {
  console.error('PHASE 07.1 VERIFICATION FAILED:', err);
  process.exit(1);
});
