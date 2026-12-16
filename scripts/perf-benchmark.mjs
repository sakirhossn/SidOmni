import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { Client } = require(path.resolve('packages/database/node_modules/pg'));
const { PrismaService } = require(path.resolve('apps/api/dist/prisma/prisma.service.js'));
const { FinanceService } = require(path.resolve('apps/api/dist/modules/finance/finance.service.js'));
const { OrdersService } = require(path.resolve('apps/api/dist/modules/orders/orders.service.js'));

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

async function timeIt(label, fn) {
  const t0 = performance.now();
  const res = await fn();
  const ms = performance.now() - t0;
  return { label, ms: Number(ms.toFixed(2)), res };
}

async function main() {
  loadEnvLocal();
  const adminUrl = process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL;
  assert.ok(adminUrl, 'DATABASE_URL must be set');
  const adminClient = new Client({ connectionString: adminUrl });
  await adminClient.connect();

  const prisma = new PrismaService();
  await prisma.$connect();
  const finance = new FinanceService(prisma);
  const orders = new OrdersService(prisma);

  const orgId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const locId = crypto.randomUUID();
  const custId = crypto.randomUUID();
  const accId = crypto.randomUUID();

  const authOwner = {
    userId: ownerId,
    organizationId: orgId,
    role: 'ORG_OWNER',
    email: `perf-${ownerId.slice(0, 8)}@sidomni.test`,
    sessionId: crypto.randomUUID(),
    authTime: Math.floor(Date.now() / 1000),
  };

  try {
    await adminClient.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, 'Perf Org', $2)`, [
      orgId,
      `perf-${orgId.slice(0, 8)}`,
    ]);
    await adminClient.query(
      `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'Perf Owner')`,
      [ownerId, authOwner.email],
    );
    await adminClient.query(
      `INSERT INTO public.locations (id, organization_id, code, name, location_type, is_active) VALUES ($1, $2, 'PERF-WH', 'Perf Warehouse', 'WAREHOUSE', true)`,
      [locId, orgId],
    );
    await adminClient.query(
      `INSERT INTO public.customers (id, organization_id, customer_code, full_name, is_active) VALUES ($1, $2, $3, 'Perf Customer', true)`,
      [custId, orgId, `C-${custId.slice(0, 6)}`],
    );
    await adminClient.query(
      `INSERT INTO public.channel_accounts (id, organization_id, platform, account_name, status, created_by_user_id) VALUES ($1, $2, 'AMAZON', 'Perf Amz', 'CONNECTED', $3)`,
      [accId, orgId, ownerId],
    );

    // Seed 300 products & variants + inventory balances + movements
    const variantIds = [];
    for (let i = 0; i < 300; i++) {
      const pid = crypto.randomUUID();
      const vid = crypto.randomUUID();
      variantIds.push(vid);
      await adminClient.query(
        `INSERT INTO public.products (id, organization_id, name, slug, product_type, hsn_code, gst_rate_bps, status) VALUES ($1, $2, $3, $4, 'SIMPLE', '4901', 1200, 'ACTIVE')`,
        [pid, orgId, `Perf Product ${i}`, `perf-prod-${i}-${orgId.slice(0, 6)}`],
      );
      await adminClient.query(
        `INSERT INTO public.product_variants (id, organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise, avg_cost_paise, status) VALUES ($1, $2, $3, $4, 'Std', 15000, 10000, 5000, 'ACTIVE')`,
        [vid, orgId, pid, `PERF-SKU-${String(i).padStart(4, '0')}`],
      );
      await adminClient.query(
        `INSERT INTO public.inventory_balances (organization_id, variant_id, location_id, bin_id, physical_qty, reserved_qty, damaged_qty, avg_cost_paise, avg_cost_exact, total_value_paise) VALUES ($1, $2, $3, NULL, 1000, 0, 0, 5000, 5000, 5000000)`,
        [orgId, vid, locId],
      );
      await adminClient.query(
        `INSERT INTO public.inventory_movements (organization_id, idempotency_key, variant_id, location_id, bin_id, movement_type, quantity_delta, reserved_delta, balance_after_physical, balance_after_reserved, balance_after_damaged, balance_after_in_transit, unit_cost_paise, reason, actor_user_id) VALUES ($1, $2, $3, $4, NULL, 'OPENING_STOCK', 1000, 0, 1000, 0, 0, 0, 5000, 'Perf Seed', $5)`,
        [orgId, `perf-open-${vid}`, vid, locId, ownerId],
      );
    }

    // Seed 600 historical orders + items + 600 stock movements
    for (let i = 0; i < 600; i++) {
      const oid = crypto.randomUUID();
      const vid = variantIds[i % variantIds.length];
      await adminClient.query(
        `INSERT INTO public.orders (id, organization_id, order_number, external_order_id, source_type, channel_code, channel_account_id, status, customer_id, allocated_location_id, subtotal_paise, discount_paise, tax_paise, shipping_paise, total_paise, gst_type, idempotency_key, created_by_user_id)
         VALUES ($1, $2, $3, $4, 'MARKETPLACE', 'AMAZON', $5, 'DELIVERED', $6, $7, 10000, 0, 1200, 0, 11200, 'INTRA_STATE', $8, $9)`,
        [oid, orgId, `PERF-ORD-${i}`, `AMZ-P-${i}`, accId, custId, locId, `perf-ord-${i}`, ownerId],
      );
      await adminClient.query(
        `INSERT INTO public.order_items (organization_id, order_id, variant_id, sku_snapshot, product_name_snapshot, hsn_code_snapshot, gst_rate_bps, quantity, unit_price_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, line_total_paise)
         VALUES ($1, $2, $3, $4, 'Perf Product', '4901', 1200, 1, 10000, 0, 10000, 600, 600, 0, 11200)`,
        [orgId, oid, vid, `PERF-SKU-${String(i % 300).padStart(4, '0')}`],
      );
      await adminClient.query(
        `INSERT INTO public.inventory_movements (organization_id, idempotency_key, variant_id, location_id, bin_id, movement_type, quantity_delta, reserved_delta, balance_after_physical, balance_after_reserved, balance_after_damaged, balance_after_in_transit, unit_cost_paise, total_cost_paise, reference_type, reference_id, reason, actor_user_id)
         VALUES ($1, $2, $3, $4, NULL, 'STOCK_ISSUE', -1, 0, 999, 0, 0, 0, 5000, -5000, 'order', $5, 'Perf Issue', $6)`,
        [orgId, `perf-iss-${oid}`, vid, locId, oid, ownerId],
      );
    }

    const memBefore = process.memoryUsage().heapUsed;
    const r1 = await timeIt('finance.getFinancialOverview (600 orders, page=1)', () => finance.getFinancialOverview(authOwner, { page: 1, limit: 50 }));
    const r2 = await timeIt('finance.getGstReport (annual)', () => finance.getGstReport(authOwner, {}));
    const r3 = await timeIt('finance.getAnalytics (600 orders, 900 movements)', () => finance.getAnalytics(authOwner, {}));
    const r4 = await timeIt('orders.listOrders (600 orders, page=1)', () => orders.listOrders(authOwner, { page: 1, limit: 50 }));

    // Concurrent order creation + allocation (10 parallel)
    const concRes = await timeIt('concurrent 10x createOrder + allocateOrder', () =>
      Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          orders
            .createOrder(
              authOwner,
              {
                channelCode: 'CUSTOM_WEB',
                sourceType: 'MANUAL',
                customerId: custId,
                allocatedLocationId: locId,
                confirmImmediately: true,
                idempotencyKey: `perf-conc-${orgId}-${idx}`,
                items: [{ variantId: variantIds[0], quantity: 1, unitPricePaise: 10000 }],
              },
              'perf-corr',
            )
            .then((res) =>
              orders.allocateOrder(authOwner, res.order.id, { locationId: locId, idempotencyKey: `perf-ca-${orgId}-${idx}` }, 'perf-corr'),
            ),
        ),
      ),
    );
    const memAfter = process.memoryUsage().heapUsed;

    console.log(JSON.stringify({
      dataset: { variants: 300, orders: 600, movements: 900, concurrentCheckouts: 10 },
      timingsMs: [
        { op: r1.label, ms: r1.ms },
        { op: r2.label, ms: r2.ms },
        { op: r3.label, ms: r3.ms },
        { op: r4.label, ms: r4.ms },
        { op: concRes.label, ms: concRes.ms },
      ],
      heapDeltaMb: Number(((memAfter - memBefore) / (1024 * 1024)).toFixed(2)),
    }, null, 2));
  } finally {
    await adminClient.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => {});
    await adminClient.query(`DELETE FROM public.user_profiles WHERE id = $1`, [ownerId]).catch(() => {});
    await adminClient.end();
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
