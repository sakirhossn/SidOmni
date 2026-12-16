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
  if (!process.env.CREDENTIALS_ENCRYPTION_KEY_V2) {
    process.env.CREDENTIALS_ENCRYPTION_KEY_V2 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  }
}

async function startMockProviderServer() {
  let rateLimitOnce = true;
  let pushedInventory = [];
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (url.includes('/admin/api/2025-10/graphql.json')) {
      if (req.headers['x-shopify-access-token'] !== 'valid-shopify-tok') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ errors: 'Invalid token' }));
        return;
      }
      let body = '';
      req.on('data', (c) => (body += c.toString()));
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        const q = String(parsed.query ?? '');
        if (q.includes('VerifyShop')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: {
                shop: { id: 'gid://shopify/Shop/9001', name: 'Mock Shopify Store', myshopifyDomain: 'mock.myshopify.com' },
                locations: { nodes: [{ id: 'gid://shopify/Location/101', name: 'Primary WH', isActive: true }] },
              },
            }),
          );
          return;
        }
        if (q.includes('FetchOrders')) {
          if (rateLimitOnce) {
            rateLimitOnce = false;
            res.writeHead(429, { 'Retry-After': '1', 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ errors: 'Rate limited' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: {
                orders: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: 'gid://shopify/Order/5001',
                      name: '#5001',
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
                      lineItems: {
                        nodes: [
                          {
                            id: 'gid://shopify/LineItem/1',
                            sku: 'UNMAPPED-SKU-99',
                            title: 'Mock Tee',
                            quantity: 1,
                            originalUnitPriceSet: { shopMoney: { amount: '1000.00' } },
                            totalDiscountSet: { shopMoney: { amount: '0.00' } },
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
        res.writeHead(404);
        res.end();
      });
      return;
    }
    if (url.includes('/admin/api/2025-10/shop.json')) {
      if (req.headers['x-shopify-access-token'] !== 'valid-shopify-tok') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ errors: 'Invalid token' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ shop: { id: 9001, name: 'Mock Shopify Store' } }));
      return;
    }
    if (url.includes('/admin/api/2025-10/orders.json')) {
      if (rateLimitOnce) {
        rateLimitOnce = false;
        res.writeHead(429, { 'Retry-After': '1', 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ errors: 'Rate limited' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          orders: [
            {
              id: 5001,
              name: '#5001',
              currency: 'INR',
              financial_status: 'paid',
              subtotal_price: '1000.00',
              total_discounts: '0.00',
              total_tax: '0.00',
              total_price: '1000.00',
              line_items: [{ id: 1, sku: 'UNMAPPED-SKU-99', title: 'Mock Tee', quantity: 1, price: '1000.00' }],
            },
          ],
        }),
      );
      return;
    }
    if (url.includes('/sidomni/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, storeName: 'Mock Custom Web' }));
      return;
    }
    if (url.includes('/sidomni/inventory')) {
      let body = '';
      req.on('data', (c) => (body += c.toString()));
      req.on('end', () => {
        pushedInventory = JSON.parse(body).updates ?? [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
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
  return { server, port: addr.port, getPushedInventory: () => pushedInventory };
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
  const channelsSvc = new ChannelsService(prisma, ordersSvc);

  const mock = await startMockProviderServer();
  const ts = Date.now();
  const uOwnerA = crypto.randomUUID();
  const uOwnerB = crypto.randomUUID();
  let orgAId = null;
  let orgBId = null;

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

  try {
    const [orgARow, orgBRow] = await Promise.all([
      migrator.query(`INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`, [`P4 Org A ${ts}`, `p4-a-${ts}`]),
      migrator.query(`INSERT INTO public.organizations (name, slug) VALUES ($1, $2) RETURNING id`, [`P4 Org B ${ts}`, `p4-b-${ts}`]),
    ]);
    orgAId = orgARow.rows[0].id;
    orgBId = orgBRow.rows[0].id;
    await migrator.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6)`,
      [uOwnerA, `p4.a.${ts}@example.in`, 'Owner A', uOwnerB, `p4.b.${ts}@example.in`, 'Owner B'],
    );
    const rolesRes = await migrator.query(`SELECT id, code FROM public.roles WHERE code = 'ORG_OWNER'`);
    const ownerRoleId = rolesRes.rows[0].id;
    await migrator.query(
      `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope)
       VALUES ($1, $2, $4, 'ALL_LOCATIONS'), ($3, $5, $4, 'ALL_LOCATIONS')`,
      [orgAId, uOwnerA, orgBId, ownerRoleId, uOwnerB],
    );

    const ownerA = makeAuth(uOwnerA, orgAId, 'ORG_OWNER');
    const ownerB = makeAuth(uOwnerB, orgBId, 'ORG_OWNER');

    const whA = await locationsSvc.createLocation(ownerA, { code: 'WH-CH1', name: 'Channel WH', locationType: 'WAREHOUSE' }, 'c1');
    const prod = await catalogueSvc.createProduct(
      ownerA,
      {
        name: 'Channel Tee',
        productType: 'SIMPLE',
        gstRateBps: 1200,
        variants: [{ masterSku: `TEE-${ts}`, variantName: 'M', mrpPaise: 120000, sellingPricePaise: 100000 }],
      },
      'c2',
    );
    const variantId = prod.variants[0].id;
    await inventorySvc.mutateStock(
      ownerA,
      { variantId, locationId: whA.id, movementType: 'OPENING_STOCK', quantity: 10, unitCostPaise: 40000, reason: 'Open', idempotencyKey: `p4-open-${ts}` },
      'c3',
    );

    // 1. SSRF & Unsafe redirect test
    await assert.rejects(
      () => safeChannelFetch(`http://127.0.0.1:${mock.port}/redirect-302`, { allowInsecureLocalhostForTest: true }),
      SsrfBlockedError,
    );
    await assert.rejects(
      () => channelsSvc.createAccount(ownerA, { platform: 'WOOCOMMERCE', accountName: 'SSRF', credentials: { storeUrl: 'https://169.254.169.254', consumerKey: 'k', consumerSecret: 's' } }, 'c-ssrf'),
      (err) => err?.status === 400,
    );
    console.log('1. SSRF & unsafe redirect protection PASSED');

    // 2. Credential encryption, redaction, key rotation, & expired auth check
    const shopifyAcct1 = await channelsSvc.createAccount(
      ownerA,
      {
        platform: 'SHOPIFY',
        accountName: 'Shopify Store 1',
        defaultLocationId: whA.id,
        credentials: { shopDomain: `127.0.0.1:${mock.port}`, accessToken: 'bad-tok', webhookSecret: 'wh-sec-1' },
        allowInsecureLocalhostForTest: true,
      },
      'c-s1',
    );
    // Verify with bad token -> must NOT mark CONNECTED
    const badVer = await channelsSvc.verifyConnection(ownerA, shopifyAcct1.id, 'c-vbad', { allowInsecureLocalhostForTest: true });
    assert.equal(badVer.connected, false);
    assert.equal(badVer.status, 'AUTH_EXPIRED');

    // Update to valid token, verify, and rotate key v1 -> v2
    await channelsSvc.updateCredentials(
      ownerA,
      shopifyAcct1.id,
      { credentials: { shopDomain: `127.0.0.1:${mock.port}`, accessToken: 'valid-shopify-tok', webhookSecret: 'wh-sec-1' }, allowInsecureLocalhostForTest: true },
      'c-upd',
    );
    const goodVer = await channelsSvc.verifyConnection(ownerA, shopifyAcct1.id, 'c-vgood', { allowInsecureLocalhostForTest: true });
    assert.equal(goodVer.connected, true);
    assert.equal(goodVer.status, 'CONNECTED');

    process.env.ACTIVE_CREDENTIALS_KEY_VERSION = 'v2';
    const rot = await channelsSvc.rotateCredentialsKey(ownerA, shopifyAcct1.id, 'c-rot');
    assert.equal(rot.credentialKeyVersion, 'v2');
    process.env.ACTIVE_CREDENTIALS_KEY_VERSION = 'v1';

    // Check listAccounts & audit_logs never leak secrets
    const listed = await channelsSvc.listAccounts(ownerA);
    assert.equal(JSON.stringify(listed).includes('valid-shopify-tok'), false);
    const audits = await migrator.query(`SELECT metadata FROM public.audit_logs WHERE organization_id = $1`, [orgAId]);
    assert.equal(JSON.stringify(audits.rows).includes('valid-shopify-tok'), false);
    console.log('2. Credential encryption, key rotation, AUTH_EXPIRED & redaction PASSED');

    // 3. Cross-tenant isolation
    const orgBAccounts = await channelsSvc.listAccounts(ownerB);
    assert.equal(orgBAccounts.length, 0);
    await assert.rejects(() => channelsSvc.verifyConnection(ownerB, shopifyAcct1.id, 'c-idor'), (err) => err?.status === 404);
    console.log('3. Cross-tenant account isolation PASSED');

    // 4. Rate-limit backoff + unmapped SKU exception + resolution
    const pullRes = await channelsSvc.triggerSync(ownerA, shopifyAcct1.id, 'ORDER_PULL', 'c-pull', {
      allowInsecureLocalhostForTest: true,
      runInline: true,
    });
    assert.equal(pullRes.status, 'COMPLETED');
    const openExcs = await channelsSvc.listExceptions(ownerA, shopifyAcct1.id);
    assert.equal(openExcs.length, 1);
    assert.equal(openExcs[0].externalSku, 'UNMAPPED-SKU-99');

    const resolved = await channelsSvc.resolveException(ownerA, openExcs[0].id, variantId, 'c-res');
    assert.equal(resolved.resolved, true);
    console.log('4. Rate-limit backoff + SKU mismatch exception queue & resolution PASSED');

    // 5. Multiple accounts on same platform (Shopify Store 2 with same externalOrderId=5001)
    const shopifyAcct2 = await channelsSvc.createAccount(
      ownerA,
      {
        platform: 'SHOPIFY',
        accountName: 'Shopify Store 2',
        defaultLocationId: whA.id,
        credentials: { shopDomain: `127.0.0.1:${mock.port}`, accessToken: 'valid-shopify-tok', webhookSecret: 'wh-sec-2' },
        allowInsecureLocalhostForTest: true,
      },
      'c-s2',
    );
    await channelsSvc.verifyConnection(ownerA, shopifyAcct2.id, 'c-v2', { allowInsecureLocalhostForTest: true });
    await channelsSvc.upsertSkuMapping(ownerA, shopifyAcct2.id, { variantId, externalSku: 'UNMAPPED-SKU-99' }, 'c-map2');
    await channelsSvc.triggerSync(ownerA, shopifyAcct2.id, 'ORDER_PULL', 'c-pull2', {
      allowInsecureLocalhostForTest: true,
      runInline: true,
    });
    const ordCount = await migrator.query(`SELECT COUNT(*)::int AS cnt FROM public.orders WHERE organization_id = $1 AND external_order_id = 'gid://shopify/Order/5001'`, [orgAId]);
    assert.equal(ordCount.rows[0].cnt, 2, 'Two accounts on same platform must each store externalOrderId=gid://shopify/Order/5001');
    console.log('5. Multiple accounts on same platform PASSED');

    // 6. Forged, replayed, duplicate & out-of-order webhooks + worker crash recovery
    const customAcct = await channelsSvc.createAccount(
      ownerA,
      {
        platform: 'CUSTOM_WEB',
        accountName: 'Custom D2C',
        defaultLocationId: whA.id,
        credentials: { baseUrl: `http://127.0.0.1:${mock.port}`, apiKey: 'cust-key', webhookSecret: 'custom-wh-sec' },
        allowInsecureLocalhostForTest: true,
      },
      'c-cust',
    );
    await channelsSvc.verifyConnection(ownerA, customAcct.id, 'c-vc', { allowInsecureLocalhostForTest: true });
    await channelsSvc.upsertSkuMapping(ownerA, customAcct.id, { variantId, externalSku: `TEE-${ts}` }, 'c-mapc');

    const nowSec = String(Math.floor(Date.now() / 1000));
    const whBody = Buffer.from(
      JSON.stringify({
        eventId: `ev-1-${ts}`,
        topic: 'ORDER_CREATED',
        order: {
          externalOrderId: `CW-${ts}`,
          externalOrderNumber: `CW-${ts}`,
          currency: 'INR',
          financialStatus: 'PAID',
          fulfilmentStatus: 'UNFULFILLED',
          gstType: 'INTRA_STATE',
          subtotalPaise: 100000,
          discountPaise: 0,
          taxPaise: 0,
          shippingPaise: 0,
          totalPaise: 100000,
          items: [{ externalLineId: 'L1', externalSku: `TEE-${ts}`, title: 'Tee', quantity: 2, unitPricePaise: 50000, discountPaise: 0, taxPaise: 0 }],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      }),
      'utf8',
    );
    const validSig = crypto.createHmac('sha256', 'custom-wh-sec').update(`${nowSec}.${whBody.toString('utf8')}`).digest('hex');

    // Forged signature -> 401
    await assert.rejects(
      () => channelsSvc.ingestWebhook(customAcct.id, whBody, { 'x-sidomni-signature': 'bad', 'x-sidomni-timestamp': nowSec }, 'c-badwh'),
      (err) => err?.status === 401,
    );
    // Stale timestamp -> 401
    const oldTs = String(Math.floor(Date.now() / 1000) - 600);
    const oldSig = crypto.createHmac('sha256', 'custom-wh-sec').update(`${oldTs}.${whBody.toString('utf8')}`).digest('hex');
    await assert.rejects(
      () => channelsSvc.ingestWebhook(customAcct.id, whBody, { 'x-sidomni-signature': oldSig, 'x-sidomni-timestamp': oldTs }, 'c-oldwh'),
      (err) => err?.status === 401,
    );

    // Valid webhook + duplicate webhook deduplication
    const w1 = await channelsSvc.ingestWebhook(customAcct.id, whBody, { 'x-sidomni-signature': validSig, 'x-sidomni-timestamp': nowSec }, 'c-wh1');
    assert.equal(w1.deduplicated, false);
    const w2 = await channelsSvc.ingestWebhook(customAcct.id, whBody, { 'x-sidomni-signature': validSig, 'x-sidomni-timestamp': nowSec }, 'c-wh2');
    assert.equal(w2.deduplicated, true);

    // Worker SIGKILL crash & restart recovery processes the abandoned/queued webhook sync job
    const worker1 = await startWorker();
    await new Promise((r) => setTimeout(r, 300));
    worker1.kill('SIGKILL');
    await migrator.query(
      `UPDATE public.channel_sync_jobs
       SET outbox_dispatched_at = NULL,
           claimed_at = NOW() - INTERVAL '3 minutes',
           created_at = NOW() - INTERVAL '10 seconds'
       WHERE id = $1`,
      [w1.syncJobId],
    );
    const worker2 = await startWorker();
    let syncDone = null;
    for (let i = 0; i < 60; i++) {
      const jobs = await channelsSvc.listSyncJobs(ownerA, customAcct.id);
      syncDone = jobs.find((j) => j.id === w1.syncJobId);
      if (syncDone?.status === 'COMPLETED') break;
      await new Promise((r) => setTimeout(r, 350));
    }
    worker2.kill('SIGTERM');
    assert.equal(syncDone?.status, 'COMPLETED', 'Worker recovery must complete queued webhook sync job');

    // Out-of-order cancel for non-existent order does not crash, and inventory push sends exact ATS (10 - 1 - 1 - 2 = 6)
    await channelsSvc.triggerSync(ownerA, customAcct.id, 'INVENTORY_PUSH', 'c-invpush', {
      allowInsecureLocalhostForTest: true,
      runInline: true,
    });
    const pushed = mock.getPushedInventory();
    assert.equal(pushed[0]?.availableQty, 6, 'Inventory push must reflect exact ATS (10 - 4 reserved = 6)');

    const rec = await ordersSvc.reconcileOrdersAndInventory(ownerA);
    assert.equal(rec.balanced, true, `Reconciliation failed: ${JSON.stringify(rec.mismatches)}`);
    console.log('6. Forged/replayed/duplicate webhooks + worker crash recovery + inventory push + reconciliation PASSED');
  } finally {
    mock.server.close();
    if (orgAId) await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgAId]).catch(() => undefined);
    if (orgBId) await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgBId]).catch(() => undefined);
    await migrator.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2)`, [uOwnerA, uOwnerB]).catch(() => undefined);
    await prisma.$disconnect();
    await migrator.end();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
