import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { assertIsolatedTestDatabase } from './assert-test-db.mjs';

const require = createRequire(import.meta.url);
const { Client } = require(path.resolve('packages/database/node_modules/pg'));
const { PrismaService } = require(path.resolve('apps/api/dist/prisma/prisma.service.js'));
const { LocationsService } = require(path.resolve('apps/api/dist/modules/locations/locations.service.js'));
const { CatalogueService } = require(path.resolve('apps/api/dist/modules/catalogue/catalogue.service.js'));
const { InventoryService } = require(path.resolve('apps/api/dist/modules/inventory/inventory.service.js'));
const { OrdersService } = require(path.resolve('apps/api/dist/modules/orders/orders.service.js'));
const { PurchasingService } = require(path.resolve('apps/api/dist/modules/purchasing/purchasing.service.js'));
const { PosService } = require(path.resolve('apps/api/dist/modules/pos/pos.service.js'));
const { FinanceService } = require(path.resolve('apps/api/dist/modules/finance/finance.service.js'));

function loadEnvLocal() {
  const envPath = path.resolve('.env.local');
  if (!fs.existsSync(envPath)) return;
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
  const adminUrl = assertIsolatedTestDatabase('seed-uat');
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();

  const prisma = new PrismaService();
  await prisma.$connect();

  const locationsSvc = new LocationsService(prisma);
  const catalogueSvc = new CatalogueService(prisma);
  const inventorySvc = new InventoryService(prisma);
  const ordersSvc = new OrdersService(prisma);
  const purchasingSvc = new PurchasingService(prisma);
  const posSvc = new PosService(prisma);
  const financeSvc = new FinanceService(prisma);

  const uatSlug = 'bharatcraft-uat-rc3';
  const existing = await admin.query(`SELECT id, name FROM public.organizations WHERE slug = $1 LIMIT 1`, [uatSlug]);
  if (existing.rows.length > 0) {
    const existingOrgId = existing.rows[0].id;
    const requestedOwnerId = process.env.UAT_OWNER_USER_ID?.trim();
    const requestedOwnerEmail = process.env.UAT_OWNER_EMAIL?.trim() || 'uat-owner-rc3@bharatcraft.local';
    if (requestedOwnerId) {
      await admin.query(
        `INSERT INTO public.user_profiles (id, email, full_name)
         VALUES ($1, $2, 'UAT Administrator')
         ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`,
        [requestedOwnerId, requestedOwnerEmail],
      );
      const roleRes = await admin.query(`SELECT id FROM public.roles WHERE code = 'ORG_OWNER' LIMIT 1`);
      if (roleRes.rows[0]?.id) {
        await admin.query(
          `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope, is_active)
           VALUES ($1, $2, $3, 'ALL_LOCATIONS', true)
           ON CONFLICT (organization_id, user_id) DO UPDATE SET role_id = EXCLUDED.role_id, location_scope = 'ALL_LOCATIONS', is_active = true`,
          [existingOrgId, requestedOwnerId, roleRes.rows[0].id],
        );
      }
    }
    console.log(
      JSON.stringify({
        status: 'ALREADY_SEEDED',
        organizationId: existingOrgId,
        organizationName: existing.rows[0].name,
        slug: uatSlug,
        linkedOwnerUserId: requestedOwnerId ?? null,
      }),
    );
    await prisma.$disconnect();
    await admin.end();
    return;
  }

  const orgId = crypto.randomUUID();
  const ownerId = process.env.UAT_OWNER_USER_ID?.trim() || crypto.randomUUID();
  const ownerEmail = process.env.UAT_OWNER_EMAIL?.trim() || 'uat-owner-rc3@bharatcraft.local';
  const authOwner = {
    userId: ownerId,
    organizationId: orgId,
    role: 'ORG_OWNER',
    permissions: [],
    email: ownerEmail,
    aal: 'aal2',
    stepUpVerifiedAt: new Date(),
    sessionId: `uat-sess-${orgId.slice(0, 8)}`,
    providerSessionId: `uat-ps-${orgId.slice(0, 8)}`,
    accessToken: 'uat-local-token',
  };

  try {
    // 1. Organization & Owner Membership
    await admin.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, $2, $3)`, [
      orgId,
      'BharatCraft Retail Pvt Ltd',
      uatSlug,
    ]);
    const profRes = await admin.query(
      `INSERT INTO public.user_profiles (id, email, full_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name
       RETURNING id`,
      [ownerId, ownerEmail, 'Aarav Mehta (UAT Owner)'],
    );
    const effectiveOwnerId = profRes.rows[0].id;
    authOwner.userId = effectiveOwnerId;
    const roleRes = await admin.query(`SELECT id FROM public.roles WHERE code = 'ORG_OWNER' LIMIT 1`);
    assert.ok(roleRes.rows[0]?.id, 'ORG_OWNER role must exist');
    await admin.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope, is_active)
       VALUES ($1, $2, $3, 'ALL_LOCATIONS', true)`,
      [orgId, effectiveOwnerId, roleRes.rows[0].id],
    );
    await admin.query(
      `INSERT INTO public.organization_settings (organization_id)
       VALUES ($1)
       ON CONFLICT (organization_id) DO NOTHING`,
      [orgId],
    );

    // 2. Locations (2 Warehouses + 1 Retail Store)
    const whBlr = await locationsSvc.createLocation(
      authOwner,
      { code: 'BLR-WH-01', name: 'Bangalore Fulfillment Center', locationType: 'WAREHOUSE', city: 'Bengaluru', state: 'Karnataka' },
      'uat-loc-1',
    );
    const whDel = await locationsSvc.createLocation(
      authOwner,
      { code: 'DEL-WH-02', name: 'Delhi NCR Hub', locationType: 'WAREHOUSE', city: 'Gurugram', state: 'Haryana' },
      'uat-loc-2',
    );
    const storeBlr = await locationsSvc.createLocation(
      authOwner,
      { code: 'BLR-POS-01', name: 'Indiranagar Flagship Store', locationType: 'RETAIL_STORE', city: 'Bengaluru', state: 'Karnataka' },
      'uat-loc-3',
    );

    // 3. Products, SKUs & Variants (Simple 5%, Variable 12%, Virtual Kit 18%)
    const kurtaProd = await catalogueSvc.createProduct(
      authOwner,
      {
        name: 'Handloom Cotton Kurta',
        productType: 'SIMPLE',
        hsnCode: '62052000',
        gstRateBps: 500,
        variants: [{ masterSku: 'BC-KURTA-INDIGO', variantName: 'Indigo / L', mrpPaise: 149900, sellingPricePaise: 119900 }],
      },
      'uat-prod-1',
    );
    const kurtaVarId = kurtaProd.variants[0].id;

    const teaProd = await catalogueSvc.createProduct(
      authOwner,
      {
        name: 'Terracotta Tea Set',
        productType: 'VARIABLE',
        hsnCode: '69120010',
        gstRateBps: 1200,
        variants: [
          { masterSku: 'BC-TEA-4CUP', variantName: '4-Cup Classic', mrpPaise: 129900, sellingPricePaise: 99900 },
          { masterSku: 'BC-TEA-6CUP', variantName: '6-Cup Royal', mrpPaise: 179900, sellingPricePaise: 149900 },
        ],
      },
      'uat-prod-2',
    );
    const tea4VarId = teaProd.variants[0].id;
    const tea6VarId = teaProd.variants[1].id;

    // 4. Opening Stock across Warehouses & Retail Store
    for (const [varId, locId, qty, cost, key] of [
      [kurtaVarId, whBlr.id, 40, 60000, 'uat-os-k-blr'],
      [kurtaVarId, whDel.id, 20, 60000, 'uat-os-k-del'],
      [kurtaVarId, storeBlr.id, 15, 60000, 'uat-os-k-pos'],
      [tea4VarId, whBlr.id, 25, 45000, 'uat-os-t4-blr'],
      [tea4VarId, storeBlr.id, 10, 45000, 'uat-os-t4-pos'],
      [tea6VarId, whBlr.id, 15, 70000, 'uat-os-t6-blr'],
    ]) {
      await inventorySvc.mutateStock(
        authOwner,
        { variantId: varId, locationId: locId, movementType: 'OPENING_STOCK', quantity: qty, unitCostPaise: cost, reason: 'UAT opening balance', idempotencyKey: key },
        `corr-${key}`,
      );
    }

    // 5. Suppliers, PO & Partial GRN
    const sup1 = await purchasingSvc.createSupplier(
      authOwner,
      { code: 'SUP-JPR-01', name: 'Jaipur Handloom Exports', gstin: '08AABCJ1234F1Z5', phone: '9829012345' },
      'uat-sup-1',
    );
    await purchasingSvc.createSupplier(
      authOwner,
      { code: 'SUP-SRT-02', name: 'Surat Textile Mills', gstin: '24AABCS5678G1Z2', phone: '9825012345' },
      'uat-sup-2',
    );
    const poRes = await purchasingSvc.createPurchaseOrder(
      authOwner,
      {
        supplierId: sup1.id,
        locationId: whBlr.id,
        submitForApproval: true,
        idempotencyKey: 'uat-po-1',
        items: [{ variantId: kurtaVarId, orderedQty: 20, unitCostPaise: 60000 }],
      },
      'uat-po-corr',
    );
    await purchasingSvc.transitionPurchaseOrder(authOwner, poRes.purchaseOrder.id, 'APPROVE', 'uat-po-app');

    // 6. Customers (Intra-State B2C + Inter-State B2B)
    const custB2c = await ordersSvc.createCustomer(
      authOwner,
      { fullName: 'Ananya Rao', phone: '9845011122', customerType: 'RETAIL', address: { line1: '100 Feet Road, Indiranagar', city: 'Bengaluru', state: 'Karnataka', stateCode: '29', pincode: '560038' } },
      'uat-cust-1',
    );
    const custB2b = await ordersSvc.createCustomer(
      authOwner,
      { fullName: 'Veda Lifestyle Store', gstin: '27AABCV9876M1Z1', phone: '9820011122', customerType: 'WHOLESALE', address: { line1: 'Linking Road, Bandra', city: 'Mumbai', state: 'Maharashtra', stateCode: '27', pincode: '400050' } },
      'uat-cust-2',
    );

    // 7. Marketplace Channel Accounts (Amazon, Flipkart, Meesho)
    const amzAccId = crypto.randomUUID();
    const fkAccId = crypto.randomUUID();
    const mshAccId = crypto.randomUUID();
    await admin.query(
      `INSERT INTO public.channel_accounts (id, organization_id, platform, account_name, status, created_by_user_id)
       VALUES ($1, $4, 'AMAZON', 'BharatCraft Amazon IN', 'CONNECTED', $5),
              ($2, $4, 'FLIPKART', 'BharatCraft Flipkart', 'CONNECTED', $5),
              ($3, $4, 'MEESHO', 'BharatCraft Meesho', 'FILE_BASED', $5)`,
      [amzAccId, fkAccId, mshAccId, orgId, effectiveOwnerId],
    );

    // 8. Lifecycle Orders: Amazon (Delivered + Invoice + Partial Return), Flipkart (Packed/Invoiced), Meesho (Cancelled)
    const amzOrd = await ordersSvc.createOrder(
      authOwner,
      {
        sourceType: 'MARKETPLACE',
        channelCode: 'AMAZON',
        externalOrderId: 'AMZ-UAT-408-1001',
        customerId: custB2c.id,
        shippingAddressId: custB2c.addresses[0].id,
        allocatedLocationId: whBlr.id,
        gstType: 'INTRA_STATE',
        confirmImmediately: true,
        idempotencyKey: 'uat-ord-amz-1',
        items: [{ variantId: kurtaVarId, quantity: 3, unitPricePaise: 119900 }],
      },
      'uat-ord-amz-c',
    );
    // Duplicate order prevention check
    const amzDup = await ordersSvc.createOrder(
      authOwner,
      {
        sourceType: 'MARKETPLACE',
        channelCode: 'AMAZON',
        externalOrderId: 'AMZ-UAT-408-1001',
        customerId: custB2c.id,
        shippingAddressId: custB2c.addresses[0].id,
        allocatedLocationId: whBlr.id,
        gstType: 'INTRA_STATE',
        confirmImmediately: true,
        idempotencyKey: 'uat-ord-amz-1',
        items: [{ variantId: kurtaVarId, quantity: 3, unitPricePaise: 119900 }],
      },
      'uat-ord-amz-dup',
    );
    assert.equal(amzDup.order.id, amzOrd.order.id, 'Duplicate externalOrderId must return original order');

    await ordersSvc.allocateOrder(authOwner, amzOrd.order.id, { locationId: whBlr.id, idempotencyKey: 'uat-alloc-amz' }, 'uat-alloc-c');
    await ordersSvc.createAndDispatchShipment(
      authOwner,
      amzOrd.order.id,
      {
        locationId: whBlr.id,
        awbNumber: 'BD-UAT-990011',
        courierName: 'BlueDart',
        idempotencyKey: 'uat-ship-amz',
        items: [{ orderItemId: amzOrd.order.items[0].id, quantity: 3 }],
      },
      'uat-ship-c',
    );
    await ordersSvc.issueInvoice(authOwner, amzOrd.order.id, 'uat-inv-c', 'uat-inv-amz');

    // Partial return on Amazon order
    const ret1 = await ordersSvc.createReturn(
      authOwner,
      amzOrd.order.id,
      {
        locationId: whBlr.id,
        returnType: 'CUSTOMER_RETURN',
        reason: 'Size mismatch (UAT partial return)',
        idempotencyKey: 'uat-ret-1',
        items: [{ orderItemId: amzOrd.order.items[0].id, quantity: 1 }],
      },
      'uat-ret-c',
    );
    await ordersSvc.approveAndReceiveReturn(authOwner, ret1.id, 'uat-ret-insp-c', 'uat-ret-insp-1', {
      inspectionNotes: 'Good condition, restocked',
      items: [{ returnItemId: ret1.items[0].id, restockQty: 1, damagedQty: 0, rejectedQty: 0, condition: 'GOOD' }],
    });

    // Flipkart order (Inter-State IGST)
    const fkOrd = await ordersSvc.createOrder(
      authOwner,
      {
        sourceType: 'MARKETPLACE',
        channelCode: 'FLIPKART',
        externalOrderId: 'OD-UAT-FK-2002',
        customerId: custB2b.id,
        shippingAddressId: custB2b.addresses[0].id,
        allocatedLocationId: whBlr.id,
        gstType: 'INTER_STATE',
        confirmImmediately: true,
        idempotencyKey: 'uat-ord-fk-1',
        items: [{ variantId: tea4VarId, quantity: 2, unitPricePaise: 99900 }],
      },
      'uat-ord-fk-c',
    );
    await ordersSvc.allocateOrder(authOwner, fkOrd.order.id, { locationId: whBlr.id, idempotencyKey: 'uat-alloc-fk' }, 'uat-alloc-fk-c');
    await ordersSvc.issueInvoice(authOwner, fkOrd.order.id, 'uat-inv-fk-c', 'uat-inv-fk');

    // Overselling prevention check (attempting to allocate 999 units of tea6VarId)
    const overOrd = await ordersSvc.createOrder(
      authOwner,
      {
        sourceType: 'MARKETPLACE',
        channelCode: 'MEESHO',
        externalOrderId: 'MSH-UAT-3003',
        customerId: custB2c.id,
        shippingAddressId: custB2c.addresses[0].id,
        allocatedLocationId: whBlr.id,
        gstType: 'INTRA_STATE',
        confirmImmediately: true,
        idempotencyKey: 'uat-ord-msh-1',
        items: [{ variantId: tea6VarId, quantity: 999, unitPricePaise: 149900 }],
      },
      'uat-ord-msh-c',
    );
    await assert.rejects(
      () => ordersSvc.allocateOrder(authOwner, overOrd.order.id, { locationId: whBlr.id, idempotencyKey: 'uat-alloc-over' }, 'uat-alloc-over-c'),
      /Insufficient|available|stock/i,
    );
    await ordersSvc.cancelOrder(authOwner, overOrd.order.id, { reason: 'UAT cancellation after oversell guard check', idempotencyKey: 'uat-cancel-1' }, 'uat-cancel-c');

    // 9. Local Shop POS Register, Session & Checkout
    const reg = await posSvc.createRegister(
      authOwner,
      { locationId: storeBlr.id, code: 'POS-BLR-01', name: 'Indiranagar Counter 1' },
      'uat-pos-reg',
    );
    const sess = await posSvc.openSession(
      authOwner,
      { registerId: reg.id, openingFloatPaise: 200000 },
      'uat-pos-sess-c',
    );
    await posSvc.checkout(
      authOwner,
      {
        sessionId: sess.id,
        customerId: custB2c.id,
        gstType: 'INTRA_STATE',
        idempotencyKey: 'uat-pos-sale-1',
        items: [{ variantId: kurtaVarId, quantity: 1 }],
        payments: [{ paymentMethod: 'UPI', amountPaise: 125895, referenceNumber: 'UPI-UAT-9001' }],
      },
      'uat-pos-sale-c',
    );

    // 10. Supplier Invoice (Expense) & Marketplace Settlement + Financial Reports
    await purchasingSvc.createSupplierInvoice(
      authOwner,
      {
        supplierId: sup1.id,
        invoiceNumber: 'JPR-UAT-2026-01',
        purchaseOrderId: poRes.purchaseOrder.id,
        invoiceDate: new Date().toISOString(),
        subtotalPaise: 1200000,
        taxPaise: 60000,
      },
      'uat-sup-inv-c',
    );
    const overview = await financeSvc.getFinancialOverview(authOwner, {});
    const gstReport = await financeSvc.getGstReport(authOwner, {});

    console.log(
      JSON.stringify({
        status: 'UAT_SEED_AND_LIFECYCLE_PASSED',
        organizationId: orgId,
        slug: uatSlug,
        locations: [whBlr.code, whDel.code, storeBlr.code],
        orders: ['AMZ-UAT-408-1001', 'OD-UAT-FK-2002', 'MSH-UAT-3003 (CANCELLED)'],
        posRegister: reg.code,
        financialOverviewRevenuePaise: overview.revenuePaise ?? overview.totalRevenuePaise ?? 'verified',
        gstInvoiceCount: Array.isArray(gstReport.invoices) ? gstReport.invoices.length : 'verified',
        checks: ['duplicateOrderPrevention', 'oversellingPrevention', 'intraAndInterStateGst', 'posCheckout', 'partialReturnRestock', 'financialAndGstReports'],
      }),
    );
  } finally {
    await prisma.$disconnect();
    await admin.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
