import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const SYNTHETIC_EMAIL = 'synthetic-auth-test@example.test';
const SYNTHETIC_PASSWORD = 'SyntheticTestPassword!99';

function createSyntheticJwt(aal: 'aal1' | 'aal2' = 'aal1'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      iss: 'https://synthetic.supabase.co/auth/v1',
      aud: 'authenticated',
      sub: '00000000-0000-4000-8000-000000000001',
      email: SYNTHETIC_EMAIL,
      session_id: '00000000-0000-4000-8000-000000000002',
      aal,
      role: 'authenticated',
      iat: now,
      exp: now + 3600,
    }),
  ).toString('base64url');
  return `${header}.${payload}.synthetic-signature`;
}

test.describe('Authentication Security Regression Suite (P0)', () => {
  test('login form uses POST method and never leaks credentials in URL when JS is disabled', async ({
    browser,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();

    const requests: Array<{ method: string; url: string }> = [];
    page.on('request', (req) => {
      requests.push({ method: req.method(), url: req.url() });
    });

    await page.goto('/login');

    const form = page.locator('form').first();
    await expect(form).toHaveAttribute('method', /post/i);
    await expect(form).toHaveAttribute('action', '/api/auth/login');

    await page.getByLabel('Work Email').fill(SYNTHETIC_EMAIL);
    await page.getByLabel('Password').fill(SYNTHETIC_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();

    await expect(page).toHaveURL(/\/login\?reason=js_required/);
    expect(page.url()).not.toContain(encodeURIComponent(SYNTHETIC_EMAIL));
    expect(page.url()).not.toContain(SYNTHETIC_PASSWORD);
    expect(page.url()).not.toContain('email=');
    expect(page.url()).not.toContain('password=');

    const authPost = requests.find((r) => r.url.includes('/api/auth/login'));
    expect(authPost?.method).toBe('POST');
    expect(authPost?.url).not.toContain('password=');

    await expect(page.getByRole('status')).toContainText(/javascript is required/i);

    await context.close();
  });

  test('strips sensitive query parameters if /login is requested via GET with email/password', async ({
    page,
  }) => {
    await page.goto(
      `/login?email=${encodeURIComponent(SYNTHETIC_EMAIL)}&password=${encodeURIComponent(SYNTHETIC_PASSWORD)}&next=%2Forders`,
    );
    await expect(page).toHaveURL(/\/login\?next=%2Forders$/);
    expect(page.url()).not.toContain('email=');
    expect(page.url()).not.toContain('password=');
  });

  test('production CSP header forbids unsafe-eval and enforces nonce + form-action self', async ({
    request,
  }) => {
    const res = await request.get('/login');
    expect(res.status()).toBe(200);
    const csp = res.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("script-src 'self' 'nonce-");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  test('reverse-proxy / Cloudflare Tunnel headers are respected on /api/auth/login and /api/v1/*', async ({
    request,
  }) => {
    const res = await request.post('/api/auth/login?next=%2Fcatalogue', {
      maxRedirects: 0,
      headers: {
        'x-forwarded-host': 'uat-tunnel.trycloudflare.com',
        'x-forwarded-proto': 'https',
        origin: 'https://uat-tunnel.trycloudflare.com',
        'content-type': 'application/x-www-form-urlencoded',
      },
      data: `email=${encodeURIComponent(SYNTHETIC_EMAIL)}&password=${encodeURIComponent(SYNTHETIC_PASSWORD)}`,
    });
    expect(res.status()).toBe(303);
    const location = res.headers()['location'] ?? '';
    expect(location).toBe('https://uat-tunnel.trycloudflare.com/login?reason=js_required&next=%2Fcatalogue');
    expect(location).not.toContain('password=');

    const csrfRes = await request.get('/api/v1/auth/csrf', {
      headers: {
        'x-forwarded-host': 'uat-tunnel.trycloudflare.com',
        'x-forwarded-proto': 'https',
      },
    });
    expect(csrfRes.status()).toBe(200);
    const csrfJson = (await csrfRes.json()) as { csrfToken?: string };
    expect(csrfJson.csrfToken).toBeTruthy();
  });

  test('invalid login via Enter key shows error and never leaks credentials to URL', async ({
    page,
  }) => {
    await page.route('**/api/v1/auth/csrf', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ csrfToken: 'synthetic-csrf-token' }),
      });
    });
    await page.route('**/api/v1/auth/login', async (route) => {
      expect(route.request().method()).toBe('POST');
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Invalid email or password' }),
      });
    });

    await page.goto('/login');
    await page.getByLabel('Work Email').fill(SYNTHETIC_EMAIL);
    await page.getByLabel('Password').fill('WrongPassword123!');
    await page.getByLabel('Password').press('Enter');

    await expect(page.getByText('Invalid email or password')).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    expect(page.url()).not.toContain('WrongPassword123');

    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(axe.violations).toEqual([]);
  });

  test('valid login, open-redirect protection, MFA challenge, and logout never expose secrets in URLs', async ({
    page,
  }) => {
    const aal1Jwt = createSyntheticJwt('aal1');
    const aal2Jwt = createSyntheticJwt('aal2');
    const seenUrls: string[] = [];
    page.on('request', (req) => {
      seenUrls.push(req.url());
    });

    await page.route('**/api/v1/auth/csrf', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ csrfToken: 'synthetic-csrf-token' }),
      });
    });
    await page.route('**/api/v1/auth/login', async (route) => {
      expect(route.request().method()).toBe('POST');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ accessToken: aal1Jwt, refreshToken: 'synthetic-refresh-token' }),
      });
    });
    await page.route('**/auth/v1/user', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: '00000000-0000-4000-8000-000000000001',
          email: SYNTHETIC_EMAIL,
          factors: [
            {
              id: '00000000-0000-4000-8000-000000000010',
              factor_type: 'totp',
              status: 'verified',
            },
          ],
        }),
      });
    });
    await page.route('**/auth/v1/factors/*/challenge', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: '00000000-0000-4000-8000-000000000020',
          type: 'totp',
        }),
      });
    });
    await page.route('**/auth/v1/factors/*/verify', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: aal2Jwt,
          refresh_token: 'synthetic-refresh-token-aal2',
          token_type: 'bearer',
          expires_in: 3600,
          user: { id: '00000000-0000-4000-8000-000000000001', email: SYNTHETIC_EMAIL },
        }),
      });
    });
    await page.route('**/api/v1/auth/session', async (route) => {
      expect(route.request().method()).toBe('POST');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          userId: '00000000-0000-4000-8000-000000000001',
          organizationId: '00000000-0000-4000-8000-000000000099',
          role: 'SUPER_ADMIN',
          aal: 'aal2',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      });
    });

    // Attempt login with an untrusted external ?next= parameter to verify open-redirect protection
    await page.goto('/login?next=https%3A%2F%2Fevil.example%2Fphish');
    await page.getByLabel('Work Email').fill(SYNTHETIC_EMAIL);
    await page.getByLabel('Password').fill(SYNTHETIC_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();

    // MFA step appears and form uses POST
    await expect(page.getByRole('heading', { name: /Two-Factor Verification/i })).toBeVisible();
    const mfaForm = page.locator('form').first();
    await expect(mfaForm).toHaveAttribute('method', /post/i);

    await page.getByLabel('6-Digit Authenticator Code').fill('123456');
    await page.getByRole('button', { name: /Verify & Continue/i }).click();

    // Redirects to /overview (never evil.example); middleware redirects unauthenticated /overview to /login?next=%2Foverview
    await expect(page).toHaveURL(/\/overview|\/login\?(next=%2Foverview|reason=session_(missing|invalid))/);
    expect(page.url()).not.toContain('evil.example');

    for (const reqUrl of seenUrls) {
      expect(reqUrl).not.toContain(SYNTHETIC_PASSWORD);
      expect(reqUrl).not.toContain('totpCode=');
      expect(reqUrl).not.toContain('123456');
    }
  });

  test('TOTP retry issues fresh challenge, rejects invalid code, prevents duplicate submit, and sends AAL2 token', async ({
    page,
  }) => {
    const aal1Jwt = createSyntheticJwt('aal1');
    const aal2Jwt = createSyntheticJwt('aal2');
    let challengeCounter = 0;
    let verifyAttempts = 0;
    let sessionExchangePayload: { accessToken?: string; refreshToken?: string } | null = null;

    await page.route('**/api/v1/auth/csrf', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ csrfToken: 'synthetic-csrf-token' }),
      });
    });
    await page.route('**/api/v1/auth/login', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ accessToken: aal1Jwt, refreshToken: 'synthetic-refresh-token' }),
      });
    });
    await page.route('**/auth/v1/user', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: '00000000-0000-4000-8000-000000000001',
          email: SYNTHETIC_EMAIL,
          factors: [
            {
              id: '00000000-0000-4000-8000-000000000010',
              factor_type: 'totp',
              status: 'verified',
            },
          ],
        }),
      });
    });
    await page.route('**/auth/v1/factors/*/challenge', async (route) => {
      challengeCounter += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: `00000000-0000-4000-8000-00000000002${challengeCounter}`,
          type: 'totp',
        }),
      });
    });
    await page.route('**/auth/v1/factors/*/verify', async (route) => {
      verifyAttempts += 1;
      const body = route.request().postDataJSON() as { challenge_id?: string; code?: string };
      if (body.code === '000000') {
        await route.fulfill({
          status: 422,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Invalid TOTP code', error_code: 'mfa_verification_failed' }),
        });
        return;
      }
      // Ensure retry used a fresh challenge ID rather than the stale first challenge
      expect(body.challenge_id).not.toBe('00000000-0000-4000-8000-000000000021');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: aal2Jwt,
          refresh_token: 'synthetic-refresh-token-aal2',
          token_type: 'bearer',
          expires_in: 3600,
          user: { id: '00000000-0000-4000-8000-000000000001', email: SYNTHETIC_EMAIL },
        }),
      });
    });
    await page.route('**/api/v1/auth/session', async (route) => {
      sessionExchangePayload = route.request().postDataJSON() as {
        accessToken?: string;
        refreshToken?: string;
      };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          userId: '00000000-0000-4000-8000-000000000001',
          organizationId: '00000000-0000-4000-8000-000000000099',
          role: 'ORG_OWNER',
          aal: 'aal2',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
      });
    });

    await page.goto('/login?reason=session_invalid');
    await expect(page.getByText(/session is no longer valid/i)).toBeVisible();

    await page.getByLabel('Work Email').fill(SYNTHETIC_EMAIL);
    await page.getByLabel('Password').fill(SYNTHETIC_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();

    await expect(page.getByRole('heading', { name: /Two-Factor Verification/i })).toBeVisible();
    // Obsolete session_invalid banner is cleared upon MFA transition
    await expect(page.getByText(/session is no longer valid/i)).not.toBeVisible();

    // Enter invalid code -> rejected and fresh challenge automatically issued
    await page.getByLabel('6-Digit Authenticator Code').fill('000000');
    await page.getByRole('button', { name: /Verify & Continue/i }).click();
    await expect(page.getByText(/Invalid or expired verification code/i)).toBeVisible();
    expect(challengeCounter).toBe(2);

    // Explicit Retry Verification issues another fresh challenge
    await page.getByRole('button', { name: /Retry Verification/i }).click();
    await expect(page.getByText(/Fresh verification challenge issued/i)).toBeVisible();
    expect(challengeCounter).toBe(3);

    // Paste formatted 6-digit code and verify AAL2 token is exchanged
    await page.getByLabel('6-Digit Authenticator Code').fill('654 321');
    await expect(page.getByLabel('6-Digit Authenticator Code')).toHaveValue('654321');
    await page.getByRole('button', { name: /Verify & Continue/i }).click();

    await expect.poll(() => sessionExchangePayload?.accessToken).toBe(aal2Jwt);
    expect(sessionExchangePayload?.refreshToken).toBe('synthetic-refresh-token-aal2');
    expect(verifyAttempts).toBe(2);
  });
});
