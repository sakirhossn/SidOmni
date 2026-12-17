import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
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
}

async function main() {
  loadEnvLocal();
  const adminUrl = assertIsolatedTestDatabase('verify-backup-restore-drill');
  const client = new Client({ connectionString: adminUrl });
  await client.connect();

  const srcOrgId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const locId = crypto.randomUUID();
  const prodId = crypto.randomUUID();
  const varId = crypto.randomUUID();
  const custId = crypto.randomUUID();
  const ordId = crypto.randomUUID();
  const accId = crypto.randomUUID();
  const settId = crypto.randomUUID();
  const drillSchema = `dr_drill_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

  try {
    // 1. Seed source organization data across catalogue, stock, orders, finance, marketplace credentials, configuration
    await client.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, 'DR Drill Org', $2)`, [
      srcOrgId,
      `dr-${srcOrgId.slice(0, 8)}`,
    ]);
    await client.query(`INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'DR Owner')`, [
      ownerId,
      `dr-${ownerId.slice(0, 8)}@sidomni.test`,
    ]);
    await client.query(
      `INSERT INTO public.locations (id, organization_id, code, name, location_type, is_active) VALUES ($1, $2, 'DR-WH', 'DR Warehouse', 'WAREHOUSE', true)`,
      [locId, srcOrgId],
    );
    await client.query(
      `INSERT INTO public.products (id, organization_id, name, slug, product_type, hsn_code, gst_rate_bps, status) VALUES ($1, $2, 'DR Book', $3, 'SIMPLE', '4901', 1200, 'ACTIVE')`,
      [prodId, srcOrgId, `dr-book-${srcOrgId.slice(0, 8)}`],
    );
    await client.query(
      `INSERT INTO public.product_variants (id, organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise, avg_cost_paise, status) VALUES ($1, $2, $3, 'DR-SKU-1', 'Std', 15000, 10000, 5000, 'ACTIVE')`,
      [varId, srcOrgId, prodId],
    );
    await client.query(
      `INSERT INTO public.inventory_balances (organization_id, variant_id, location_id, bin_id, physical_qty, reserved_qty, damaged_qty, avg_cost_paise, avg_cost_exact, total_value_paise) VALUES ($1, $2, $3, NULL, 25, 0, 0, 5000, 5000, 125000)`,
      [srcOrgId, varId, locId],
    );
    await client.query(
      `INSERT INTO public.inventory_movements (organization_id, idempotency_key, variant_id, location_id, bin_id, movement_type, quantity_delta, reserved_delta, balance_after_physical, balance_after_reserved, balance_after_damaged, balance_after_in_transit, unit_cost_paise, reason, actor_user_id) VALUES ($1, $2, $3, $4, NULL, 'OPENING_STOCK', 25, 0, 25, 0, 0, 0, 5000, 'DR Seed', $5)`,
      [srcOrgId, `dr-mov-${varId}`, varId, locId, ownerId],
    );
    await client.query(
      `INSERT INTO public.customers (id, organization_id, customer_code, full_name, is_active) VALUES ($1, $2, 'DR-C1', 'DR Customer', true)`,
      [custId, srcOrgId],
    );
    await client.query(
      `INSERT INTO public.orders (id, organization_id, order_number, source_type, channel_code, status, customer_id, allocated_location_id, subtotal_paise, discount_paise, tax_paise, shipping_paise, total_paise, gst_type, idempotency_key, created_by_user_id) VALUES ($1, $2, 'DR-ORD-1', 'MANUAL', 'CUSTOM_WEB', 'CONFIRMED', $3, $4, 10000, 0, 1200, 0, 11200, 'INTRA_STATE', 'dr-ord-1', $5)`,
      [ordId, srcOrgId, custId, locId, ownerId],
    );
    await client.query(
      `INSERT INTO public.channel_accounts (id, organization_id, platform, account_name, encrypted_credentials_json, credential_key_version, status, created_by_user_id) VALUES ($1, $2, 'AMAZON', 'DR Amz', '{"ciphertext":"enc_cipher","iv":"iv_hex","authTag":"tag_hex"}'::jsonb, 'v1', 'CONNECTED', $3)`,
      [accId, srcOrgId, ownerId],
    );
    await client.query(
      `INSERT INTO public.marketplace_settlements (id, organization_id, channel_account_id, location_id, platform, settlement_ref, settlement_date, gross_sales_paise, net_settlement_paise, actual_paid_paise, variance_paise, status, file_hash, imported_by_user_id) VALUES ($1, $2, $3, $4, 'AMAZON', 'DR-SET-1', NOW(), 11200, 10000, 10000, 0, 'RECONCILED', 'dr_drill_hash_001', $5)`,
      [settId, srcOrgId, accId, locId, ownerId],
    );

    const tables = [
      'organizations',
      'locations',
      'products',
      'product_variants',
      'inventory_balances',
      'inventory_movements',
      'customers',
      'orders',
      'channel_accounts',
      'marketplace_settlements',
    ];

    // 2. Measure Backup Export
    const tBackupStart = performance.now();
    const snapshot = {};
    for (const tbl of tables) {
      const col = tbl === 'organizations' ? 'id' : 'organization_id';
      const res = await client.query(`SELECT * FROM public.${tbl} WHERE ${col} = $1`, [srcOrgId]);
      snapshot[tbl] = res.rows;
    }
    const payload = JSON.stringify(snapshot);
    const checksum = crypto.createHash('sha256').update(payload).digest('hex');
    const backupMs = Number((performance.now() - tBackupStart).toFixed(2));

    // 3. Measure Isolated Restoration into session-isolated temporary tables
    const tRestoreStart = performance.now();
    for (const tbl of tables) {
      await client.query(`CREATE TEMP TABLE "${drillSchema}_${tbl}" (LIKE public.${tbl} INCLUDING DEFAULTS)`);
      const rows = snapshot[tbl];
      for (const row of rows) {
        const keys = Object.keys(row);
        const cols = keys.map((k) => `"${k}"`).join(', ');
        const params = keys.map((_, i) => `$${i + 1}`).join(', ');
        await client.query(`INSERT INTO "${drillSchema}_${tbl}" (${cols}) VALUES (${params})`, keys.map((k) => row[k]));
      }
    }
    const restoreMs = Number((performance.now() - tRestoreStart).toFixed(2));

    // 4. Verify integrity in restored isolated tables
    const restoredSnapshot = {};
    for (const tbl of tables) {
      const res = await client.query(`SELECT * FROM "${drillSchema}_${tbl}"`);
      restoredSnapshot[tbl] = res.rows;
      assert.equal(restoredSnapshot[tbl].length, snapshot[tbl].length, `Row count mismatch in ${tbl}`);
    }
    const restoredChecksum = crypto.createHash('sha256').update(JSON.stringify(restoredSnapshot)).digest('hex');
    assert.equal(restoredChecksum, checksum, 'Restored snapshot checksum must match backup checksum');

    // Verify RLS is enforced on public tables
    const rlsRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = ANY($1) AND c.relrowsecurity = true AND c.relforcerowsecurity = true`,
      [tables.filter((t) => t !== 'organizations')],
    );
    assert.equal(rlsRes.rows[0].cnt, tables.length - 1, 'All tenant tables must have FORCE ROW LEVEL SECURITY enabled');

    console.log(
      JSON.stringify(
        {
          status: 'DRILL_PASSED',
          drillSchema,
          tablesVerified: tables.length,
          backupChecksumSha256: checksum,
          backupExportMs: backupMs,
          isolatedRestoreMs: restoreMs,
          rlsVerifiedTables: rlsRes.rows[0].cnt,
        },
        null,
        2,
      ),
    );
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${drillSchema} CASCADE`).catch(() => {});
    await client.query(`DELETE FROM public.organizations WHERE id = $1`, [srcOrgId]).catch(() => {});
    await client.query(`DELETE FROM public.user_profiles WHERE id = $1`, [ownerId]).catch(() => {});
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
