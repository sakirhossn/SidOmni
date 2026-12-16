import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Client } = require(path.resolve('packages/database/node_modules/pg')) as {
  Client: new (opts: { connectionString: string }) => {
    connect: () => Promise<void>;
    query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, string>> }>;
    end: () => Promise<void>;
  };
};

function loadEnvLocal(): Record<string, string> {
  const out: Record<string, string> = {};
  const envPath = path.resolve('.env.local');
  if (!fs.existsSync(envPath)) return out;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)=(.*)$/);
    if (m) {
      out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

function signTestJwt(params: {
  userId: string;
  email: string;
  providerSessionId: string;
  aal: 'aal1' | 'aal2';
  issuer: string;
  secret: string;
}): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      iss: params.issuer,
      aud: 'authenticated',
      sub: params.userId,
      email: params.email,
      email_verified: true,
      role: 'authenticated',
      session_id: params.providerSessionId,
      aal: params.aal,
      iat: now,
      exp: now + 3600,
    }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', params.secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

test.describe.serial('SidOmni Phase 02 Authenticated Operational UI & WCAG 2.2 AA', () => {
  const env = loadEnvLocal();
  const dbUrl = process.env.DIRECT_DATABASE_URL ?? env.DIRECT_DATABASE_URL;
  const jwtSecret = process.env.SUPABASE_JWT_SECRET ?? env.SUPABASE_JWT_SECRET;
  const supabaseUrl = process.env.SUPABASE_URL ?? env.SUPABASE_URL;

  const ts = Date.now();
  const orgId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const staffId = crypto.randomUUID();
  const ownerProvSess = `e2e-owner-${ts}`;
  const staffProvSess = `e2e-staff-${ts}`;
  let ownerToken = '';
  let staffToken = '';

  test.beforeAll(async () => {
    if (!dbUrl || !jwtSecret || !supabaseUrl) return;
    const migrator = new Client({ connectionString: dbUrl });
    await migrator.connect();
    try {
      await migrator.query(
        `INSERT INTO public.organizations (id, name, slug) VALUES ($1, $2, $3)`,
        [orgId, `E2E Org ${ts}`, `e2e-org-${ts}`],
      );
      await migrator.query(
        `INSERT INTO public.organization_settings (organization_id) VALUES ($1)`,
        [orgId],
      );
      await migrator.query(
        `INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3), ($4, $5, $6)`,
        [ownerId, `e2e.owner.${ts}@example.in`, 'E2E Owner', staffId, `e2e.staff.${ts}@example.in`, 'E2E Staff'],
      );
      const roles = await migrator.query(`SELECT id, code FROM public.roles WHERE code IN ('ORG_OWNER', 'WAREHOUSE_STAFF')`);
      const roleMap = new Map(roles.rows.map((r: { id: string; code: string }) => [r.code, r.id]));
      await migrator.query(
        `INSERT INTO public.org_memberships (organization_id, user_id, role_id) VALUES ($1, $2, $3), ($1, $4, $5)`,
        [orgId, ownerId, roleMap.get('ORG_OWNER'), staffId, roleMap.get('WAREHOUSE_STAFF')],
      );
      const exp = new Date(Date.now() + 3600_000);
      await migrator.query(
        `INSERT INTO public.user_sessions (organization_id, user_id, provider_session_id, status, aal, auth_time, step_up_verified_at, expires_at)
         VALUES ($1, $2, $3, 'ACTIVE', 'aal2', NOW(), NOW(), $4),
                ($1, $5, $6, 'ACTIVE', 'aal2', NOW(), NOW(), $4)`,
        [orgId, ownerId, ownerProvSess, exp, staffId, staffProvSess],
      );

      const issuer = `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
      ownerToken = signTestJwt({
        userId: ownerId,
        email: `e2e.owner.${ts}@example.in`,
        providerSessionId: ownerProvSess,
        aal: 'aal2',
        issuer,
        secret: jwtSecret,
      });
      staffToken = signTestJwt({
        userId: staffId,
        email: `e2e.staff.${ts}@example.in`,
        providerSessionId: staffProvSess,
        aal: 'aal2',
        issuer,
        secret: jwtSecret,
      });
    } finally {
      await migrator.end();
    }
  });

  test.afterAll(async () => {
    if (!dbUrl) return;
    const migrator = new Client({ connectionString: dbUrl });
    await migrator.connect();
    try {
      await migrator.query(`DELETE FROM public.audit_logs WHERE organization_id = $1`, [orgId]);
      await migrator.query(`DELETE FROM public.inventory_movements WHERE organization_id = $1`, [orgId]);
      await migrator.query(`DELETE FROM public.inventory_balances WHERE organization_id = $1`, [orgId]);
      await migrator.query(`DELETE FROM public.stock_transfers WHERE organization_id = $1`, [orgId]);
      await migrator.query(`DELETE FROM public.import_jobs WHERE organization_id = $1`, [orgId]);
      await migrator.query(`DELETE FROM public.products WHERE organization_id = $1`, [orgId]);
      await migrator.query(`DELETE FROM public.locations WHERE organization_id = $1`, [orgId]);
      await migrator.query(`DELETE FROM public.user_sessions WHERE organization_id = $1`, [orgId]);
      await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]);
      await migrator.query(`DELETE FROM public.user_profiles WHERE id IN ($1, $2)`, [ownerId, staffId]);
    } finally {
      await migrator.end();
    }
  });

  async function authenticateContext(context: BrowserContext, token: string) {
    await context.addCookies([
      { name: 'sidomni_access_token', value: token, domain: 'localhost', path: '/' },
      { name: 'sidomni_org_id', value: orgId, domain: 'localhost', path: '/' },
    ]);
  }

  test('authenticated operational flow: locations, product + barcode, stock, transfer, import/export', async ({
    page,
    context,
  }) => {
    test.skip(!ownerToken, 'DB/JWT test environment not configured');
    await authenticateContext(context, ownerToken);

    // 1. Locations creation
    await page.goto('/locations');
    await expect(page.getByRole('heading', { name: /Locations & Storage Bins/i })).toBeVisible();
    await page.getByLabel('Location Code').fill('WH-E2E-1');
    await page.getByLabel('Location Name').fill('E2E Main Warehouse');
    await page.getByRole('button', { name: /Add Location/i }).click();
    await expect(page.getByText('WH-E2E-1')).toBeVisible();

    await page.getByLabel('Location Code').fill('ST-E2E-1');
    await page.getByLabel('Location Name').fill('E2E Retail Store');
    await page.getByLabel('Type').selectOption('RETAIL_STORE');
    await page.getByRole('button', { name: /Add Location/i }).click();
    await expect(page.getByText('ST-E2E-1')).toBeVisible();
    await page.screenshot({ path: 'test-results/screenshots/locations-desktop.png', fullPage: true });

    // 2. Product creation + detail + barcode generation
    await page.goto('/catalogue/new');
    await page.getByLabel('Product Name').fill('E2E Merino Polo');
    await page.getByLabel('Master SKU').fill('POLO-E2E-M');
    await page.getByRole('button', { name: /Create Product/i }).click();
    await expect(page).toHaveURL(/\/catalogue\/[0-9a-f-]+$/);
    await expect(page.getByRole('heading', { name: /E2E Merino Polo/i })).toBeVisible();
    await page.getByRole('button', { name: /Gen Code 128/i }).click();
    await expect(page.getByRole('status')).toContainText(/barcode generated/i);
    await page.screenshot({ path: 'test-results/screenshots/product-detail-desktop.png', fullPage: true });

    // 3. Opening stock & stock adjustment
    await page.goto('/inventory/adjustments');
    await page.getByLabel('Quantity').fill('25');
    await page.getByLabel('Reason / Reference').fill('E2E Initial Opening Stock');
    await page.getByRole('button', { name: /Post Stock Movement/i }).click();
    await expect(page.getByRole('status')).toContainText(/OPENING_STOCK/i);

    // 4. Inventory overview & reconciliation
    await page.goto('/inventory');
    await expect(page.getByRole('cell', { name: 'POLO-E2E-M' })).toBeVisible();
    await page.getByRole('button', { name: /Reconcile Ledger/i }).click();
    await expect(page.getByText(/BALANCED \(0 mismatches\)/i)).toBeVisible();
    await page.screenshot({ path: 'test-results/screenshots/inventory-desktop.png', fullPage: true });

    // 5. Stock transfer dispatch & receipt
    await page.goto('/inventory/transfers');
    await expect(page.getByLabel('Source Location')).not.toHaveValue('');
    await expect(page.getByLabel('SKU')).not.toHaveValue('');
    await page.getByLabel('Quantity').fill('5');
    await page.getByRole('button', { name: /Create Transfer/i }).click();
    await expect(page.getByRole('button', { name: /Dispatch/i }).first()).toBeVisible();
    await page.getByRole('button', { name: /Dispatch/i }).first().click();
    await expect(page.getByRole('button', { name: /Receive/i }).first()).toBeVisible();
    await page.getByRole('button', { name: /Receive/i }).first().click();
    await expect(page.getByText('RECEIVED').first()).toBeVisible();

    // 6. Imports & Exports page
    await page.goto('/imports');
    await expect(page.getByRole('heading', { name: /Bulk Import & Export/i })).toBeVisible();
    await page.screenshot({ path: 'test-results/screenshots/imports-desktop.png', fullPage: true });

    // 7. Catalogue list
    await page.goto('/catalogue');
    await expect(page.getByText('E2E Merino Polo')).toBeVisible();
    await page.screenshot({ path: 'test-results/screenshots/catalogue-desktop.png', fullPage: true });
  });

  test('unauthorized role (WAREHOUSE_STAFF) is blocked from location creation', async ({
    page,
    context,
  }) => {
    test.skip(!staffToken, 'DB/JWT test environment not configured');
    await authenticateContext(context, staffToken);

    await page.goto('/locations');
    await page.getByLabel('Location Code').fill('UNAUTH-LOC');
    await page.getByLabel('Location Name').fill('Unauthorized');
    await page.getByRole('button', { name: /Add Location/i }).click();
    await expect(page.getByRole('alert').filter({ hasText: /Insufficient permissions/i })).toBeVisible();
  });

  for (const vp of [
    { name: 'mobile-360', width: 360, height: 800 },
    { name: 'tablet-768', width: 768, height: 1024 },
    { name: 'laptop-1024', width: 1024, height: 768 },
    { name: 'desktop-1440', width: 1440, height: 900 },
  ] as const) {
    test(`authenticated operational pages pass WCAG 2.2 AA at ${vp.name} (${String(vp.width)}px)`, async ({
      page,
      context,
    }) => {
      test.skip(!ownerToken, 'DB/JWT test environment not configured');
      await authenticateContext(context, ownerToken);
      await page.setViewportSize({ width: vp.width, height: vp.height });

      for (const route of ['/catalogue', '/inventory']) {
        await page.goto(route);
        await expect(page.locator('h1')).toBeVisible();
        const axe = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
          .analyze();
        expect(axe.violations).toEqual([]);
      }
      if (vp.width === 360) {
        await page.screenshot({ path: 'test-results/screenshots/inventory-mobile-360.png', fullPage: true });
      }
    });
  }
});
