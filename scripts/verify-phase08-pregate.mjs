import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { assertIsolatedTestDatabase } from './assert-test-db.mjs';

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
  const adminUrl = assertIsolatedTestDatabase('verify-phase08-pregate');
  const adminClient = new Client({ connectionString: adminUrl });
  await adminClient.connect();

  const prisma = new PrismaService();
  await prisma.$connect();
  const orders = new OrdersService(prisma);
  const finance = new FinanceService(prisma);

  const orgId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const whMgrAId = crypto.randomUUID();
  const locA = crypto.randomUUID();
  const locB = crypto.randomUUID();
  const acc1Id = crypto.randomUUID();
  const acc2Id = crypto.randomUUID();
  const custId = crypto.randomUUID();

  const prod5Id = crypto.randomUUID();
  const var5Id = crypto.randomUUID();
  const prod18Id = crypto.randomUUID();
  const var18Id = crypto.randomUUID();

  const authOwner = {
    userId: ownerId,
    organizationId: orgId,
    role: 'ORG_OWNER',
    email: `p8pre-owner-${ownerId.slice(0, 8)}@sidomni.test`,
    sessionId: crypto.randomUUID(),
    authTime: Math.floor(Date.now() / 1000),
  };

  const authWhMgrA = {
    userId: whMgrAId,
    organizationId: orgId,
    role: 'ACCOUNTANT',
    email: `p8pre-whmgr-${whMgrAId.slice(0, 8)}@sidomni.test`,
    sessionId: crypto.randomUUID(),
    authTime: Math.floor(Date.now() / 1000),
  };

  try {
    await adminClient.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, 'P8 PreGate Org', $2)`, [
      orgId,
      `p8pre-${orgId.slice(0, 8)}`,
    ]);
    await adminClient.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'P8 Owner'), ($3, $4, 'P8 WH Mgr A')`,
      [ownerId, authOwner.email, whMgrAId, authWhMgrA.email],
    );
    await adminClient.query(
      `INSERT INTO public.locations (id, organization_id, code, name, location_type, is_active)
       VALUES ($1, $2, 'P8-WHA', 'Warehouse A', 'WAREHOUSE', true), ($3, $2, 'P8-WHB', 'Warehouse B', 'WAREHOUSE', true)`,
      [locA, orgId, locB],
    );
    await adminClient.query(
      `INSERT INTO public.user_location_access (organization_id, user_id, location_id) VALUES ($1, $2, $3)`,
      [orgId, whMgrAId, locA],
    );
    await adminClient.query(
      `INSERT INTO public.channel_accounts (id, organization_id, platform, account_name, status, created_by_user_id)
       VALUES ($1, $2, 'AMAZON', 'Amz Seller 1', 'CONNECTED', $4), ($3, $2, 'AMAZON', 'Amz Seller 2', 'CONNECTED', $4)`,
      [acc1Id, orgId, acc2Id, ownerId],
    );
    await adminClient.query(
      `INSERT INTO public.customers (id, organization_id, customer_code, full_name, is_active) VALUES ($1, $2, $3, 'P8 Customer', true)`,
      [custId, orgId, `C-${custId.slice(0, 6)}`],
    );
    await adminClient.query(
      `INSERT INTO public.products (id, organization_id, name, slug, product_type, hsn_code, gst_rate_bps, status)
       VALUES ($1, $2, 'Item 5pct', $3, 'SIMPLE', '4901', 500, 'ACTIVE'),
              ($4, $2, 'Item 18pct', $5, 'SIMPLE', '8517', 1800, 'ACTIVE')`,
      [prod5Id, orgId, `p8-5-${orgId.slice(0, 8)}`, prod18Id, `p8-18-${orgId.slice(0, 8)}`],
    );
    await adminClient.query(
      `INSERT INTO public.product_variants (id, organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise, avg_cost_paise, status)
       VALUES ($1, $2, $3, 'SKU-5PCT', 'Std', 6000, 5000, 2500, 'ACTIVE'),
              ($4, $2, $5, 'SKU-18PCT', 'Std', 12000, 10000, 5000, 'ACTIVE')`,
      [var5Id, orgId, prod5Id, var18Id, prod18Id],
    );
    await adminClient.query(
      `INSERT INTO public.inventory_balances (organization_id, variant_id, location_id, bin_id, physical_qty, reserved_qty, damaged_qty, avg_cost_paise, avg_cost_exact, total_value_paise)
       VALUES ($1, $2, $3, NULL, 50, 0, 0, 2500, 2500, 125000),
              ($1, $4, $3, NULL, 50, 0, 0, 5000, 5000, 250000),
              ($1, $4, $5, NULL, 50, 0, 0, 5000, 5000, 250000)`,
      [orgId, var5Id, locA, var18Id, locB],
    );
    await adminClient.query(
      `INSERT INTO public.inventory_movements (organization_id, idempotency_key, variant_id, location_id, bin_id, movement_type, quantity_delta, reserved_delta, balance_after_physical, balance_after_reserved, balance_after_damaged, balance_after_in_transit, unit_cost_paise, reason, actor_user_id)
       VALUES ($1, $2, $3, $4, NULL, 'OPENING_STOCK', 50, 0, 50, 0, 0, 0, 2500, 'P8 Seed', $7),
              ($1, $5, $6, $4, NULL, 'OPENING_STOCK', 50, 0, 50, 0, 0, 0, 5000, 'P8 Seed', $7),
              ($1, $8, $6, $9, NULL, 'OPENING_STOCK', 50, 0, 50, 0, 0, 0, 5000, 'P8 Seed', $7)`,
      [orgId, `p8-s1-${var5Id}`, var5Id, locA, `p8-s2-${var18Id}`, var18Id, ownerId, `p8-s3-${var18Id}`, locB],
    );

    // 1. Marketplace receivables test
    const mktRes = await orders.createOrder(
      authOwner,
      {
        channelCode: 'AMAZON',
        sourceType: 'MARKETPLACE',
        channelAccountId: acc1Id,
        externalOrderId: 'AMZ-REC-1',
        customerId: custId,
        allocatedLocationId: locA,
        idempotencyKey: `p8-mkt-1-${orgId}`,
        items: [{ variantId: var18Id, quantity: 1, unitPricePaise: 100000, gstRateBps: 0 }],
      },
      'p8-corr',
    );
    const mktOrd = mktRes.order;
    await orders.confirmOrder(authOwner, mktOrd.id, 'p8-corr');
    await orders.allocateOrder(authOwner, mktOrd.id, { locationId: locA, idempotencyKey: `p8-alloc-mkt-${orgId}` }, 'p8-corr');
    const ov1 = await finance.getFinancialOverview(authOwner, {});
    assert.equal(ov1.summary.marketplaceSettlementReceivablesPaise, '118000', 'Unsettled marketplace order should equal 118000 (inc 18% GST)');

    const sett1 = await finance.importSettlement(
      authOwner,
      {
        platform: 'AMAZON',
        channelAccountId: acc1Id,
        locationId: locA,
        settlementRef: 'P8-SET-1',
        settlementDate: '2026-12-16',
        actualPaidPaise: 0,
        rows: [
          {
            transactionId: 'TX-REC-1',
            externalOrderId: 'AMZ-REC-1',
            grossSalesPaise: 118000,
            commissionPaise: 15000,
            shippingFeePaise: 5000,
            collectionFeePaise: 0,
            adsDeductionPaise: 0,
            refundDeductionPaise: 0,
            tdsPaise: 0,
            tcsPaise: 0,
            otherAdjustmentPaise: 0,
          },
        ],
      },
      'p8-corr',
    );
    const ov2 = await finance.getFinancialOverview(authOwner, {});
    assert.equal(ov2.summary.marketplaceSettlementReceivablesPaise, '98000', 'Pending settlement receivable should be net 98000 (after deductions)');

    // 5. Explicit acceptance of non-zero settlement discrepancies
    await assert.rejects(
      () =>
        finance.reconcileSettlement(
          authOwner,
          sett1.id,
          { actualPaidPaise: 97000, notes: 'Short payout by 10 INR' },
          'p8-corr',
        ),
      /acceptVariance/i,
      'Reconciling non-zero variance without acceptVariance: true must fail',
    );
    await finance.reconcileSettlement(
      authOwner,
      sett1.id,
      { actualPaidPaise: 98000, notes: 'Exact payout received' },
      'p8-corr',
    );
    const ov3 = await finance.getFinancialOverview(authOwner, {});
    assert.equal(ov3.summary.marketplaceSettlementReceivablesPaise, '0', 'Reconciled settlement should have 0 remaining receivable');
    console.log('✓ 1 & 5: Marketplace receivables & explicit non-zero variance acceptance verified');

    // 2. Settlement authorization: null warehouse, mismatched warehouse, mismatched seller account
    const nullLocSett = await finance.importSettlement(
      authOwner,
      {
        platform: 'AMAZON',
        channelAccountId: acc1Id,
        settlementRef: 'P8-SET-NULLLOC',
        settlementDate: '2026-12-16',
        actualPaidPaise: 10000,
        rows: [
          {
            transactionId: 'TX-NULL-1',
            externalOrderId: 'NONEXISTENT-AMZ',
            grossSalesPaise: 10000,
            commissionPaise: 0,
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
      'p8-corr',
    );
    await assert.rejects(
      () =>
        finance.resolveSettlementLine(
          authWhMgrA,
          nullLocSett.lines[0].id,
          { orderId: mktOrd.id },
          'p8-corr',
        ),
      /without an assigned warehouse/i,
      'Warehouse-restricted user must not resolve null-location settlement',
    );
    await assert.rejects(
      () => finance.reconcileSettlement(authWhMgrA, nullLocSett.id, { actualPaidPaise: 10000 }, 'p8-corr'),
      /without an assigned warehouse/i,
      'Warehouse-restricted user must not reconcile null-location settlement',
    );

    const ordLocB = (await orders.createOrder(
      authOwner,
      {
        channelCode: 'AMAZON',
        sourceType: 'MARKETPLACE',
        channelAccountId: acc1Id,
        externalOrderId: 'AMZ-LOCB-1',
        customerId: custId,
        allocatedLocationId: locB,
        idempotencyKey: `p8-locb-${orgId}`,
        items: [{ variantId: var18Id, quantity: 1, unitPricePaise: 10000, gstRateBps: 0 }],
      },
      'p8-corr',
    )).order;
    await orders.confirmOrder(authOwner, ordLocB.id, 'p8-corr');
    await orders.allocateOrder(authOwner, ordLocB.id, { locationId: locB, idempotencyKey: `p8-alloc-locb-${orgId}` }, 'p8-corr');

    const ordAcc2 = (await orders.createOrder(
      authOwner,
      {
        channelCode: 'AMAZON',
        sourceType: 'MARKETPLACE',
        channelAccountId: acc2Id,
        externalOrderId: 'AMZ-ACC2-1',
        customerId: custId,
        allocatedLocationId: locA,
        idempotencyKey: `p8-acc2-${orgId}`,
        items: [{ variantId: var18Id, quantity: 1, unitPricePaise: 10000, gstRateBps: 0 }],
      },
      'p8-corr',
    )).order;
    await orders.confirmOrder(authOwner, ordAcc2.id, 'p8-corr');
    await orders.allocateOrder(authOwner, ordAcc2.id, { locationId: locA, idempotencyKey: `p8-alloc-acc2-${orgId}` }, 'p8-corr');
    const settLocA = await finance.importSettlement(
      authOwner,
      {
        platform: 'AMAZON',
        channelAccountId: acc1Id,
        locationId: locA,
        settlementRef: 'P8-SET-LOCA',
        settlementDate: '2026-12-16',
        actualPaidPaise: 10000,
        rows: [
          {
            transactionId: 'TX-MISMATCH-1',
            externalOrderId: 'AMZ-LOCB-1',
            grossSalesPaise: 10000,
            commissionPaise: 0,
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
      'p8-corr',
    );
    assert.equal(settLocA.lines[0].matchStatus, 'UNMATCHED', 'Warehouse B order must not auto-match Warehouse A settlement');
    await assert.rejects(
      () => finance.resolveSettlementLine(authOwner, settLocA.lines[0].id, { orderId: ordLocB.id }, 'p8-corr'),
      /warehouse location does not match/i,
      'Must reject linking mismatched warehouse order',
    );
    await assert.rejects(
      () => finance.resolveSettlementLine(authOwner, settLocA.lines[0].id, { orderId: ordAcc2.id }, 'p8-corr'),
      /different seller\/channel account/i,
      'Must reject linking mismatched seller account order',
    );
    console.log('✓ 2: Settlement authorization (null warehouse, mismatched warehouse, mismatched seller account) verified');

    // 3. Canonical content fingerprint & account-scoped transactionId duplicate detection
    await finance.importSettlement(
      authOwner,
      {
        platform: 'AMAZON',
        channelAccountId: acc1Id,
        locationId: locA,
        settlementRef: 'P8-SET-DUP-BASE',
        settlementDate: '2026-12-16',
        actualPaidPaise: 20000,
        rows: [
          {
            transactionId: 'TX-DUP-A',
            externalOrderId: 'AMZ-DUP-1',
            externalSku: 'SKU-A',
            grossSalesPaise: 10000,
            commissionPaise: 0,
            shippingFeePaise: 0,
            collectionFeePaise: 0,
            adsDeductionPaise: 0,
            refundDeductionPaise: 0,
            tdsPaise: 0,
            tcsPaise: 0,
            otherAdjustmentPaise: 0,
          },
          {
            transactionId: 'TX-DUP-B',
            externalOrderId: 'AMZ-DUP-2',
            grossSalesPaise: 10000,
            commissionPaise: 0,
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
      'p8-corr',
    );
    // Reordered rows + empty string vs undefined + whitespace must trigger duplicate fileHash
    await assert.rejects(
      () =>
        finance.importSettlement(
          authOwner,
          {
            platform: 'AMAZON',
            channelAccountId: acc1Id,
            locationId: locA,
            settlementRef: 'P8-SET-DUP-REORDERED',
            settlementDate: '2026-12-16',
            actualPaidPaise: 20000,
            rows: [
              {
                transactionId: ' TX-DUP-B ',
                externalOrderId: 'AMZ-DUP-2',
                externalSku: '',
                transactionType: 'ORDER',
                grossSalesPaise: 10000,
                commissionPaise: 0,
                shippingFeePaise: 0,
                collectionFeePaise: 0,
                adsDeductionPaise: 0,
                refundDeductionPaise: 0,
                tdsPaise: 0,
                tcsPaise: 0,
                otherAdjustmentPaise: 0,
              },
              {
                transactionId: 'TX-DUP-A',
                externalOrderId: 'AMZ-DUP-1',
                externalSku: 'SKU-A',
                grossSalesPaise: 10000,
                commissionPaise: 0,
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
          'p8-corr',
        ),
      /Duplicate settlement content/i,
      'Reordered/whitespace canonical content must be detected as duplicate',
    );
    // Same transactionId in a different settlement for the same account must be rejected
    await assert.rejects(
      () =>
        finance.importSettlement(
          authOwner,
          {
            platform: 'AMAZON',
            channelAccountId: acc1Id,
            locationId: locA,
            settlementRef: 'P8-SET-DUP-TX',
            settlementDate: '2026-12-16',
            actualPaidPaise: 10000,
            rows: [
              {
                transactionId: 'TX-DUP-A',
                externalOrderId: 'AMZ-DUP-1',
                grossSalesPaise: 10000,
                commissionPaise: 0,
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
          'p8-corr',
        ),
      /Duplicate transactionId/i,
      'Duplicate transactionId across settlements for same account must be rejected',
    );
    console.log('✓ 3: Canonical content fingerprint & account-scoped transactionId duplicate detection verified');

    // 4. Partial credit note allocations across mixed GST rates, quantities, and cumulative line-level credits
    const mixedOrd = (await orders.createOrder(
      authOwner,
      {
        channelCode: 'CUSTOM_WEB',
        sourceType: 'MANUAL',
        customerId: custId,
        allocatedLocationId: locA,
        idempotencyKey: `p8-mixed-${orgId}`,
        items: [
          { variantId: var5Id, quantity: 2, unitPricePaise: 5000, gstRateBps: 500 },
          { variantId: var18Id, quantity: 1, unitPricePaise: 10000, gstRateBps: 1800 },
        ],
      },
      'p8-corr',
    )).order;
    await orders.confirmOrder(authOwner, mixedOrd.id, 'p8-corr');
    await orders.allocateOrder(authOwner, mixedOrd.id, { locationId: locA, idempotencyKey: `p8-alloc-${orgId}` }, 'p8-corr');
    await orders.createAndDispatchShipment(
      authOwner,
      mixedOrd.id,
      {
        locationId: locA,
        idempotencyKey: `p8-ship-${orgId}`,
        courierName: 'BlueDart',
        awbNumber: `BD-${orgId.slice(0, 6)}`,
        items: mixedOrd.items.map((it) => ({ orderItemId: it.id, quantity: it.quantity })),
      },
      'p8-corr',
    );
    const invMixed = (await orders.issueInvoice(authOwner, mixedOrd.id, 'p8-corr', `p8-inv-${orgId}`)).invoice;

    const cn1 = await orders.issueCreditNote(
      authOwner,
      invMixed.id,
      {
        reason: 'Partial return 1x 5% item',
        idempotencyKey: `p8-cn1-${orgId}`,
        items: [{ sku: 'SKU-5PCT', quantity: 1 }],
      },
      'p8-corr',
    );
    assert.equal(cn1.totalPaise, '5250', '1x 5% item credit note should total 5250');
    assert.equal(Number(cn1.cgstPaise) + Number(cn1.sgstPaise) + Number(cn1.igstPaise), 250, 'Tax on 5% item must be strictly 250 (no 18% bleed)');
    assert.equal(cn1.itemsSnapshotJson.find((i) => i.sku === 'SKU-5PCT').quantity, 1, 'Credited quantity for SKU-5PCT must be recorded as 1');
    assert.equal(cn1.itemsSnapshotJson.find((i) => i.sku === 'SKU-18PCT').quantity, 0, 'Uncredited line quantity for SKU-18PCT must be 0');

    await orders.issueCreditNote(
      authOwner,
      invMixed.id,
      {
        reason: 'Partial return 2nd 5% item',
        idempotencyKey: `p8-cn2-${orgId}`,
        items: [{ sku: 'SKU-5PCT', quantity: 1 }],
      },
      'p8-corr',
    );
    await assert.rejects(
      () =>
        orders.issueCreditNote(
          authOwner,
          invMixed.id,
          {
            reason: 'Over-credit 5% item',
            idempotencyKey: `p8-cn3-${orgId}`,
            items: [{ sku: 'SKU-5PCT', quantity: 1 }],
          },
          'p8-corr',
        ),
      /exceeds remaining creditable/i,
      'Cumulative line-level credit must block over-crediting SKU-5PCT even when SKU-18PCT has remaining balance',
    );
    console.log('✓ 4: Partial credit notes across mixed GST rates, quantities & cumulative line-level credits verified');

    // 6. Tax-exclusive line-item GST refund adjustments, pending vs refunded separation, & historical COGS with cost change
    const ret = await orders.createReturn(
      authOwner,
      mixedOrd.id,
      {
        returnType: 'CUSTOMER_RETURN',
        disposition: 'RESTOCK',
        locationId: locA,
        refundAmountPaise: 10500,
        reason: 'Mixed restock and damaged return',
        idempotencyKey: `p8-ret-${orgId}`,
        items: [{ orderItemId: mixedOrd.items.find((i) => i.skuSnapshot === 'SKU-5PCT').id, quantity: 2 }],
      },
      'p8-corr',
    );
    // Simulate inventory purchase cost increase between dispatch (2500) and return (9000)
    await adminClient.query(
      `UPDATE public.inventory_balances SET avg_cost_paise = 9000, avg_cost_exact = 9000, total_value_paise = physical_qty * 9000 WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
      [orgId, var5Id, locA],
    );
    await orders.approveAndReceiveReturn(authOwner, ret.id, 'p8-corr', `p8-ret-rcv-${orgId}`, {
      inspectionNotes: '1 good, 1 damaged',
      items: [{ returnItemId: ret.items[0].id, restockQty: 1, damagedQty: 1, rejectedQty: 0 }],
    });

    // Before recordRefund: return is RECEIVED (pending refund), so netSalesPaise must NOT deduct refund yet
    const analyticsPending = await finance.getAnalytics(authOwner, { locationId: locA });
    const expectedTotalExTax = 130000n;
    assert.equal(analyticsPending.summary.totalSalesExTaxPaise, expectedTotalExTax.toString());
    assert.equal(analyticsPending.summary.netSalesPaise, expectedTotalExTax.toString(), 'Pending return must not deduct from netSalesPaise before refund');
    assert.equal(analyticsPending.summary.pendingReturnRequestsCount, 1);

    // Complete refund: 10500 paise for 5% GST item must deduct exactly 10000 taxable paise (not 9417)
    await orders.recordRefund(authOwner, ret.id, { refundReference: `REF-${orgId.slice(0, 8)}` }, 'p8-corr');
    const analytics = await finance.getAnalytics(authOwner, { locationId: locA });
    assert.equal(
      analytics.summary.netSalesPaise,
      (expectedTotalExTax - 10000n).toString(),
      'Completed 5% GST refund of 10500 paise must deduct exactly 10000 taxable paise',
    );
    // Issued COGS in locA: mixedOrd shipped 2*2500 + 1*5000 = 10000
    // Return received at original dispatched cost 2500 (not 9000!): 2*2500 = 5000, damaged 1*2500 = 2500 => restockedCogs = 2500 => historicalCogs = 7500
    assert.equal(analytics.summary.issuedCogsPaise, '10000');
    assert.equal(analytics.summary.restockedCogsPaise, '2500', 'Only restocked unit COGS at original dispatched cost (2500) should offset issued COGS');
    assert.equal(analytics.summary.historicalCogsPaise, '7500', 'Damaged unit COGS (2500) must remain in historical COGS');
    console.log('✓ 6: Line-item 5% GST refund (10000 ex-tax), pending/completed separation & dispatched-cost COGS invariance verified');

    // 7. Mixed-cost SKU-specific COGS reversal: 1 damaged @ 10000 paise + 1 restocked @ 1000 paise => reverse ONLY 1000 paise (not 5500)
    const locC = crypto.randomUUID();
    const prod10k = crypto.randomUUID();
    const var10k = crypto.randomUUID();
    const prod1k = crypto.randomUUID();
    const var1k = crypto.randomUUID();
    await adminClient.query(
      `INSERT INTO public.locations (id, organization_id, code, name, location_type, is_active) VALUES ($1, $2, 'P8-WHC', 'Warehouse C', 'WAREHOUSE', true)`,
      [locC, orgId],
    );
    await adminClient.query(
      `INSERT INTO public.products (id, organization_id, name, slug, product_type, hsn_code, gst_rate_bps, status)
       VALUES ($1, $2, 'Cost 10k', $3, 'SIMPLE', '8517', 500, 'ACTIVE'),
              ($4, $2, 'Cost 1k', $5, 'SIMPLE', '8517', 500, 'ACTIVE')`,
      [prod10k, orgId, `p8-10k-${orgId.slice(0, 8)}`, prod1k, `p8-1k-${orgId.slice(0, 8)}`],
    );
    await adminClient.query(
      `INSERT INTO public.product_variants (id, organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise, avg_cost_paise, status)
       VALUES ($1, $2, $3, 'SKU-10K', 'Std', 15000, 12000, 10000, 'ACTIVE'),
              ($4, $2, $5, 'SKU-1K', 'Std', 3000, 2000, 1000, 'ACTIVE')`,
      [var10k, orgId, prod10k, var1k, prod1k],
    );
    await adminClient.query(
      `INSERT INTO public.inventory_balances (organization_id, variant_id, location_id, bin_id, physical_qty, reserved_qty, damaged_qty, avg_cost_paise, avg_cost_exact, total_value_paise)
       VALUES ($1, $2, $3, NULL, 10, 0, 0, 10000, 10000, 100000),
              ($1, $4, $3, NULL, 10, 0, 0, 1000, 1000, 10000)`,
      [orgId, var10k, locC, var1k],
    );
    await adminClient.query(
      `INSERT INTO public.inventory_movements (organization_id, idempotency_key, variant_id, location_id, bin_id, movement_type, quantity_delta, reserved_delta, balance_after_physical, balance_after_reserved, balance_after_damaged, balance_after_in_transit, unit_cost_paise, reason, actor_user_id)
       VALUES ($1, $2, $3, $4, NULL, 'OPENING_STOCK', 10, 0, 10, 0, 0, 0, 10000, 'Seed 10k', $6),
              ($1, $5, $7, $4, NULL, 'OPENING_STOCK', 10, 0, 10, 0, 0, 0, 1000, 'Seed 1k', $6)`,
      [orgId, `p8-s10k-${var10k}`, var10k, locC, `p8-s1k-${var1k}`, ownerId, var1k],
    );
    const mixCostOrd = (await orders.createOrder(
      authOwner,
      {
        channelCode: 'CUSTOM_WEB',
        sourceType: 'MANUAL',
        customerId: custId,
        allocatedLocationId: locC,
        idempotencyKey: `p8-mixcost-${orgId}`,
        items: [
          { variantId: var10k, quantity: 1, unitPricePaise: 12000, gstRateBps: 500 },
          { variantId: var1k, quantity: 1, unitPricePaise: 2000, gstRateBps: 500 },
        ],
      },
      'p8-corr',
    )).order;
    await orders.confirmOrder(authOwner, mixCostOrd.id, 'p8-corr');
    await orders.allocateOrder(authOwner, mixCostOrd.id, { locationId: locC, idempotencyKey: `p8-mc-al-${orgId}` }, 'p8-corr');
    await orders.createAndDispatchShipment(
      authOwner,
      mixCostOrd.id,
      {
        locationId: locC,
        idempotencyKey: `p8-mc-sh-${orgId}`,
        courierName: 'Delhivery',
        awbNumber: `DL-${orgId.slice(0, 6)}`,
        items: mixCostOrd.items.map((it) => ({ orderItemId: it.id, quantity: it.quantity })),
      },
      'p8-corr',
    );
    const invMixCost = (await orders.issueInvoice(authOwner, mixCostOrd.id, 'p8-corr', `p8-mc-inv-${orgId}`)).invoice;
    const retMc = await orders.createReturn(
      authOwner,
      mixCostOrd.id,
      {
        returnType: 'CUSTOMER_RETURN',
        disposition: 'RESTOCK',
        locationId: locC,
        refundAmountPaise: 2100,
        reason: '10k damaged, 1k restocked',
        idempotencyKey: `p8-mc-ret-${orgId}`,
        items: mixCostOrd.items.map((it) => ({ orderItemId: it.id, quantity: 1 })),
      },
      'p8-corr',
    );
    const ri10k = retMc.items.find((ri) => ri.variantId === var10k);
    const ri1k = retMc.items.find((ri) => ri.variantId === var1k);
    await orders.approveAndReceiveReturn(authOwner, retMc.id, 'p8-corr', `p8-mc-rcv-${orgId}`, {
      items: [
        { returnItemId: ri10k.id, restockQty: 0, damagedQty: 1, rejectedQty: 0 },
        { returnItemId: ri1k.id, restockQty: 1, damagedQty: 0, rejectedQty: 0 },
      ],
    });
    const anMixCost = await finance.getAnalytics(authOwner, { locationId: locC });
    assert.equal(anMixCost.summary.issuedCogsPaise, '11000');
    assert.equal(anMixCost.summary.restockedCogsPaise, '1000', 'Mixed-cost return must reverse ONLY restocked 1000 paise, not 5500');
    assert.equal(anMixCost.summary.historicalCogsPaise, '10000');

    // 8. Repeated small partial credit notes: verify cumulative taxable & GST never exceed original balances
    let cumTaxable = 0n;
    let cumCgst = 0n;
    let cumSgst = 0n;
    for (let k = 0; k < 5; k++) {
      const partCn = await orders.issueCreditNote(
        authOwner,
        invMixCost.id,
        {
          reason: `Small partial credit ${k + 1}`,
          idempotencyKey: `p8-small-cn-${k}-${orgId}`,
          items: [{ sku: 'SKU-1K', amountPaise: 420 }], // 5 * 420 = 2100 = 2000 taxable + 50 CGST + 50 SGST
        },
        'p8-corr',
      );
      const snap = partCn.itemsSnapshotJson.find((i) => i.sku === 'SKU-1K');
      cumTaxable += BigInt(snap.taxablePaise);
      cumCgst += BigInt(snap.cgstPaise);
      cumSgst += BigInt(snap.sgstPaise);
      assert.ok(cumTaxable <= 2000n, `Cumulative taxable (${cumTaxable}) must never exceed 2000`);
      assert.ok(cumCgst <= 50n, `Cumulative CGST (${cumCgst}) must never exceed 50`);
      assert.ok(cumSgst <= 50n, `Cumulative SGST (${cumSgst}) must never exceed 50`);
    }
    assert.equal(cumTaxable, 2000n);
    assert.equal(cumCgst, 50n);
    assert.equal(cumSgst, 50n);

    // 9. Settlement canonical sorting across fee components & production env validation
    await finance.importSettlement(
      authOwner,
      {
        platform: 'AMAZON',
        channelAccountId: acc1Id,
        locationId: locA,
        settlementRef: 'P8-FEE-SORT-1',
        settlementDate: '2026-12-16',
        actualPaidPaise: 17000,
        rows: [
          {
            externalOrderId: 'AMZ-FS-1',
            grossSalesPaise: 10000,
            commissionPaise: 1000,
            shippingFeePaise: 0,
            collectionFeePaise: 0,
            adsDeductionPaise: 0,
            refundDeductionPaise: 0,
            tdsPaise: 0,
            tcsPaise: 0,
            otherAdjustmentPaise: 0,
          },
          {
            externalOrderId: 'AMZ-FS-1',
            grossSalesPaise: 10000,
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
      'p8-corr',
    );
    await assert.rejects(
      () =>
        finance.importSettlement(
          authOwner,
          {
            platform: 'AMAZON',
            channelAccountId: acc1Id,
            locationId: locA,
            settlementRef: 'P8-FEE-SORT-2',
            settlementDate: '2026-12-16',
            actualPaidPaise: 17000,
            rows: [
              {
                externalOrderId: 'AMZ-FS-1',
                grossSalesPaise: 10000,
                commissionPaise: 2000,
                shippingFeePaise: 0,
                collectionFeePaise: 0,
                adsDeductionPaise: 0,
                refundDeductionPaise: 0,
                tdsPaise: 0,
                tcsPaise: 0,
                otherAdjustmentPaise: 0,
              },
              {
                externalOrderId: 'AMZ-FS-1',
                grossSalesPaise: 10000,
                commissionPaise: 1000,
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
          'p8-corr',
        ),
      /Duplicate settlement content/i,
      'Reordered rows with equal externalOrderId and different fees must still match canonical fileHash',
    );
    const { validateServerEnv } = require(path.resolve('packages/shared/dist/index.js'));
    assert.throws(
      () =>
        validateServerEnv({
          NODE_ENV: 'production',
          APP_ENV: 'production',
          CORS_ALLOWED_ORIGINS: 'https://app.sidomni.in',
          DATABASE_URL: 'postgresql://sidomni_app:x@db.example:5432/prod',
          SUPABASE_URL: 'https://realproj.supabase.co',
          SUPABASE_ANON_KEY: 'real-anon-key',
          CSRF_SECRET: 'a'.repeat(32),
          COOKIE_SECURE: 'false',
          HEALTH_CHECK_TOKEN: 'b'.repeat(16),
        }),
      /COOKIE_SECURE/,
    );
    console.log('✓ 7, 8 & 9: Mixed-cost SKU COGS (1000 not 5500), repeated partial CN rounding, fee-sorted hash & prod env validation verified');

    // 10. 3-version inventory idempotency compatibility & legacy nested collision rejection
    const {
      computeIdempotencyHash: computeInvHash,
      matchesInventoryIdempotencyHash,
    } = require(path.resolve('packages/database/dist/index.js'));
    const { serializeCanonicalPayload } = require(path.resolve('packages/shared/dist/index.js'));
    const flatPayload = { variantId: var1k, locationId: locC, binId: null, quantity: 2, unitCostPaise: 1000, reason: 'Test' };
    const legacyFlatHash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ operation: 'MUTATE:STOCK_RECEIPT', ...flatPayload }, Object.keys({ operation: 'MUTATE:STOCK_RECEIPT', ...flatPayload }).sort()))
      .digest('hex');
    const p81CanonicalHash = crypto
      .createHash('sha256')
      .update(serializeCanonicalPayload('MUTATE:STOCK_RECEIPT', flatPayload))
      .digest('hex');
    const rc2Hash = computeInvHash('MUTATE:STOCK_RECEIPT', flatPayload);
    assert.ok(rc2Hash.startsWith('v2:') && rc2Hash.length === 64, 'RC2 hash must be v2: + 61 hex (64 chars)');
    assert.equal(matchesInventoryIdempotencyHash(legacyFlatHash, 'MUTATE:STOCK_RECEIPT', flatPayload), true);
    assert.equal(matchesInventoryIdempotencyHash(p81CanonicalHash, 'MUTATE:STOCK_RECEIPT', flatPayload), true);
    assert.equal(matchesInventoryIdempotencyHash(rc2Hash, 'MUTATE:STOCK_RECEIPT', flatPayload), true);
    assert.equal(
      matchesInventoryIdempotencyHash(legacyFlatHash, 'MUTATE:STOCK_RECEIPT', { ...flatPayload, nested: { qty: 99 } }),
      false,
      'Must reject legacy nested payload collision',
    );

    // 11. Persistent atomic login rate-limit table check (concurrent UPSERT)
    const rlKey = `account:${crypto.createHash('sha256').update(`rl-${orgId}@test.in`).digest('hex').slice(0, 32)}`;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        adminClient.query(
          `INSERT INTO public.auth_rate_limits (key, attempt_count, window_reset_at, cooldown_until, updated_at)
           VALUES ($1, 1, NOW() + INTERVAL '15 minutes', NULL, NOW())
           ON CONFLICT (key) DO UPDATE SET
             attempt_count = auth_rate_limits.attempt_count + 1,
             cooldown_until = CASE WHEN auth_rate_limits.attempt_count + 1 >= 5 THEN NOW() + INTERVAL '30 seconds' ELSE NULL END,
             updated_at = NOW()`,
          [rlKey],
        ),
      ),
    );
    const rlRow = await adminClient.query(`SELECT attempt_count, cooldown_until FROM public.auth_rate_limits WHERE key = $1`, [rlKey]);
    assert.equal(rlRow.rows[0].attempt_count, 5, '5 concurrent login failures must atomically increment to 5');
    assert.ok(rlRow.rows[0].cooldown_until !== null, '5th failure must set persistent cooldown_until');
    await adminClient.query(`DELETE FROM public.auth_rate_limits WHERE key = $1`, [rlKey]);
    console.log('✓ 10 & 11: 3-version inventory idempotency & atomic persistent auth_rate_limits verified');

    // 12. Same-SKU two-line order return: 1 restocked @ ₹10 (1000 paise) + 1 damaged @ ₹10 (1000 paise) => reverse ONLY 1000 paise
    const locD = crypto.randomUUID();
    await adminClient.query(
      `INSERT INTO public.locations (id, organization_id, code, name, location_type, is_active) VALUES ($1, $2, 'P8-WHD', 'Warehouse D', 'WAREHOUSE', true)`,
      [locD, orgId],
    );
    await adminClient.query(
      `INSERT INTO public.inventory_balances (organization_id, variant_id, location_id, bin_id, physical_qty, reserved_qty, damaged_qty, avg_cost_paise, avg_cost_exact, total_value_paise)
       VALUES ($1, $2, $3, NULL, 10, 0, 0, 1000, 1000, 10000)`,
      [orgId, var1k, locD],
    );
    await adminClient.query(
      `INSERT INTO public.inventory_movements (organization_id, idempotency_key, variant_id, location_id, bin_id, movement_type, quantity_delta, reserved_delta, balance_after_physical, balance_after_reserved, balance_after_damaged, balance_after_in_transit, unit_cost_paise, reason, actor_user_id)
       VALUES ($1, $2, $3, $4, NULL, 'OPENING_STOCK', 10, 0, 10, 0, 0, 0, 1000, 'Seed 1k D', $5)`,
      [orgId, `p8-s1kD-${var1k}`, var1k, locD, ownerId],
    );
    const sameSkuOrd = (await orders.createOrder(
      authOwner,
      {
        channelCode: 'CUSTOM_WEB',
        sourceType: 'MANUAL',
        customerId: custId,
        allocatedLocationId: locD,
        idempotencyKey: `p8-samesku-${orgId}`,
        items: [
          { variantId: var1k, quantity: 1, unitPricePaise: 2000, gstRateBps: 500 },
          { variantId: var1k, quantity: 1, unitPricePaise: 2000, gstRateBps: 500 },
        ],
      },
      'p8-corr',
    )).order;
    await orders.confirmOrder(authOwner, sameSkuOrd.id, 'p8-corr');
    await orders.allocateOrder(authOwner, sameSkuOrd.id, { locationId: locD, idempotencyKey: `p8-ss-al-${orgId}` }, 'p8-corr');
    await orders.createAndDispatchShipment(
      authOwner,
      sameSkuOrd.id,
      {
        locationId: locD,
        idempotencyKey: `p8-ss-sh-${orgId}`,
        courierName: 'Delhivery',
        awbNumber: `DLSS-${orgId.slice(0, 6)}`,
        items: sameSkuOrd.items.map((it) => ({ orderItemId: it.id, quantity: it.quantity })),
      },
      'p8-corr',
    );
    const retSs = await orders.createReturn(
      authOwner,
      sameSkuOrd.id,
      {
        returnType: 'CUSTOMER_RETURN',
        disposition: 'RESTOCK',
        locationId: locD,
        refundAmountPaise: 2100,
        reason: 'Same SKU 1 restock, 1 damaged',
        idempotencyKey: `p8-ss-ret-${orgId}`,
        items: sameSkuOrd.items.map((it) => ({ orderItemId: it.id, quantity: 1 })),
      },
      'p8-corr',
    );
    await orders.approveAndReceiveReturn(authOwner, retSs.id, 'p8-corr', `p8-ss-rcv-${orgId}`, {
      items: [
        { returnItemId: retSs.items[0].id, restockQty: 1, damagedQty: 0, rejectedQty: 0 },
        { returnItemId: retSs.items[1].id, restockQty: 0, damagedQty: 1, rejectedQty: 0 },
      ],
    });
    const anSameSku = await finance.getAnalytics(authOwner, { locationId: locD });
    assert.equal(anSameSku.summary.issuedCogsPaise, '2000');
    assert.equal(anSameSku.summary.restockedCogsPaise, '1000', 'Same-SKU 1 restocked + 1 damaged @ ₹10 must reverse ONLY 1000 paise');
    assert.equal(anSameSku.summary.historicalCogsPaise, '1000');

    // 13. Pre-auth concurrency-safe login rate limit & restart persistence
    const { AuthController } = require(path.resolve('apps/api/dist/modules/auth/auth.controller.js'));
    const { JwtVerifierService } = require(path.resolve('apps/api/dist/security/jwt-verifier.service.js'));
    const authCtrl1 = new AuthController(prisma, new JwtVerifierService());
    const testEmail = `concurrent-rl-${orgId.slice(0, 8)}@sidomni.test`;
    const rlTestAccKey = `account:${crypto.createHash('sha256').update(testEmail).digest('hex').slice(0, 32)}`;
    const origFetch = globalThis.fetch;
    let providerCalls = 0;
    globalThis.fetch = async () => {
      providerCalls++;
      return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
    };
    try {
      const mockReq = { ip: '203.0.113.42' };
      const results = await Promise.allSettled(
        Array.from({ length: 7 }, () => authCtrl1.login({ email: testEmail, password: 'wrong' }, mockReq)),
      );
      const rejected429 = results.filter((r) => r.status === 'rejected' && r.reason?.status === 429).length;
      assert.equal(providerCalls, 5, 'Exactly 5 simultaneous requests may reach provider before 429 gate blocks');
      assert.equal(rejected429, 2, 'Requests 6 and 7 must be blocked with 429 pre-auth');

      // Simulate server restart with fresh AuthController instance
      const authCtrl2 = new AuthController(prisma, new JwtVerifierService());
      await assert.rejects(
        () => authCtrl2.login({ email: testEmail, password: 'wrong' }, mockReq),
        (err) => err?.status === 429,
        'Cooldown must persist across server restarts',
      );
    } finally {
      globalThis.fetch = origFetch;
      await adminClient.query(`DELETE FROM public.auth_rate_limits WHERE key LIKE $1 OR key = $2`, [
        rlTestAccKey,
        `ip:${crypto.createHash('sha256').update('203.0.113.42').digest('hex').slice(0, 32)}`,
      ]);
    }
    console.log('✓ 12 & 13: Same-SKU return-item COGS (1000 paise) & concurrent pre-auth login rate-limit + restart persistence verified');

    console.log('ALL PHASE 08 MANDATORY PRE-DEVELOPMENT FINANCIAL GATE CHECKS PASSED!');
  } finally {
    await adminClient.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => {});
    await adminClient.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2)`, [ownerId, whMgrAId]).catch(() => {});
    await adminClient.end();
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
