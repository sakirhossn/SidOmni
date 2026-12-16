import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const VIEWPORTS = [
  { name: 'mobile-360', width: 360, height: 800 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'laptop-1024', width: 1024, height: 768 },
  { name: 'desktop-1440', width: 1440, height: 900 },
] as const;

test.describe('SidOmni Phase 01.1 Auth Protection, UI, Theme, Responsive & WCAG 2.2 AA', () => {
  test('unauthenticated access to /overview redirects to /login', async ({ page }) => {
    await page.goto('/overview');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('heading', { name: /Sign in to SidOmni/i })).toBeVisible();
  });

  test('forged/fake session cookies cannot bypass server-side /overview protection', async ({
    page,
    context,
  }) => {
    await context.addCookies([
      {
        name: 'sidomni_access_token',
        value: 'forged-invalid-jwt-token',
        domain: 'localhost',
        path: '/',
      },
      {
        name: 'sidomni_org_id',
        value: '11111111-1111-4111-8111-111111111111',
        domain: 'localhost',
        path: '/',
      },
    ]);

    await page.goto('/overview');
    await expect(page).toHaveURL(/\/login\?reason=session_invalid/);
    await expect(page.getByRole('status')).toContainText(/no longer valid/i);
  });

  test('login page passes WCAG 2.2 AA and supports keyboard navigation & theme switching', async ({
    page,
  }) => {
    await page.goto('/login');

    const lightAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(lightAxe.violations).toEqual([]);

    const themeBtn = page.getByRole('button', { name: /switch theme/i });
    await themeBtn.click();
    await expect(page.locator('html')).toHaveClass(/light/);
    await themeBtn.click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.waitForTimeout(250);

    const darkAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(darkAxe.violations).toEqual([]);

    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Work Email')).toBeVisible();
  });

  for (const vp of VIEWPORTS) {
    test(`public auth pages responsive layout and WCAG 2.2 AA at ${vp.name} (${vp.width}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });

      await page.goto('/login');
      const loginAxe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(loginAxe.violations).toEqual([]);
      await page.screenshot({
        path: `test-results/screenshots/login-${vp.name}.png`,
        fullPage: true,
      });

      await page.goto('/onboarding');
      const onboardAxe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(onboardAxe.violations).toEqual([]);

      await page.goto('/reset-password');
      const resetAxe = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(resetAxe.violations).toEqual([]);
    });
  }

  test('Phase 02 protected routes redirect unauthenticated users to /login', async ({ page }) => {
    for (const route of ['/catalogue', '/inventory', '/locations', '/imports']) {
      await page.goto(route);
      await expect(page).toHaveURL(/\/login/);
    }
  });
});
