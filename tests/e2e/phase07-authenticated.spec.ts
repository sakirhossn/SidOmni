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

test.describe.serial('SidOmni Phase 07 Authenticated Returns, Finance & Analytics UI', () => {
  const env = loadEnvLocal();
  const dbUrl = process.env.DIRECT_DATABASE_URL ?? env.DIRECT_DATABASE_URL;
  const jwtSecret = process.env.SUPABASE_JWT_SECRET ?? env.SUPABASE_JWT_SECRET;
  const supabaseUrl = process.env.SUPABASE_URL ?? env.SUPABASE_URL;

  const ts = Date.now();
  const orgId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const ownerProvSess = `e2e-p7-${ts}`;
  let ownerToken = '';

  test.beforeAll(async () => {
    const verifiedDbUrl = assertIsolatedTestDbUrl(dbUrl, 'phase07-authenticated');
    if (!jwtSecret || !supabaseUrl) {
      throw new Error('[phase07-authenticated] Refusing to run: SUPABASE_JWT_SECRET and SUPABASE_URL must be configured.');
    }
    const migrator = new Client({ connectionString: verifiedDbUrl });
    await migrator.connect();
    try {
      await migrator.query(`INSERT INTO public.organizations (id, name, slug) VALUES ($1, $2, $3)`, [
        orgId,
        `E2E P7 Org ${ts}`,
        `e2e-p7-${ts}`,
      ]);
      await migrator.query(`INSERT INTO public.organization_settings (organization_id) VALUES ($1)`, [orgId]);
      await migrator.query(`INSERT INTO public.user_profiles (id, email, full_name) VALUES ($1, $2, 'P7 E2E Owner')`, [
        ownerId,
        `e2e.p7.${ts}@example.in`,
      ]);
      const roles = await migrator.query(`SELECT id FROM public.roles WHERE code = 'ORG_OWNER' LIMIT 1`);
      await migrator.query(`INSERT INTO public.org_memberships (organization_id, user_id, role_id) VALUES ($1, $2, $3)`, [
        orgId,
        ownerId,
        roles.rows[0].id,
      ]);
      const exp = new Date(Date.now() + 3600_000);
      await migrator.query(
        `INSERT INTO public.user_sessions (organization_id, user_id, provider_session_id, status, aal, auth_time, step_up_verified_at, expires_at)
         VALUES ($1, $2, $3, 'ACTIVE', 'aal2', NOW(), NOW(), $4)`,
        [orgId, ownerId, ownerProvSess, exp],
      );
      const issuer = `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
      ownerToken = signTestJwt({
        userId: ownerId,
        email: `e2e.p7.${ts}@example.in`,
        providerSessionId: ownerProvSess,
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
      await migrator.query(`DELETE FROM public.marketplace_settlements WHERE organization_id = $1`, [orgId]);
      await migrator.query(`DELETE FROM public.organizations WHERE id = $1`, [orgId]).catch(() => {});
      await migrator.query(`DELETE FROM public.user_profiles WHERE id = $1`, [ownerId]).catch(() => {});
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

  for (const vp of [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'mobile', width: 390, height: 844 },
  ]) {
    test(`Returns, Finance & GST, and Analytics render cleanly with WCAG 2.2 AA on ${vp.name} (light & dark)`, async ({
      page,
      context,
    }) => {
      test.skip(!ownerToken, 'DB/JWT test environment not configured');
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await authenticateContext(context, ownerToken);

      for (const route of [
        { path: '/orders/returns', heading: /Returns & RTO Management/i },
        { path: '/finance', heading: /Finance, Settlements & GST/i },
        { path: '/analytics', heading: /Business Analytics/i },
      ]) {
        await page.goto(route.path);
        await expect(page.getByRole('heading', { name: route.heading })).toBeVisible();

        const lightOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
        expect(lightOverflow).toBe(false);

        const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
        expect(axe.violations).toEqual([]);

        await page.evaluate(() => document.documentElement.classList.add('dark'));
        const darkOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
        expect(darkOverflow).toBe(false);
        await page.evaluate(() => document.documentElement.classList.remove('dark'));
      }
    });
  }

  test('Full frontend settlement preview, import, manual line resolution & reconciliation workflow', async ({ page, context }) => {
    test.skip(!ownerToken, 'DB/JWT test environment not configured');
    await authenticateContext(context, ownerToken);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/finance');
    await expect(page.getByRole('heading', { name: /Finance, Settlements & GST/i })).toBeVisible();

    await page.getByRole('tab', { name: /Marketplace Settlements/i }).click();
    const ref = `E2E-SET-${Date.now()}`;
    await page.getByLabel(/Settlement Reference #/i).fill(ref);
    await page.getByLabel(/Actual Bank Payout/i).fill('180.00');
    await page.locator('#settlement-file-input').setInputFiles({
      name: 'e2e-settlement.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'external_order_id,gross_sales_inr,commission_inr,shipping_fee_inr,collection_fee_inr,ad_deduction_inr,refund_deduction_inr,tcs_inr,tds_inr,other_adjustment_inr\nE2E-UNMATCHED-1,200.00,20.00,0,0,0,0,0,0,0',
        'utf8',
      ),
    });

    await page.getByRole('button', { name: /Preview & Validate/i }).click();
    await expect(page.getByText(/Validation Preview: 1 row\(s\)/i)).toBeVisible();

    await page.getByRole('button', { name: /Import Settlement/i }).click();
    await expect(page.getByText(new RegExp(`Settlement ${ref} imported`, 'i'))).toBeVisible();

    const row = page.locator('tr', { hasText: ref });
    await row.getByRole('button', { name: /Inspect/i }).click();
    await page.getByPlaceholder('Discrepancy reason').fill('E2E promo adjustment');
    await page.getByRole('button', { name: 'Resolve' }).click();
    await expect(page.getByText(/Line E2E-UNMATCHED-1 resolved/i)).toBeVisible();

    await page.getByRole('button', { name: /Finalize Reconciliation/i }).click();
    await expect(page.getByText(new RegExp(`Settlement ${ref} reconciled`, 'i'))).toBeVisible();
  });
});
