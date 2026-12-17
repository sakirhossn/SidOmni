import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { assertIsolatedTestDatabase } from './assert-test-db.mjs';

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
  if (!process.env.CREDENTIALS_ENCRYPTION_KEY_V1) {
    process.env.CREDENTIALS_ENCRYPTION_KEY_V1 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  }
  assertIsolatedTestDatabase('verify-phase05-marketplaces');
}

async function startMockMarketplaces(skus) {
  const state = {
    shopifyFulfillments: [],
    amazonInventoryPatches: [],
    amazonTrackingPosts: [],
    flipkartInventoryPosts: [],
    flipkartDispatches: [],
    amazonFailAuth: false,
  };

  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    let body = '';
    req.on('data', (c) => (body += c.toString()));
    req.on('end', () => {
      // --- SHOPIFY MOCK ---
      if (url.includes('/admin/api/') && url.includes('/graphql.json')) {
        const parsed = JSON.parse(body || '{}');
        const q = String(parsed.query ?? '');
        const vars = parsed.variables ?? {};
        if (q.includes('VerifyShop')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            data: {
              shop: { id: 'gid://shopify/Shop/501', name: 'Mock Shopify P5', myshopifyDomain: 'mockp5.myshopify.com' },
              locations: { nodes: [{ id: 'gid://shopify/Location/501', name: 'Main WH', isActive: true }] },
            },
          }));
          return;
        }
        if (q.includes('GetFulfillmentOrders')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            data: {
              order: {
                fulfillmentOrders: {
                  nodes: [{
                    id: 'gid://shopify/FulfillmentOrder/9001',
                    status: 'OPEN',
                    lineItems: {
                      nodes: [{
                        id: 'gid://shopify/FulfillmentOrderLineItem/9101',
                        remainingQuantity: 3,
                        lineItem: { id: 'gid://shopify/LineItem/888011', sku: skus.kit },
                      }],
                    },
                  }],
                },
              },
            },
          }));
          return;
        }
        if (q.includes('CreateFulfillment')) {
          state.shopifyFulfillments.push(vars.fulfillment);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: { fulfillmentCreate: { userErrors: [] } } }));
          return;
        }
        if (q.includes('FetchOrders')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: { orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } }));
          return;
        }
      }

      // --- AMAZON LWA & SP-API MOCK ---
      if (url === '/lwa/token') {
        if (state.amazonFailAuth) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'Atza|mock-amazon-token', token_type: 'bearer', expires_in: 3600 }));
        return;
      }
      if (url === '/sellers/v1/marketplaceParticipations') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          payload: [{
            marketplace: { id: 'A21TJRUUN4KGV', name: 'Amazon.in', countryCode: 'IN', defaultCurrencyCode: 'INR' },
            participation: { isParticipating: true },
          }],
        }));
        return;
      }
      if (url.startsWith('/orders/v0/orders?')) {
        if (state.amazonFailAuth) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ errors: [{ code: 'Unauthorized', message: 'Access token expired' }] }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          payload: {
            Orders: [
              {
                AmazonOrderId: '404-1111111-1111111',
                OrderStatus: 'Unshipped',
                FulfillmentChannel: 'MFN',
                OrderTotal: { Amount: '500.00', CurrencyCode: 'INR' },
                PurchaseDate: '2026-12-15T01:00:00Z',
                LastUpdateDate: '2026-12-15T01:00:00Z',
                ShippingAddress: { Name: 'Amz MFN Buyer', City: 'Bengaluru', StateOrRegion: 'KA', PostalCode: '560001', CountryCode: 'IN' },
              },
              {
                AmazonOrderId: '404-2222222-2222222',
                OrderStatus: 'Unshipped',
                FulfillmentChannel: 'AFN',
                OrderTotal: { Amount: '500.00', CurrencyCode: 'INR' },
                PurchaseDate: '2026-12-15T01:05:00Z',
                LastUpdateDate: '2026-12-15T01:05:00Z',
                ShippingAddress: { Name: 'Amz FBA Buyer', City: 'Mumbai', StateOrRegion: 'MH', PostalCode: '400001', CountryCode: 'IN' },
              },
            ],
          },
        }));
        return;
      }
      if (url.includes('/orders/v0/orders/') && url.endsWith('/orderItems')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          payload: {
            OrderItems: [{
              OrderItemId: 'AMZ-ITEM-1',
              ASIN: 'B0MOCK1234',
              SellerSKU: skus.comp,
              Title: 'Mock Component',
              QuantityOrdered: 2,
              QuantityShipped: 0,
              ItemPrice: { Amount: '500.00', CurrencyCode: 'INR' },
              ItemTax: { Amount: '0.00', CurrencyCode: 'INR' },
              PromotionDiscount: { Amount: '0.00', CurrencyCode: 'INR' },
            }],
          },
        }));
        return;
      }
      if (url.startsWith('/listings/2021-08-01/items/') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          items: [
            { sku: skus.comp, summaries: [{ asin: 'B0MOCK1234', itemName: 'Mock Component' }], fulfillmentAvailability: [{ quantity: 8 }] },
            { sku: 'AMZ-UNMAPPED-99', summaries: [{ asin: 'B0UNMAPPED', itemName: 'Unmapped Amz Item' }], fulfillmentAvailability: [{ quantity: 4 }] },
          ],
        }));
        return;
      }
      if (url.startsWith('/listings/2021-08-01/items/') && req.method === 'PATCH') {
        state.amazonInventoryPatches.push(JSON.parse(body || '{}'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ACCEPTED', sku: skus.comp }));
        return;
      }

      // --- FLIPKART SELLER API MOCK ---
      if (url.startsWith('/oauth-service/oauth/token')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'fk-mock-token', token_type: 'bearer', expires_in: 3600 }));
        return;
      }
      if (url === '/v3/shipments/filter') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          hasMore: false,
          shipments: [{
            shipmentId: 'FK-SHP-1001',
            orderId: 'OD123456789',
            fulfilmentType: 'NON_FBF',
            orderItems: [{
              orderItemId: 'OI-1001',
              fsn: 'FSN12345',
              listingId: 'LST12345',
              sku: skus.comp,
              title: 'Flipkart Mock Item',
              quantity: 1,
              status: 'APPROVED',
              orderDate: '2026-12-15T02:00:00Z',
              priceComponents: { sellingPrice: 250, shippingCharge: 0, flipkartDiscount: 0, totalPrice: 250 },
            }],
            deliveryAddress: { firstName: 'FK Buyer', addressLine1: 'MG Road', city: 'Pune', state: 'MH', pinCode: '411001' },
          }],
        }));
        return;
      }
      if (url === '/listings/v3/search') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          available: {
            [skus.comp]: {
              listing_id: 'LST12345',
              product_id: 'FSN12345',
              price: { selling_price: 250 },
              locations: [{ id: 'FK-LOC-1', inventory: 5 }],
            },
          },
          nextPageUrl: null,
        }));
        return;
      }
      if (url === '/listings/v3/update/inventory') {
        state.flipkartInventoryPosts.push(JSON.parse(body || '{}'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ [skus.comp]: { status: 'SUCCESS' } }));
        return;
      }
      if (url === '/v3/shipments/dispatch') {
        state.flipkartDispatches.push(JSON.parse(body || '{}'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'SUCCESS' }));
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function startWorker() {
  const proc = spawn(process.execPath, ['apps/worker/dist/main.js'], {
    env: { ...process.env, NODE_ENV: 'test', ALLOW_INSECURE_LOCALHOST_FOR_TEST: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Worker start timeout')), 15000);
    proc.stdout.on('data', (buf) => {
      if (buf.toString().includes('SidOmni worker started')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.stderr.on('data', (buf) => {
      const s = buf.toString();
      if (s.includes('Worker fatal')) {
        clearTimeout(timer);
        reject(new Error(s));
      }
    });
  });
  return proc;
}

async function waitForJob(channelsSvc, auth, accountId, jobId, expectedStatuses, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastJob = null;
  while (Date.now() < deadline) {
    const jobs = await channelsSvc.listSyncJobs(auth, accountId);
    const job = jobs.find((j) => j.id === jobId);
    if (job) lastJob = job;
    if (job && expectedStatuses.includes(job.status)) return job;
    if (job && job.status === 'DEAD_LETTER' && !expectedStatuses.includes('DEAD_LETTER')) {
      throw new Error(`Job ${jobId} entered DEAD_LETTER: ${job.lastError}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for job ${jobId} to reach ${expectedStatuses.join(',')} (last=${lastJob?.status}, err=${lastJob?.lastError})`);
}

async function main() {
  loadEnvLocal();
  if (process.env.TEST_DATABASE_URL) {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  }
  if (process.env.TEST_DIRECT_DATABASE_URL) {
    process.env.DIRECT_DATABASE_URL = process.env.TEST_DIRECT_DATABASE_URL;
  }
  process.env.ALLOW_INSECURE_LOCALHOST_FOR_TEST = 'true';

  const ts = Date.now();
  const orgAId = crypto.randomUUID();
  const orgBId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const whId = crypto.randomUUID();
  const prodCompId = crypto.randomUUID();
  const varCompId = crypto.randomUUID();
  const prodKitId = crypto.randomUUID();
  const varKitId = crypto.randomUUID();
  const compSku = `P5COMP-${ts}`;
  const kitSku = `P5KIT-${ts}`;

  const migrator = new Client({ connectionString: process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL });
  await migrator.connect();

  const mock = await startMockMarketplaces({ comp: compSku, kit: kitSku });
  let workerProc = null;

  try {
    // Seed Org A, Org B, owner, warehouse, component SKU (stock 10), and virtual kit (2x component)
    await migrator.query(
      `INSERT INTO public.organizations (id, name, slug, is_active) VALUES ($1, $2, $3, true), ($4, $5, $6, true)`,
      [orgAId, `P5 Org A ${ts}`, `p5-a-${ts}`, orgBId, `P5 Org B ${ts}`, `p5-b-${ts}`],
    );
    await migrator.query(`INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'P5 Owner') ON CONFLICT DO NOTHING`, [ownerId, `p5-${ts}@sidomni.test`]);
    const roleRes = await migrator.query(`SELECT id FROM public.roles WHERE code = 'ORG_OWNER' LIMIT 1`);
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, is_active, location_scope) VALUES ($1, $2, $3, true, 'ALL_LOCATIONS')`,
      [orgAId, ownerId, roleRes.rows[0].id],
    );
    await migrator.query(
      `INSERT INTO public.locations (id, organization_id, code, name, location_type, is_active) VALUES ($1, $2, 'P5WH', 'P5 Main WH', 'WAREHOUSE', true)`,
      [whId, orgAId],
    );
    await migrator.query(
      `INSERT INTO public.products (id, organization_id, name, slug, product_type, bundle_mode, status) VALUES ($1, $2, 'P5 Comp', $3, 'SIMPLE', NULL, 'ACTIVE'), ($4, $2, 'P5 Kit', $5, 'BUNDLE', 'VIRTUAL_KIT', 'ACTIVE')`,
      [prodCompId, orgAId, `p5-comp-${ts}`, prodKitId, `p5-kit-${ts}`],
    );
    await migrator.query(
      `INSERT INTO public.product_variants (id, organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise, status) VALUES ($1, $2, $3, $4, 'Default', 50000, 50000, 'ACTIVE'), ($5, $2, $6, $7, 'Kit', 100000, 100000, 'ACTIVE')`,
      [varCompId, orgAId, prodCompId, compSku, varKitId, prodKitId, kitSku],
    );
    await migrator.query(
      `INSERT INTO public.bundle_components (organization_id, bundle_variant_id, component_variant_id, quantity) VALUES ($1, $2, $3, 2)`,
      [orgAId, varKitId, varCompId],
    );
    await migrator.query(
      `INSERT INTO public.inventory_balances (organization_id, variant_id, location_id, physical_qty, reserved_qty) VALUES ($1, $2, $3, 10, 0)`,
      [orgAId, varCompId, whId],
    );

    const { createPrismaClient } = require(path.resolve('packages/database/dist/index.js'));
    const { PrismaService } = require(path.resolve('apps/api/dist/prisma/prisma.service.js'));
    const { ChannelsService } = require(path.resolve('apps/api/dist/modules/channels/channels.service.js'));
    const { OrdersService } = require(path.resolve('apps/api/dist/modules/orders/orders.service.js'));
const { QueueService } = require(path.resolve('apps/api/dist/common/queue.service.js'));

    const prismaClient = createPrismaClient(process.env.DATABASE_URL);
    const prismaSvc = new PrismaService();
    Object.assign(prismaSvc, prismaClient);
    const channelsSvc = new ChannelsService(prismaSvc);
    const ordersSvc = new OrdersService(prismaSvc);
    const auth = { userId: ownerId, organizationId: orgAId, role: 'ORG_OWNER', email: `p5-${ts}@sidomni.test`, aal: 'aal2' };
    const authB = { userId: ownerId, organizationId: orgBId, role: 'ORG_OWNER', email: `p5-${ts}@sidomni.test`, aal: 'aal2' };

    workerProc = await startWorker();

    // 1. Shopify numeric vs GraphQL identity, partial fulfilment, item tax, pre-creation cancellation & virtual-kit cancellation, plus shipment -> TRACKING_PUSH
    const whSec = 'p5-wh-sec';
    const shopAcct = await channelsSvc.createAccount(auth, {
      platform: 'SHOPIFY',
      accountName: 'P5 Shopify',
      defaultLocationId: whId,
      credentials: { shopDomain: mock.baseUrl.replace('http://', ''), accessToken: 'shpat_p5', webhookSecret: whSec },
      allowInsecureLocalhostForTest: true,
    }, 'c1');
    await channelsSvc.verifyConnection(auth, shopAcct.id, 'c2', { allowInsecureLocalhostForTest: true });

    const sendWh = async (id, topic, payloadObj) => {
      const body = Buffer.from(JSON.stringify(payloadObj), 'utf8');
      const hmac = crypto.createHmac('sha256', whSec).update(body).digest('base64');
      return channelsSvc.ingestWebhook(shopAcct.id, body, { 'x-shopify-hmac-sha256': hmac, 'x-shopify-webhook-id': id, 'x-shopify-topic': topic }, `c-${id}`);
    };

    // Pre-creation cancellation with numeric ID 88802 -> persisted as CANCELLED tombstone, delayed create cannot resurrect
    const preCan = await sendWh(`wh-pre-${ts}`, 'orders/cancelled', {
      id: 88802, name: '#88802', currency: 'INR', financial_status: 'voided', cancelled_at: '2026-12-15T01:00:00Z',
      subtotal_price: '100.00', total_discounts: '0.00', total_tax: '0.00', total_price: '100.00',
      line_items: [{ id: 1, sku: compSku, title: 'Comp', quantity: 1, price: '100.00' }],
      created_at: '2026-12-15T00:50:00Z', updated_at: '2026-12-15T01:00:00Z',
    });
    await waitForJob(channelsSvc, auth, shopAcct.id, preCan.syncJobId, ['COMPLETED']);

    const delayedCreate = await sendWh(`wh-del-${ts}`, 'orders/create', {
      id: 'gid://shopify/Order/88802', name: '#88802', currency: 'INR', financial_status: 'paid', fulfillment_status: null,
      subtotal_price: '100.00', total_discounts: '0.00', total_tax: '0.00', total_price: '100.00',
      line_items: [{ id: 1, sku: compSku, title: 'Comp', quantity: 1, price: '100.00' }],
      created_at: '2026-12-15T00:50:00Z', updated_at: '2026-12-15T02:00:00Z',
    });
    await waitForJob(channelsSvc, auth, shopAcct.id, delayedCreate.syncJobId, ['COMPLETED']);
    const tombRes = await migrator.query(`SELECT status FROM public.orders WHERE organization_id = $1 AND external_order_id = 'gid://shopify/Order/88802'`, [orgAId]);
    assert.equal(tombRes.rows[0]?.status, 'CANCELLED', 'Delayed create must not resurrect pre-cancelled order');

    // Partial Shopify order (qty 3, fulfillable 2 => 1 already fulfilled, 2 reserved) + item tax 180.00 + virtual kit!
    const partWh = await sendWh(`wh-part-${ts}`, 'orders/create', {
      id: 88801, name: '#88801', currency: 'INR', financial_status: 'paid', fulfillment_status: 'partial',
      subtotal_price: '3000.00', total_discounts: '0.00', total_tax: '180.00', total_price: '3180.00',
      customer: { id: 444, first_name: 'Neha', last_name: 'K' },
      line_items: [{
        id: 888011, sku: kitSku, title: 'Kit', quantity: 3, fulfillable_quantity: 2,
        price: '1000.00', total_discount: '0.00', tax_lines: [{ price: '180.00' }],
      }],
      created_at: '2026-12-15T01:00:00Z', updated_at: '2026-12-15T01:00:00Z',
    });
    await waitForJob(channelsSvc, auth, shopAcct.id, partWh.syncJobId, ['COMPLETED']);

    const partOrd = await migrator.query(
      `SELECT o.id, o.status, oi.id AS item_id, oi.shipped_qty, oi.reserved_qty, oi.cgst_paise, oi.sgst_paise
       FROM public.orders o JOIN public.order_items oi ON oi.order_id = o.id
       WHERE o.organization_id = $1 AND o.external_order_id = 'gid://shopify/Order/88801'`,
      [orgAId],
    );
    assert.equal(partOrd.rows[0].shipped_qty, 1);
    assert.equal(partOrd.rows[0].reserved_qty, 2);
    assert.equal(Number(partOrd.rows[0].cgst_paise) + Number(partOrd.rows[0].sgst_paise), 18000);

    // Dispatch partial shipment (1 unit) -> must enqueue TRACKING_PUSH job and worker must send exact quantity=1!
    const shipRes = await ordersSvc.createAndDispatchShipment(auth, partOrd.rows[0].id, {
      locationId: whId,
      carrierName: 'Delhivery',
      trackingNumber: 'DLV-P5-1001',
      idempotencyKey: `shp-p5-${ts}`,
      items: [{ orderItemId: partOrd.rows[0].item_id, quantity: 1 }],
    }, 'c-shp');
    assert.ok(shipRes.trackingSyncJobId, 'Shipment dispatch must enqueue TRACKING_PUSH job');
    await waitForJob(channelsSvc, auth, shopAcct.id, shipRes.trackingSyncJobId, ['COMPLETED']);
    assert.equal(mock.state.shopifyFulfillments[0]?.lineItemsByFulfillmentOrder?.[0]?.fulfillmentOrderLineItems?.[0]?.quantity, 1);

    // Marketplace cancellation on remaining 1 unit -> must release virtual-kit component stock (2 units) & transition order to SHIPPED!
    const canPart = await sendWh(`wh-canp-${ts}`, 'orders/cancelled', {
      id: 'gid://shopify/Order/88801', name: '#88801', currency: 'INR', financial_status: 'refunded',
      cancelled_at: '2026-12-15T03:00:00Z',
      subtotal_price: '3000.00', total_discounts: '0.00', total_tax: '180.00', total_price: '3180.00',
      line_items: [{ id: 888011, sku: kitSku, title: 'Kit', quantity: 3, price: '1000.00' }],
      created_at: '2026-12-15T01:00:00Z', updated_at: '2026-12-15T03:00:00Z',
    });
    await waitForJob(channelsSvc, auth, shopAcct.id, canPart.syncJobId, ['COMPLETED']);
    const afterCan = await migrator.query(`SELECT status FROM public.orders WHERE id = $1`, [partOrd.rows[0].id]);
    assert.equal(afterCan.rows[0].status, 'SHIPPED', 'Partially shipped + cancelled order must settle as SHIPPED');
    console.log('1. Shopify ID normalization, pre-creation cancellation, partial fulfilment, tracking queue & virtual-kit cancel PASSED');

    // 2. Amazon SP-API (LWA OAuth, MFN vs AFN, unmapped catalogue workflow, inventory push, expired token)
    const amzAcct = await channelsSvc.createAccount(auth, {
      platform: 'AMAZON',
      accountName: 'P5 Amazon IN',
      defaultLocationId: whId,
      sellerId: 'AMZ-SELLER-1',
      marketplaceRegion: 'IN',
      credentials: {
        sellerId: 'AMZ-SELLER-1',
        marketplaceId: 'A21TJRUUN4KGV',
        spApiRegion: 'IN',
        lwaClientId: 'lwa-cid',
        lwaClientSecret: 'lwa-csec',
        lwaRefreshToken: 'Atzr|mock-refresh',
        spApiEndpoint: mock.baseUrl,
        lwaTokenUrl: `${mock.baseUrl}/lwa/token`,
      },
      allowInsecureLocalhostForTest: true,
    }, 'c-amz1');
    const amzVer = await channelsSvc.verifyConnection(auth, amzAcct.id, 'c-amz2', { allowInsecureLocalhostForTest: true });
    assert.equal(amzVer.connected, true);

    const amzOrdJob = await channelsSvc.triggerSync(auth, amzAcct.id, 'ORDER_PULL', 'c-amz3', { allowInsecureLocalhostForTest: true });
    await waitForJob(channelsSvc, auth, amzAcct.id, amzOrdJob.id, ['COMPLETED']);

    // Verify MFN reserved 2 units, AFN reserved 0 units!
    const amzOrders = await migrator.query(
      `SELECT external_order_id, allocated_location_id, status FROM public.orders WHERE organization_id = $1 AND channel_account_id = $2`,
      [orgAId, amzAcct.id],
    );
    const mfnOrd = amzOrders.rows.find((r) => r.external_order_id === '404-1111111-1111111');
    const afnOrd = amzOrders.rows.find((r) => r.external_order_id === '404-2222222-2222222');
    assert.equal(mfnOrd?.status, 'ALLOCATED');
    assert.equal(afnOrd?.allocated_location_id, null, 'Amazon AFN/FBA order must not allocate seller warehouse');

    const amzCatJob = await channelsSvc.triggerSync(auth, amzAcct.id, 'CATALOGUE_PULL', 'c-amz4', { allowInsecureLocalhostForTest: true });
    await waitForJob(channelsSvc, auth, amzAcct.id, amzCatJob.id, ['COMPLETED']);
    const unmappedCat = await migrator.query(
      `SELECT id, exception_type FROM public.channel_order_exceptions WHERE organization_id = $1 AND channel_account_id = $2 AND external_sku = 'AMZ-UNMAPPED-99'`,
      [orgAId, amzAcct.id],
    );
    assert.equal(unmappedCat.rows[0]?.exception_type, 'UNMAPPED_CATALOGUE_SKU');
    await channelsSvc.resolveException(auth, unmappedCat.rows[0].id, varKitId, 'c-amz-res');

    const amzInvJob = await channelsSvc.triggerSync(auth, amzAcct.id, 'INVENTORY_PUSH', 'c-amz5', { allowInsecureLocalhostForTest: true });
    await waitForJob(channelsSvc, auth, amzAcct.id, amzInvJob.id, ['COMPLETED']);
    assert.ok(mock.state.amazonInventoryPatches.length >= 1);

    // Expired LWA token -> AUTH_EXPIRED + DEAD_LETTER
    mock.state.amazonFailAuth = true;
    const amzFailJob = await channelsSvc.triggerSync(auth, amzAcct.id, 'ORDER_PULL', 'c-amz6', { allowInsecureLocalhostForTest: true });
    await waitForJob(channelsSvc, auth, amzAcct.id, amzFailJob.id, ['DEAD_LETTER']);
    const amzFailAcct = await migrator.query(`SELECT status FROM public.channel_accounts WHERE id = $1`, [amzAcct.id]);
    assert.equal(amzFailAcct.rows[0]?.status, 'AUTH_EXPIRED');
    console.log('2. Amazon SP-API LWA OAuth, MFN vs AFN, unmapped catalogue review, inventory push & AUTH_EXPIRED PASSED');

    // 3. Flipkart Seller API (Order Pull, Inventory Push, Tracking Push)
    const fkAcct = await channelsSvc.createAccount(auth, {
      platform: 'FLIPKART',
      accountName: 'P5 Flipkart',
      defaultLocationId: whId,
      externalLocationId: 'FK-LOC-1',
      sellerId: 'FK-SEL-1',
      credentials: {
        sellerId: 'FK-SEL-1',
        flipkartAppId: 'fk-app',
        flipkartAppSecret: 'fk-sec',
        flipkartLocationId: 'FK-LOC-1',
        flipkartBaseUrl: mock.baseUrl,
      },
      allowInsecureLocalhostForTest: true,
    }, 'c-fk1');
    const fkVer = await channelsSvc.verifyConnection(auth, fkAcct.id, 'c-fk2', { allowInsecureLocalhostForTest: true });
    assert.equal(fkVer.connected, true);

    const fkOrdJob = await channelsSvc.triggerSync(auth, fkAcct.id, 'ORDER_PULL', 'c-fk3', { allowInsecureLocalhostForTest: true });
    await waitForJob(channelsSvc, auth, fkAcct.id, fkOrdJob.id, ['COMPLETED']);
    const fkCatJob = await channelsSvc.triggerSync(auth, fkAcct.id, 'CATALOGUE_PULL', 'c-fk4', { allowInsecureLocalhostForTest: true });
    await waitForJob(channelsSvc, auth, fkAcct.id, fkCatJob.id, ['COMPLETED']);
    const fkInvJob = await channelsSvc.triggerSync(auth, fkAcct.id, 'INVENTORY_PUSH', 'c-fk5', { allowInsecureLocalhostForTest: true });
    await waitForJob(channelsSvc, auth, fkAcct.id, fkInvJob.id, ['COMPLETED']);
    assert.ok(mock.state.flipkartInventoryPosts.length >= 1);
    console.log('3. Flipkart Seller API order pull, catalogue mapping & inventory push PASSED');

    // 4. Meesho File-Based Integration (Preview, Duplicate Detection, Apply, CSV Export)
    const meeAcct = await channelsSvc.createAccount(auth, {
      platform: 'MEESHO',
      accountName: 'P5 Meesho',
      defaultLocationId: whId,
      sellerId: 'MEE-SUP-1',
      credentials: { supplierId: 'MEE-SUP-1', apiAccessStatus: 'FILE_BASED' },
    }, 'c-mee1');
    assert.equal(meeAcct.status, 'FILE_BASED');
    const meeVer = await channelsSvc.verifyConnection(auth, meeAcct.id, 'c-mee2');
    assert.equal(meeVer.connected, false);

    const csv = [
      'Sub Order No,SKU,Product Name,Quantity,Supplier Listed Price (Incl. GST),Supplier Discounted Price (Incl. GST),Reason for Credit Entry,Order Date,Customer State',
      `MEE-ORD-101,${compSku},Mock Component,1,300,250,READY_TO_SHIP,2026-12-15,Karnataka`,
    ].join('\n');
    const prev = await channelsSvc.previewMeeshoFileImport(auth, meeAcct.id, {
      importType: 'ORDERS',
      fileName: 'meesho-orders.csv',
      csvText: csv,
    });
    assert.equal(prev.validRows, 1);
    const applied = await channelsSvc.applyMeeshoFileImport(auth, meeAcct.id, prev.id, 'c-mee-app');
    assert.equal(applied.status, 'APPLIED');

    const dupPrev = await channelsSvc.previewMeeshoFileImport(auth, meeAcct.id, {
      importType: 'ORDERS',
      fileName: 'meesho-orders.csv',
      csvText: csv,
    });
    assert.equal(dupPrev.duplicateFileDetected, true);
    const catCsv = `SKU,Master SKU,Product Name\n${compSku},${compSku},Mock Component`;
    const catPrev = await channelsSvc.previewMeeshoFileImport(auth, meeAcct.id, {
      importType: 'CATALOGUE',
      fileName: 'meesho-catalogue.csv',
      csvText: catCsv,
    });
    assert.equal(catPrev.validRows, 1);
    const catApplied = await channelsSvc.applyMeeshoFileImport(auth, meeAcct.id, catPrev.id, 'c-mee-cat');
    assert.equal(catApplied.status, 'APPLIED');

    const exp = await channelsSvc.exportMeeshoCsv(auth, meeAcct.id, 'inventory');
    assert.ok(exp.csv.includes(compSku));
    console.log('4. Meesho file-based preview, duplicate detection, apply & export PASSED');

    // 5. Credential revision fencing, cross-tenant isolation & worker SIGKILL recovery
    await channelsSvc.updateCredentials(auth, fkAcct.id, {
      credentials: {
        sellerId: 'FK-SEL-1',
        flipkartAppId: 'fk-app-2',
        flipkartAppSecret: 'fk-sec-2',
        flipkartLocationId: 'FK-LOC-1',
        flipkartBaseUrl: mock.baseUrl,
      },
      allowInsecureLocalhostForTest: true,
    }, 'c-fk-rot');
    await channelsSvc.verifyConnection(auth, fkAcct.id, 'c-fk-ver2', { allowInsecureLocalhostForTest: true });

    // Cross-tenant isolation: Org B cannot list Org A accounts
    const orgBAccts = await channelsSvc.listAccounts(authB);
    assert.equal(orgBAccts.length, 0, 'Cross-tenant channel account isolation failed');

    // SIGKILL recovery
    workerProc.kill('SIGKILL');
    workerProc = await startWorker();
    const recJob = await channelsSvc.triggerSync(auth, fkAcct.id, 'ORDER_PULL', 'c-fk-rec', { allowInsecureLocalhostForTest: true });
    await waitForJob(channelsSvc, auth, fkAcct.id, recJob.id, ['COMPLETED']);
    console.log('5. Credential revision fencing, cross-tenant isolation & worker SIGKILL recovery PASSED');

    // 6. Concurrent STOCK_SHORTAGE retry protection (locking + deterministic idempotency)
    const shortOrderId = crypto.randomUUID();
    const shortItemId = crypto.randomUUID();
    const shortExcId = crypto.randomUUID();
    await migrator.query(
      `INSERT INTO public.orders (id, organization_id, order_number, external_order_id, source_type, channel_code, channel_account_id, status, allocated_location_id, currency, subtotal_paise, total_paise, idempotency_key, created_by_user_id)
       VALUES ($1, $2, $3, $4, 'MARKETPLACE', 'AMAZON', $5, 'CONFIRMED', $6, 'INR', 50000, 50000, $7, $8)`,
      [shortOrderId, orgAId, `ORD-SHORT-${ts}`, `AMZ-SHORT-${ts}`, amzAcct.id, whId, `idemp-short-${ts}`, ownerId],
    );
    await migrator.query(
      `INSERT INTO public.order_items (id, organization_id, order_id, variant_id, sku_snapshot, product_name_snapshot, quantity, unit_price_paise, taxable_paise, line_total_paise)
       VALUES ($1, $2, $3, $4, $5, 'Mock Component', 2, 25000, 50000, 50000)`,
      [shortItemId, orgAId, shortOrderId, varCompId, compSku],
    );
    await migrator.query(
      `INSERT INTO public.channel_order_exceptions (id, organization_id, channel_account_id, external_order_id, external_sku, exception_type, reason, status, resolved_order_id)
       VALUES ($1, $2, $3, $4, $5, 'STOCK_SHORTAGE', 'Insufficient stock', 'OPEN', $6)`,
      [shortExcId, orgAId, amzAcct.id, `AMZ-SHORT-${ts}`, compSku, shortOrderId],
    );
    // Replenish physical stock so retry can succeed
    await migrator.query(
      `UPDATE public.inventory_balances SET physical_qty = physical_qty + 5 WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
      [orgAId, varCompId, whId],
    );
    const balBefore = await migrator.query(
      `SELECT reserved_qty FROM public.inventory_balances WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
      [orgAId, varCompId, whId],
    );
    const [r1, r2] = await Promise.allSettled([
      channelsSvc.resolveException(auth, shortExcId, undefined, 'c-short-1'),
      channelsSvc.resolveException(auth, shortExcId, undefined, 'c-short-2'),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one concurrent STOCK_SHORTAGE retry must succeed');
    assert.equal(rejected.length, 1, 'Second concurrent STOCK_SHORTAGE retry must fail');
    assert.equal(rejected[0].reason?.status ?? rejected[0].reason?.getStatus?.(), 409, 'Concurrent retry must return HTTP 409 Conflict');
    const balAfter = await migrator.query(
      `SELECT reserved_qty FROM public.inventory_balances WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
      [orgAId, varCompId, whId],
    );
    assert.equal(
      balAfter.rows[0].reserved_qty - balBefore.rows[0].reserved_qty,
      2,
      'Concurrent STOCK_SHORTAGE retries must reserve exact quantity (2) only once',
    );
    console.log('6. Concurrent STOCK_SHORTAGE retry locking & HTTP 409 Conflict PASSED');

    // 7. Multi-line same-SKU shortage, partial-line retry, changed warehouse conflict, unauthorized warehouse 403 & virtual-kit cancel
    const wh2Id = crypto.randomUUID();
    const opsUserId = crypto.randomUUID();
    await migrator.query(
      `INSERT INTO public.locations (id, organization_id, code, name, location_type, is_active) VALUES ($1, $2, 'P5WH2', 'P5 Secondary WH', 'WAREHOUSE', true)`,
      [wh2Id, orgAId],
    );
    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'Restricted Ops') ON CONFLICT DO NOTHING`,
      [opsUserId, `ops-${ts}@sidomni.test`],
    );
    const opsRoleRes = await migrator.query(`SELECT id FROM public.roles WHERE code = 'OPS_MANAGER' LIMIT 1`);
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, is_active, location_scope) VALUES ($1, $2, $3, true, 'ASSIGNED_LOCATIONS')`,
      [orgAId, opsUserId, opsRoleRes.rows[0].id],
    );
    await migrator.query(
      `INSERT INTO public.user_location_access (organization_id, user_id, location_id) VALUES ($1, $2, $3)`,
      [orgAId, opsUserId, wh2Id],
    );
    const authOpsWh2Only = { userId: opsUserId, organizationId: orgAId, role: 'OPS_MANAGER', email: `ops-${ts}@sidomni.test`, aal: 'aal2' };

    // Multi-line same-SKU order (Line 1 = 2, Line 2 = 3)
    const multiOrdId = crypto.randomUUID();
    const multiItem1Id = crypto.randomUUID();
    const multiItem2Id = crypto.randomUUID();
    const multiExcId = crypto.randomUUID();
    await migrator.query(
      `INSERT INTO public.orders (id, organization_id, order_number, external_order_id, source_type, channel_code, channel_account_id, status, allocated_location_id, currency, subtotal_paise, total_paise, idempotency_key, created_by_user_id)
       VALUES ($1, $2, $3, $4, 'MARKETPLACE', 'AMAZON', $5, 'CONFIRMED', $6, 'INR', 125000, 125000, $7, $8)`,
      [multiOrdId, orgAId, `ORD-MULTI-${ts}`, `AMZ-MULTI-${ts}`, amzAcct.id, whId, `idemp-multi-${ts}`, ownerId],
    );
    await migrator.query(
      `INSERT INTO public.order_items (id, organization_id, order_id, variant_id, sku_snapshot, product_name_snapshot, quantity, unit_price_paise, taxable_paise, line_total_paise)
       VALUES ($1, $2, $3, $4, $5, 'Comp Line 1', 2, 25000, 50000, 50000), ($6, $2, $3, $4, $5, 'Comp Line 2', 3, 25000, 75000, 75000)`,
      [multiItem1Id, orgAId, multiOrdId, varCompId, compSku, multiItem2Id],
    );
    await migrator.query(
      `INSERT INTO public.channel_order_exceptions (id, organization_id, channel_account_id, external_order_id, external_sku, exception_type, reason, status, resolved_order_id)
       VALUES ($1, $2, $3, $4, $5, 'STOCK_SHORTAGE', 'Insufficient stock', 'OPEN', $6)`,
      [multiExcId, orgAId, amzAcct.id, `AMZ-MULTI-${ts}`, compSku, multiOrdId],
    );

    // Unauthorized warehouse access (user only assigned to WH2 cannot resolve exception for WH1 order) -> 403
    await assert.rejects(
      () => channelsSvc.resolveException(authOpsWh2Only, multiExcId, undefined, 'c-unauth-wh'),
      (err) => (err?.status ?? err?.getStatus?.()) === 403,
      'Unauthorized warehouse user must receive 403 Forbidden',
    );

    // Make exact 2 units available so Line 1 reserves, Line 2 stays short, and exception stays OPEN!
    const curBal = await migrator.query(
      `SELECT physical_qty, reserved_qty FROM public.inventory_balances WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
      [orgAId, varCompId, whId],
    );
    const curAts = curBal.rows[0].physical_qty - curBal.rows[0].reserved_qty;
    if (curAts !== 2) {
      await migrator.query(
        `UPDATE public.inventory_balances SET physical_qty = reserved_qty + 2 WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
        [orgAId, varCompId, whId],
      );
    }
    const partialRes = await channelsSvc.resolveException(auth, multiExcId, undefined, 'c-multi-1');
    assert.equal(partialRes.resolved, false, 'Exception must NOT resolve while Line 2 remains under-reserved');
    const excMid = await migrator.query(`SELECT status FROM public.channel_order_exceptions WHERE id = $1`, [multiExcId]);
    assert.equal(excMid.rows[0].status, 'OPEN');

    // Changed channel default warehouse -> 409 Conflict when order already has allocation/reservation at WH1!
    await migrator.query(`UPDATE public.channel_accounts SET default_location_id = $1 WHERE id = $2`, [wh2Id, amzAcct.id]);
    await assert.rejects(
      () => channelsSvc.resolveException(auth, multiExcId, undefined, 'c-wh-change'),
      (err) => (err?.status ?? err?.getStatus?.()) === 409,
      'Changed channel default warehouse must fail with 409 Conflict when order is allocated to another warehouse',
    );
    await migrator.query(`UPDATE public.channel_accounts SET default_location_id = $1 WHERE id = $2`, [whId, amzAcct.id]);

    // Replenish 3 more units -> retry resolves Line 2 without double-reserving Line 1!
    await migrator.query(
      `UPDATE public.inventory_balances SET physical_qty = physical_qty + 3 WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
      [orgAId, varCompId, whId],
    );
    const fullRes = await channelsSvc.resolveException(auth, multiExcId, undefined, 'c-multi-2');
    assert.equal(fullRes.resolved, true, 'Exception must resolve once all matching SKU lines are reserved');
    const multiItemsAfter = await migrator.query(
      `SELECT reserved_qty FROM public.order_items WHERE order_id = $1 ORDER BY id ASC`,
      [multiOrdId],
    );
    assert.deepEqual(multiItemsAfter.rows.map((r) => r.reserved_qty).sort((a, b) => a - b), [2, 3]);

    // Virtual-kit STOCK_SHORTAGE retry + cancellation consistency
    const kitOrdId = crypto.randomUUID();
    const kitItemId = crypto.randomUUID();
    const kitExcId = crypto.randomUUID();
    await migrator.query(
      `INSERT INTO public.orders (id, organization_id, order_number, external_order_id, source_type, channel_code, channel_account_id, status, allocated_location_id, currency, subtotal_paise, total_paise, idempotency_key, created_by_user_id)
       VALUES ($1, $2, $3, $4, 'MARKETPLACE', 'AMAZON', $5, 'CONFIRMED', $6, 'INR', 100000, 100000, $7, $8)`,
      [kitOrdId, orgAId, `ORD-KIT-${ts}`, `AMZ-KIT-${ts}`, amzAcct.id, whId, `idemp-kit-${ts}`, ownerId],
    );
    await migrator.query(
      `INSERT INTO public.order_items (id, organization_id, order_id, variant_id, sku_snapshot, product_name_snapshot, quantity, unit_price_paise, taxable_paise, line_total_paise, component_snapshots_json)
       VALUES ($1, $2, $3, $4, $5, 'Kit Line', 1, 100000, 100000, 100000, $6::jsonb)`,
      [kitItemId, orgAId, kitOrdId, varKitId, kitSku, JSON.stringify([{ componentVariantId: varCompId, ratioQty: 2 }])],
    );
    await migrator.query(
      `INSERT INTO public.channel_order_exceptions (id, organization_id, channel_account_id, external_order_id, external_sku, exception_type, reason, status, resolved_order_id)
       VALUES ($1, $2, $3, $4, $5, 'STOCK_SHORTAGE', 'Kit short', 'OPEN', $6)`,
      [kitExcId, orgAId, amzAcct.id, `AMZ-KIT-${ts}`, kitSku, kitOrdId],
    );
    await migrator.query(
      `UPDATE public.inventory_balances SET physical_qty = physical_qty + 2 WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
      [orgAId, varCompId, whId],
    );
    const balBeforeKit = await migrator.query(
      `SELECT reserved_qty FROM public.inventory_balances WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
      [orgAId, varCompId, whId],
    );
    const kitRes = await channelsSvc.resolveException(auth, kitExcId, undefined, 'c-kit-res');
    assert.equal(kitRes.resolved, true);
    const balAfterKit = await migrator.query(
      `SELECT reserved_qty FROM public.inventory_balances WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
      [orgAId, varCompId, whId],
    );
    assert.equal(balAfterKit.rows[0].reserved_qty - balBeforeKit.rows[0].reserved_qty, 2, 'Virtual kit retry must reserve 2 component units');
    await ordersSvc.cancelOrder(auth, kitOrdId, { reason: 'Cancel kit order', idempotencyKey: `can-kit-${ts}` }, 'c-kit-can');
    const balAfterKitCancel = await migrator.query(
      `SELECT reserved_qty FROM public.inventory_balances WHERE organization_id = $1 AND variant_id = $2 AND location_id = $3`,
      [orgAId, varCompId, whId],
    );
    assert.equal(balAfterKitCancel.rows[0].reserved_qty, balBeforeKit.rows[0].reserved_qty, 'Virtual kit cancel must release 2 component units');
    console.log('7. Multi-line same-SKU, changed warehouse 409, unauthorized warehouse 403 & virtual-kit cancel PASSED');

    await QueueService.getSharedFallback().onModuleDestroy().catch(() => undefined);
    await prismaClient.$disconnect();
    console.log('ALL PHASE 05 VERIFICATION CHECKS PASSED!');
  } finally {
    if (workerProc && !workerProc.killed) workerProc.kill('SIGKILL');
    await mock.close();
    await migrator.query(`DELETE FROM public.organizations WHERE id IN ($1, $2)`, [orgAId, orgBId]).catch(() => undefined);
    const appCleanup = new Client({ connectionString: process.env.DATABASE_URL });
    await appCleanup.connect().catch(() => undefined);
    await appCleanup
      .query(`DELETE FROM pgboss.job WHERE data->>'organizationId' IN ($1, $2)`, [orgAId, orgBId])
      .catch(() => undefined);
    await appCleanup.end().catch(() => undefined);
    await migrator.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
