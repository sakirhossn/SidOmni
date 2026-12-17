import { createRequire } from 'node:module';
import path from 'node:path';

interface MinimalPlaywrightPage {
  route(url: string, handler: (route: { abort(): Promise<void>; request(): { url(): string } }) => Promise<void> | void): Promise<void>;
  setContent(html: string, options?: { waitUntil?: 'load' | 'domcontentloaded' }): Promise<void>;
  pdf(options?: { format?: string; printBackground?: boolean; margin?: Record<string, string> }): Promise<Buffer>;
}

interface MinimalPlaywrightContext {
  newPage(): Promise<MinimalPlaywrightPage>;
  close(): Promise<void>;
}

interface MinimalPlaywrightBrowser {
  newContext(options?: { javaScriptEnabled?: boolean; offline?: boolean }): Promise<MinimalPlaywrightContext>;
  close(): Promise<void>;
}

interface MinimalPlaywrightModule {
  chromium: {
    launch(options?: { headless?: boolean; args?: string[] }): Promise<MinimalPlaywrightBrowser>;
  };
}

function loadPlaywright(): MinimalPlaywrightModule {
  const req = createRequire(__filename);
  const candidates = [
    process.cwd(),
    path.resolve(process.cwd(), '../..'),
    path.resolve(__dirname, '../../../../..'),
  ];
  for (const pkg of ['playwright-core', 'playwright', '@playwright/test']) {
    try {
      const resolved = req.resolve(pkg, { paths: candidates });
      return req(resolved) as MinimalPlaywrightModule;
    } catch {
      // Try next candidate package
    }
  }
  throw new Error('Playwright runtime (playwright-core) is not installed');
}

/**
 * Renders sanitized local HTML to a PDF buffer using headless Chromium with all
 * external and internal network access strictly blocked (offline + route abort + JS disabled).
 */
export async function renderSanitizedHtmlToPdf(
  html: string,
  options?: { onBlockedRequest?: (url: string) => void },
): Promise<Buffer> {
  const pw = loadPlaywright();
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() || undefined;
  const browser = await pw.chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      offline: true,
    });
    try {
      const page = await context.newPage();
      await page.route('**/*', async (route) => {
        const url = route.request().url();
        if (url === 'about:blank' || url.startsWith('data:text/html')) {
          // Only allow the initial blank document; abort everything else
        }
        options?.onBlockedRequest?.(url);
        await route.abort();
      });
      await page.setContent(html, { waitUntil: 'domcontentloaded' });
      return await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '16mm', right: '14mm', bottom: '16mm', left: '14mm' },
      });
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}
