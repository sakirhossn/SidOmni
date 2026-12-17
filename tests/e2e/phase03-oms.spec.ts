import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertIsolatedTestDbUrl } from './e2e-db-guard';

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
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

function signTestJwt(params: {
  userId: string;
  email: string;
  providerSessionId: string;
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
      aal: 'aal2',
      iat: now,
      exp: now + 3600,
    }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', params.secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

test.describe.serial('SidOmni Phase 03 OMS Authenticated E2E & WCAG 2.2 AA', () => {
  const env = loadEnvLocal();
  const dbUrl = process.env.DIRECT_DATABASE_URL ?? env.DIRECT_DATABASE_URL;
  const jwtSecret = process.env.SUPABASE_JWT_SECRET ?? env.SUPABASE_JWT_SECRET;
  const supabaseUrl = process.env.SUPABASE_URL ?? env.SUPABASE_URL;

  const ts = Date.now();
  const orgId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const provSess = `e2e-p3-${ts}`;
  let ownerToken = '';

  test.beforeAll(async () => {
    const verifiedDbUrl = assertIsolatedTestDbUrl(dbUrl, 'phase03-oms');
    if (!jwtSecret || !supabaseUrl) {
      throw new Error('[phase03-oms] Refusing to run: SUPABASE_JWT_SECRET and SUPABASE_URL must be configured.');
    }
    const migrator = new Client({ connectionString: verifiedDbUrl });
    await migrator.connect();
    try {
      await migrator.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, $2, $3)`, [
        orgId,
        `E2E OMS ${ts}`,
        `e2e-oms-${ts}`,
      ]);
      await migrator.query(`INSERT INTO public.organization_settings (organization_id) VALUES ($1)`, [orgId]);
      await migrator.query(`INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, $3)`, [
        ownerId,
        `e2e.oms.${ts}@example.in`,
        'OMS E2E Owner',
      ]);
      const roles = await migrator.query(`SELECT id FROM public.roles WHERE code = 'ORG_OWNER'`);
      await migrator.query(
        `INSERT INTO public.org_memberships (organization_id, user_id, role_id, location_scope) VALUES ($1, $2, $3, 'ALL_LOCATIONS')`,
        [orgId, ownerId, roles.rows[0]?.id],
      );
      const exp = new Date(Date.now() + 3600_000);
      await migrator.query(
        `INSERT INTO public.user_sessions (organization_id, user_id, provider_session_id, status, aal, auth_time, step_up_verified_at, expires_at)
         VALUES ($1, $2, $3, 'ACTIVE', 'aal2', NOW(), NOW(), $4)`,
        [orgId, ownerId, provSess, exp],
      );
      ownerToken = signTestJwt({
        userId: ownerId,
        email: `e2e.oms.${ts}@example.in`,
        providerSessionId: provSess,
        issuer: `${supabaseUrl}/auth/v1`,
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
      await migrator.query(`DELETE FROM public.audit_logs WHERE organization_id = $1`, [orgId]).catch(() => undefined);
      await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => undefined);
      await migrator.query(`DELETE FROM public.user_profiles WHERE id = $1`, [ownerId]).catch(() => undefined);
    } finally {
      await migrator.end();
    }
  });

  async function setAuthCookies(context: BrowserContext, token: string) {
    await context.addCookies([
      { name: 'sidomni_access_token', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
      { name: 'sidomni_org_id', value: orgId, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' },
    ]);
  }

  test('OMS authenticated flow: customer, product + stock, order creation, reserve, ship, invoice', async ({
    page,
    context,
  }) => {
    test.skip(!ownerToken, 'Missing DB/JWT test env');
    await setAuthCookies(context, ownerToken);

    // Setup warehouse + product + stock quickly via UI
    await page.goto('/locations');
    await page.getByLabel('Location Code').fill('WH-OMS-E2E');
    await page.getByLabel('Location Name').fill('OMS E2E Warehouse');
    await page.getByRole('button', { name: /Add Location/i }).click();
    await expect(page.getByText('WH-OMS-E2E')).toBeVisible();

    await page.goto('/catalogue/new');
    await page.getByLabel('Product Name').fill('OMS E2E Jacket');
    await page.getByLabel('Master SKU').fill('JKT-OMS-E2E');
    await page.getByRole('button', { name: /Create Product/i }).click();
    await expect(page).toHaveURL(/\/catalogue\/[0-9a-f-]+$/);

    await page.goto('/inventory/adjustments');
    await page.getByLabel('Quantity').fill('15');
    await page.getByLabel('Reason / Reference').fill('OMS E2E Stock');
    await page.getByRole('button', { name: /Post Stock Movement/i }).click();
    await expect(page.getByRole('status')).toContainText(/OPENING_STOCK/i);

    // 1. Create Customer
    await page.goto('/orders/customers');
    await page.getByLabel('Full Name *').fill('Kiran Retail');
    await page.getByRole('button', { name: /Create Customer/i }).click();
    await expect(page.getByText('Kiran Retail')).toBeVisible();

    // 2. Create Order
    await page.goto('/orders/new');
    await page.getByRole('button', { name: /Create Order/i }).click();
    await expect(page).toHaveURL(/\/orders\/[0-9a-f-]+$/);

    // 3. Reserve Stock, Dispatch Shipment, Issue Invoice
    await page.getByRole('button', { name: /Reserve Stock/i }).click();
    await expect(page.getByText(/Stock reserved for order/i)).toBeVisible();

    await page.getByRole('button', { name: /Dispatch Shipment/i }).click();
    await expect(page.getByText(/Shipment dispatched/i)).toBeVisible();

    await page.getByRole('button', { name: /Issue Invoice/i }).click();
    await expect(page.getByText(/Tax invoice issued/i)).toBeVisible();
    await expect(page.getByRole('link', { name: /Download PDF/i }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: /Packing Slip PDF/i }).first()).toBeVisible();

    // Authenticated mobile workflow at 360px (partial return + dark mode check)
    await page.setViewportSize({ width: 360, height: 800 });
    await page.locator('[id^="ret-qty-"]').first().fill('1');
    await page.getByPlaceholder('Return reason').fill('Mobile partial return');
    await page.getByRole('button', { name: /Create Return/i }).click();
    await expect(page.getByText(/Return requested/i)).toBeVisible();
    const mobileDetailAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(mobileDetailAxe.violations).toEqual([]);

    // 4. Orders Dashboard screenshot
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/orders');
    await expect(page.getByRole('heading', { name: 'Orders' })).toBeVisible();
    await page.screenshot({ path: 'test-results/screenshots/orders-desktop.png', fullPage: true });
  });

  for (const vp of [
    { name: 'mobile-360', width: 360, height: 800 },
    { name: 'tablet-768', width: 768, height: 1024 },
    { name: 'laptop-1024', width: 1024, height: 768 },
    { name: 'desktop-1440', width: 1440, height: 900 },
  ]) {
    for (const theme of ['light', 'dark'] as const) {
      test(`OMS pages pass WCAG 2.2 AA and responsive layout at ${vp.name} (${theme})`, async ({ page, context }) => {
        test.skip(!ownerToken, 'Missing DB/JWT test env');
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await setAuthCookies(context, ownerToken);
        await context.addCookies([{ name: 'sidomni_theme', value: theme, domain: 'localhost', path: '/', sameSite: 'Lax' }]);

        for (const route of ['/orders', '/orders/new', '/orders/customers']) {
          await page.goto(route);
          await page.waitForLoadState('networkidle');
          const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze();
          expect(results.violations, `Axe violations on ${route} at ${vp.name} (${theme})`).toEqual([]);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
          expect(overflow, `Horizontal overflow on ${route} at ${vp.name} (${theme})`).toBe(false);
        }
        if (vp.name === 'mobile-360' && theme === 'light') {
          await page.goto('/orders');
          await page.screenshot({ path: 'test-results/screenshots/orders-mobile.png', fullPage: true });
        }
      });
    }
  }
});
