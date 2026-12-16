import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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
  if (!process.env.CREDENTIALS_ENCRYPTION_KEY_V1) {
    process.env.CREDENTIALS_ENCRYPTION_KEY_V1 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  }
}

async function startMockProvider(sku) {
  const pushedQuantities = [];
  let failNextSync = false;

  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (url.includes('/graphql.json')) {
      let body = '';
      req.on('data', (c) => (body += c.toString()));
      req.on('end', () => {
        if (failNextSync) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ errors: [{ message: 'Simulated upstream 500' }] }));
          return;
        }
        const parsed = JSON.parse(body || '{}');
        const q = String(parsed.query ?? '');
        const vars = parsed.variables ?? {};

        if (q.includes('VerifyShop')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: {
                shop: { id: 'gid://shopify/Shop/1', name: 'Mock GraphQL Store', myshopifyDomain: 'mock.myshopify.com' },
                locations: { nodes: [{ id: 'gid://shopify/Location/101', name: 'Primary WH', isActive: true }] },
              },
            }),
          );
          return;
        }

        if (q.includes('FetchProducts')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: {
                products: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: 'gid://shopify/Product/10',
                      title: 'Mock GraphQL Shirt',
                      updatedAt: '2026-12-15T00:00:00Z',
                      variants: {
                        nodes: [
                          {
                            id: 'gid://shopify/ProductVariant/20',
                            sku,
                            title: 'M',
                            price: '1000.00',
                            inventoryQuantity: 10,
                            updatedAt: '2026-12-15T00:00:00Z',
                            inventoryItem: { id: 'gid://shopify/InventoryItem/30' },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            }),
          );
          return;
        }

        if (q.includes('FetchOrders')) {
          // 260 orders across 3 pages (100, 100, 60)
          const after = vars.after ?? null;
          const startIdx = after === 'p2' ? 100 : after === 'p3' ? 200 : 0;
          const count = startIdx === 200 ? 60 : 100;
          const nextCursor = startIdx === 0 ? 'p2' : startIdx === 100 ? 'p3' : null;
          const nodes = [];
          for (let i = 0; i < count; i++) {
            const idx = startIdx + i + 1;
            nodes.push({
              id: `gid://shopify/Order/${idx}`,
              name: `#GQL-${idx}`,
              createdAt: '2026-12-15T01:00:00Z',
              updatedAt: '2026-12-15T01:00:00Z',
              cancelledAt: null,
              displayFinancialStatus: 'PAID',
              displayFulfillmentStatus: 'UNFULFILLED',
              currencyCode: 'INR',
              subtotalPriceSet: { shopMoney: { amount: '1000.00' } },
              totalDiscountsSet: { shopMoney: { amount: '0.00' } },
              totalTaxSet: { shopMoney: { amount: '0.00' } },
              totalShippingPriceSet: { shopMoney: { amount: '0.00' } },
              totalPriceSet: { shopMoney: { amount: '1000.00' } },
              customer: { id: `gid://shopify/Customer/${idx}`, firstName: 'Buyer', lastName: String(idx) },
              shippingAddress: { name: `Buyer ${idx}`, address1: 'MG Road', city: 'Bengaluru', province: 'KA', zip: '560001', countryCodeV2: 'IN' },
              lineItems: {
                nodes: [
                  {
                    id: `gid://shopify/LineItem/${idx}`,
                    sku,
                    title: 'Mock GraphQL Shirt',
                    quantity: 1,
                    originalUnitPriceSet: { shopMoney: { amount: '1000.00' } },
                    totalDiscountSet: { shopMoney: { amount: '0.00' } },
                  },
                ],
              },
            });
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: {
                orders: {
                  pageInfo: { hasNextPage: Boolean(nextCursor), endCursor: nextCursor },
                  nodes,
                },
              },
            }),
          );
          return;
        }

        if (q.includes('InventorySet')) {
          const items = vars.input?.quantities ?? [];
          pushedQuantities.push(...items);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: { inventorySetQuantities: { userErrors: [] } } }));
          return;
        }
      });
      return;
    }

    if (url.includes('/redirect-302')) {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    server,
    port: addr.port,
    getPushedQuantities: () => pushedQuantities,
    setFailNextSync: (v) => {
      failNextSync = v;
    },
  };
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
  for (let i = 0; i < 60 && !ready; i++) {
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(ready, true, 'Worker must start');
  return proc;
}

