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
  const dbUrl = process.env.DATABASE_URL;
  const adminUrl = process.env.DIRECT_DATABASE_URL ?? dbUrl;
  assert.ok(dbUrl, 'DATABASE_URL must be set');
  const client = new Client({ connectionString: dbUrl });
  const adminClient = new Client({ connectionString: adminUrl });
  await client.connect();
  await adminClient.connect();

  const orgA = crypto.randomUUID();
  const orgB = crypto.randomUUID();
  const userA = crypto.randomUUID();
  const locA = crypto.randomUUID();
  const prodA = crypto.randomUUID();
  const varA = crypto.randomUUID();
  const supA = crypto.randomUUID();
  const poA = crypto.randomUUID();
  const poItemA = crypto.randomUUID();
  const grnA = crypto.randomUUID();
  const regA = crypto.randomUUID();
  const sessA = crypto.randomUUID();

  try {
    // 1. Seed minimal orgA & orgB via adminClient
    await adminClient.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, 'P6 Org A', $2), ($3, 'P6 Org B', $4)`, [
      orgA,
      `p6-a-${orgA.slice(0, 8)}`,
      orgB,
      `p6-b-${orgB.slice(0, 8)}`,
    ]);
    await adminClient.query(`INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'P6 User')`, [
      userA,
      `p6-${userA.slice(0, 8)}@test.local`,
    ]);

    // Run inside Org A tenant transaction
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgA]);

    await client.query(
      `INSERT INTO public.locations (id, organization_id, code, name, location_type) VALUES ($1, $2, 'WH-P6', 'Phase 6 WH', 'WAREHOUSE')`,
      [locA, orgA],
    );
    await client.query(
      `INSERT INTO public.products (id, organization_id, name, slug, product_type, gst_rate_bps, status) VALUES ($1, $2, 'P6 Widget', 'p6-widget', 'SIMPLE', 1800, 'ACTIVE')`,
      [prodA, orgA],
    );
    await client.query(
      `INSERT INTO public.product_variants (id, organization_id, product_id, master_sku, variant_name, mrp_paise, selling_price_paise, status) VALUES ($1, $2, $3, 'P6-SKU-1', 'Std', 10000, 10000, 'ACTIVE')`,
      [varA, orgA, prodA],
    );

    // Purchasing: Supplier + PO + GRN + duplicate GRN idempotency constraint
    await client.query(
      `INSERT INTO public.suppliers (id, organization_id, code, name) VALUES ($1, $2, 'SUP-P6', 'P6 Supplier')`,
      [supA, orgA],
    );
    await client.query(
      `INSERT INTO public.purchase_orders (id, organization_id, po_number, supplier_id, location_id, status, subtotal_paise, tax_paise, total_paise, idempotency_key, created_by_user_id) VALUES ($1, $2, 'PO-P6-1', $3, $4, 'APPROVED', 50000, 9000, 59000, 'po-idem-p6', $5)`,
      [poA, orgA, supA, locA, userA],
    );
    await client.query(
      `INSERT INTO public.purchase_order_items (id, organization_id, purchase_order_id, variant_id, sku_snapshot, product_name_snapshot, gst_rate_bps, ordered_qty, unit_cost_paise, tax_paise, line_total_paise) VALUES ($1, $2, $3, $4, 'P6-SKU-1', 'P6 Widget', 1800, 10, 5000, 9000, 59000)`,
      [poItemA, orgA, poA, varA],
    );
    await client.query(
      `INSERT INTO public.goods_receipt_notes (id, organization_id, grn_number, purchase_order_id, supplier_id, location_id, status, idempotency_key, received_by_user_id) VALUES ($1, $2, 'GRN-P6-1', $3, $4, $5, 'COMPLETED', 'grn-idem-p6', $6)`,
      [grnA, orgA, poA, supA, locA, userA],
    );

    // Verify duplicate GRN idempotency_key is rejected by DB unique constraint
    let dupGrnBlocked = false;
    await client.query('SAVEPOINT sp_dup_grn');
    try {
      await client.query(
        `INSERT INTO public.goods_receipt_notes (id, organization_id, grn_number, purchase_order_id, supplier_id, location_id, status, idempotency_key, received_by_user_id) VALUES ($1, $2, 'GRN-P6-2', $3, $4, $5, 'COMPLETED', 'grn-idem-p6', $6)`,
        [crypto.randomUUID(), orgA, poA, supA, locA, userA],
      );
    } catch {
      dupGrnBlocked = true;
      await client.query('ROLLBACK TO SAVEPOINT sp_dup_grn');
    }
    assert.equal(dupGrnBlocked, true, 'Duplicate GRN idempotency_key must be blocked');

    // POS: Register + 1 OPEN session constraint
    await client.query(
      `INSERT INTO public.pos_registers (id, organization_id, location_id, code, name) VALUES ($1, $2, $3, 'POS-P6', 'Counter 1')`,
      [regA, orgA, locA],
    );
    await client.query(
      `INSERT INTO public.pos_sessions (id, organization_id, register_id, location_id, session_number, opened_by_user_id, opening_float_paise, expected_cash_paise, status) VALUES ($1, $2, $3, $4, 'SESS-P6-1', $5, 100000, 100000, 'OPEN')`,
      [sessA, orgA, regA, locA, userA],
    );

    let secondOpenSessionBlocked = false;
    await client.query('SAVEPOINT sp_dup_sess');
    try {
      await client.query(
        `INSERT INTO public.pos_sessions (id, organization_id, register_id, location_id, session_number, opened_by_user_id, opening_float_paise, expected_cash_paise, status) VALUES ($1, $2, $3, $4, 'SESS-P6-2', $5, 100000, 100000, 'OPEN')`,
        [crypto.randomUUID(), orgA, regA, locA, userA],
      );
    } catch {
      secondOpenSessionBlocked = true;
      await client.query('ROLLBACK TO SAVEPOINT sp_dup_sess');
    }
    assert.equal(secondOpenSessionBlocked, true, 'Concurrent second OPEN session on same register must be blocked');

    await client.query('COMMIT');

    // 2. Verify Cross-Tenant RLS Isolation (Org B sees 0 rows in all Phase 06 tables)
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgB]);
    for (const tbl of ['suppliers', 'purchase_orders', 'goods_receipt_notes', 'pos_registers', 'pos_sessions']) {
      const r = await client.query(`SELECT COUNT(*)::int AS c FROM public.${tbl}`);
      assert.equal(r.rows[0].c, 0, `Org B must see 0 rows in ${tbl}`);
    }
    await client.query('COMMIT');

    console.log('Phase 06 DB & RLS verification passed (5/5 checks).');
  } finally {
    await adminClient.query('BEGIN');
    await adminClient.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgA]);
    await adminClient.query(`DELETE FROM public.pos_sessions WHERE organization_id = $1`, [orgA]);
    await adminClient.query(`DELETE FROM public.pos_registers WHERE organization_id = $1`, [orgA]);
    await adminClient.query(`DELETE FROM public.goods_receipt_notes WHERE organization_id = $1`, [orgA]);
    await adminClient.query(`DELETE FROM public.purchase_orders WHERE organization_id = $1`, [orgA]);
    await adminClient.query(`DELETE FROM public.suppliers WHERE organization_id = $1`, [orgA]);
    await adminClient.query('COMMIT');
    await adminClient.query(`DELETE FROM public.organizations WHERE id IN ($1, $2)`, [orgA, orgB]);
    await adminClient.query(`DELETE FROM public.user_profiles WHERE id = $1`, [userA]);
    await client.end();
    await adminClient.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