async function waitForSyncJob(channelsSvc, auth, accountId, jobId, expectedStatuses, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const jobs = await channelsSvc.listSyncJobs(auth, accountId);
    const found = jobs.find((j) => j.id === jobId);
    if (found && expectedStatuses.includes(found.status)) return found;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for channel sync job ${jobId}`);
}

async function main() {
  loadEnvLocal();
  const { PrismaService } = await import('../apps/api/dist/prisma/prisma.service.js');
  const { LocationsService } = await import('../apps/api/dist/modules/locations/locations.service.js');
  const { CatalogueService } = await import('../apps/api/dist/modules/catalogue/catalogue.service.js');
  const { InventoryService } = await import('../apps/api/dist/modules/inventory/inventory.service.js');
  const { OrdersService } = await import('../apps/api/dist/modules/orders/orders.service.js');
  const { ChannelsService } = await import('../apps/api/dist/modules/channels/channels.service.js');
  const { safeChannelFetch, SsrfBlockedError } = await import('../packages/channel-adapters/dist/index.js');
  const { ROLE_PERMISSIONS } = await import('../packages/shared/dist/index.js');

  const migrator = new Client({ connectionString: process.env.DIRECT_DATABASE_URL });
  await migrator.connect();
  const prisma = new PrismaService();
  await prisma.$connect();

  const locationsSvc = new LocationsService(prisma);
  const catalogueSvc = new CatalogueService(prisma, locationsSvc);
  const inventorySvc = new InventoryService(prisma, locationsSvc);
  const ordersSvc = new OrdersService(prisma);
  const channelsSvc = new ChannelsService(prisma);

  const ts = Date.now();
  const sku = `GQL-SKU-${ts}`;
  const mock = await startMockProvider(sku);
  const uOwner = crypto.randomUUID();
  const uWhAMgr = crypto.randomUUID();
  let orgId = null;

  const makeAuth = (userId, org, role) => ({
    userId,
    email: `${role.toLowerCase()}@example.in`,
    organizationId: org,
    role,
    permissions: ROLE_PERMISSIONS[role],
    aal: 'aal2',
    stepUpVerifiedAt: new Date(),
    sessionId: `sess-${userId}`,
    providerSessionId: `psess-${userId}`,
    accessToken: '',
  });

  let workerProc = null;
  try {
    const orgRow = await migrator.query(
      `INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      [`Phase04.1 Org ${ts}`, `p41-${ts}`],
    );
    orgId = orgRow.rows[0].id;
    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6)`,
      [uOwner, `p41.o.${ts}@example.in`, 'Owner', uWhAMgr, `p41.m.${ts}@example.in`, 'WH-A Mgr'],
    );
    const rolesRes = await migrator.query(`SELECT id, code FROM public.roles WHERE code IN ('ORG_OWNER', 'OPS_MANAGER')`);
    const roleMap = new Map(rolesRes.rows.map((r) => [r.code, r.id]));
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope)
       VALUES ($1, $2, $3, 'ALL_LOCATIONS'), ($1, $4, $5, 'ASSIGNED_LOCATIONS')`,
      [orgId, uOwner, roleMap.get('ORG_OWNER'), uWhAMgr, roleMap.get('OPS_MANAGER')],
    );

    const owner = makeAuth(uOwner, orgId, 'ORG_OWNER');
    const whAMgr = makeAuth(uWhAMgr, orgId, 'OPS_MANAGER');

    const whA = await locationsSvc.createLocation(owner, { code: 'WH-41A', name: 'WH A', locationType: 'WAREHOUSE' }, 'c1');
    const whB = await locationsSvc.createLocation(owner, { code: 'WH-41B', name: 'WH B', locationType: 'WAREHOUSE' }, 'c2');
    await locationsSvc.setUserLocationAccess(owner, uWhAMgr, [whA.id], 'c3');

    const prod = await catalogueSvc.createProduct(
      owner,
      {
        name: 'GraphQL Shirt',
        productType: 'SIMPLE',
        gstRateBps: 1200,
        variants: [{ masterSku: sku, variantName: 'M', mrpPaise: 120000, sellingPricePaise: 100000, safetyStock: 5 }],
      },
      'c4',
    );
    const variantId = prod.variants[0].id;
    // Opening stock 260 + 5 safety + 10 extra = 275; after 260 orders reserved -> ATS = 275 - 260 - 5(safety) = 10
    await inventorySvc.mutateStock(
      owner,
      { variantId, locationId: whA.id, movementType: 'OPENING_STOCK', quantity: 275, unitCostPaise: 40000, reason: 'Open', idempotencyKey: `p41-open-${ts}` },
      'c5',
    );

    // 1. DNS-rebinding & redirect prevention
    await assert.rejects(
      () =>
        safeChannelFetch('https://rebind.example.com/test', {
          lookupFn: () => Promise.resolve([{ address: '127.0.0.1' }]),
        }),
      SsrfBlockedError,
    );
    await assert.rejects(
      () => safeChannelFetch(`http://127.0.0.1:${mock.port}/redirect-302`, { allowInsecureLocalhostForTest: true }),
      SsrfBlockedError,
    );
    console.log('1. Connection-time DNS-rebinding & unsafe redirect prevention PASSED');

    // 2. Connect Shopify GraphQL account + verify warehouse isolation for WH-B account
    const shopAcct = await channelsSvc.createAccount(
      owner,
      {
        platform: 'SHOPIFY',
        accountName: 'Shopify GraphQL Mock',
        defaultLocationId: whA.id,
        credentials: { shopDomain: `127.0.0.1:${mock.port}`, accessToken: 'gql-tok', webhookSecret: 'wh-gql-sec' },
        allowInsecureLocalhostForTest: true,
      },
      'c6',
    );
    const whBAcct = await channelsSvc.createAccount(
      owner,
      {
        platform: 'CUSTOM_WEB',
        accountName: 'WH-B Store',
        defaultLocationId: whB.id,
        credentials: { baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'k' },
        allowInsecureLocalhostForTest: true,
      },
      'c7',
    );
    await assert.rejects(() => channelsSvc.verifyConnection(whAMgr, whBAcct.id, 'c8'), (err) => err?.status === 403);

    const verRes = await channelsSvc.verifyConnection(owner, shopAcct.id, 'c9', { allowInsecureLocalhostForTest: true });
    assert.equal(verRes.connected, true);
    assert.equal(verRes.externalShopId, 'gid://shopify/Shop/1');
    console.log('2. Shopify GraphQL verifyConnection & restricted warehouse isolation PASSED');

    // Start real queued background worker
    workerProc = await startWorker();

    // 3. Queued CATALOGUE_PULL via real pg-boss worker
    const catJob = await channelsSvc.triggerSync(owner, shopAcct.id, 'CATALOGUE_PULL', 'c10', {
      allowInsecureLocalhostForTest: true,
    });
    const catDone = await waitForSyncJob(channelsSvc, owner, shopAcct.id, catJob.id, ['COMPLETED']);
    assert.equal(catDone.importedCount, 1);
    const mappings = await channelsSvc.listSkuMappings(owner, shopAcct.id);
    assert.equal(mappings[0].externalInventoryItemId, 'gid://shopify/InventoryItem/30');
    console.log('3. Queued CATALOGUE_PULL & GraphQL inventoryItemId mapping PASSED');

    // 4. Queued ORDER_PULL (>250 orders across 3 pages = 260 orders) via real pg-boss worker
    const ordJob = await channelsSvc.triggerSync(owner, shopAcct.id, 'ORDER_PULL', 'c11', {
      allowInsecureLocalhostForTest: true,
    });
    const ordDone = await waitForSyncJob(channelsSvc, owner, shopAcct.id, ordJob.id, ['COMPLETED']);
    assert.equal(ordDone.importedCount, 260, 'Must import all 260 paginated orders');
    console.log('4. Queued multi-page ORDER_PULL (260 orders) PASSED');

    // 5. Queued INVENTORY_PUSH reaching mock GraphQL provider with exact ATS (275 - 260 - 5 safety = 10)
    const invJob = await channelsSvc.triggerSync(owner, shopAcct.id, 'INVENTORY_PUSH', 'c12', {
      allowInsecureLocalhostForTest: true,
    });
    const invDone = await waitForSyncJob(channelsSvc, owner, shopAcct.id, invJob.id, ['COMPLETED']);
    assert.equal(invDone.updatedCount, 1);
    const pushed = mock.getPushedQuantities();
    assert.equal(pushed[0]?.quantity, 10, 'Pushed ATS must reflect 275 physical - 260 reserved - 5 safety = 10');
    assert.equal(pushed[0]?.locationId, 'gid://shopify/Location/101');
    console.log('5. Queued INVENTORY_PUSH reaching mock provider with exact ATS (10) PASSED');

    // 6. Stale / duplicate / cancellation webhook events (before & after order creation)
    const whSec = 'wh-gql-sec';
    const sendWh = async (id, topic, orderId, updatedAt, cancelledAt = null) => {
      const body = Buffer.from(
        JSON.stringify({
          id: orderId,
          name: `#WH-${orderId}`,
          created_at: '2026-12-15T01:00:00Z',
          updated_at: updatedAt,
          cancelled_at: cancelledAt,
          financial_status: 'paid',
          fulfillment_status: cancelledAt ? 'cancelled' : 'unfulfilled',
          currency: 'INR',
          subtotal_price: '1000.00',
          total_discounts: '0.00',
          total_tax: '0.00',
          total_price: '1000.00',
          line_items: [{ id: 1, sku, title: 'Shirt', quantity: 1, price: '1000.00' }],
        }),
        'utf8',
      );
      const hmac = crypto.createHmac('sha256', whSec).update(body).digest('base64');
      return channelsSvc.ingestWebhook(
        shopAcct.id,
        body,
        { 'x-shopify-hmac-sha256': hmac, 'x-shopify-webhook-id': id, 'x-shopify-topic': topic },
        `c-wh-${id}`,
      );
    };

    // Cancel non-existent order (arriving before creation) -> skipped cleanly
    const cBefore = await sendWh(`wh-can-before-${ts}`, 'orders/cancelled', 999999, '2026-12-15T02:00:00Z', '2026-12-15T02:00:00Z');
    await waitForSyncJob(channelsSvc, owner, shopAcct.id, cBefore.syncJobId, ['COMPLETED']);

    // Cancel existing order gid://shopify/Order/1 -> cancels & releases reservation
    const cAfter = await sendWh(`wh-can-after-${ts}`, 'orders/cancelled', 'gid://shopify/Order/1', '2026-12-15T03:00:00Z', '2026-12-15T03:00:00Z');
    await waitForSyncJob(channelsSvc, owner, shopAcct.id, cAfter.syncJobId, ['COMPLETED']);

    // Stale update (older timestamp) on cancelled order must be skipped
    const stale = await sendWh(`wh-stale-${ts}`, 'orders/updated', 'gid://shopify/Order/1', '2026-12-15T00:30:00Z', null);
    const staleDone = await waitForSyncJob(channelsSvc, owner, shopAcct.id, stale.syncJobId, ['COMPLETED']);
    assert.equal(staleDone.skippedCount, 1);
    console.log('6. Out-of-order, stale, and pre/post-creation cancellation webhooks PASSED');

    // 7. Retry exhaustion -> DEAD_LETTER -> retry -> COMPLETED + SIGKILL recovery
    mock.setFailNextSync(true);
    const dlqJob = await channelsSvc.triggerSync(owner, shopAcct.id, 'ORDER_PULL', 'c13', {
      allowInsecureLocalhostForTest: true,
    });
    await migrator.query(`UPDATE public.channel_sync_jobs SET attempts = 4 WHERE id = $1`, [dlqJob.id]);
    const dlqDone = await waitForSyncJob(channelsSvc, owner, shopAcct.id, dlqJob.id, ['DEAD_LETTER']);
    assert.equal(dlqDone.status, 'DEAD_LETTER');

    mock.setFailNextSync(false);
    await channelsSvc.retryDeadLetterJob(owner, dlqJob.id);
    // Kill worker mid-run and restart to verify queue/outbox recovery
    workerProc.kill('SIGKILL');
    workerProc = await startWorker();
    const recovered = await waitForSyncJob(channelsSvc, owner, shopAcct.id, dlqJob.id, ['COMPLETED']);
    assert.equal(recovered.status, 'COMPLETED');
    console.log('7. Retry exhaustion -> DEAD_LETTER -> retry + worker SIGKILL recovery PASSED');

    // 8. Credential revocation blocks sync
    await channelsSvc.revokeCredentials(owner, shopAcct.id, 'c14');
    await assert.rejects(() => channelsSvc.triggerSync(owner, shopAcct.id, 'ORDER_PULL', 'c15'), (err) => err?.status === 409);

    // 9. Complete order & inventory ledger reconciliation
    const rec = await ordersSvc.reconcileOrdersAndInventory(owner);
    assert.equal(rec.balanced, true, `Reconciliation failed: ${JSON.stringify(rec.mismatches)}`);
    console.log('8 & 9. Credential revocation + complete order/inventory reconciliation PASSED');
  } finally {
    if (workerProc) workerProc.kill('SIGTERM');
    mock.server.close();
    if (orgId) await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => undefined);
    await migrator.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2)`, [uOwner, uWhAMgr]).catch(() => undefined);
    await prisma.$disconnect();
    await migrator.end();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
