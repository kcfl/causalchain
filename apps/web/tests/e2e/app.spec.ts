import { expect, test } from '@playwright/test';

const KNOWN_UPSTREAM_WARNINGS = [
  /THREE\.Clock: This module has been deprecated/i,
];

function isUnexpectedConsoleError(text: string): boolean {
  if (KNOWN_UPSTREAM_WARNINGS.some((pattern) => pattern.test(text))) {
    return false;
  }
  return true;
}

test('landing loads, PAX renders, pointer/click reactions work, and console navigation works', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && isUnexpectedConsoleError(msg.text())) {
      errors.push(msg.text());
    }
  });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/');

  await expect(page.getByRole('heading', { level: 1, name: 'CAUSALCHAIN' })).toBeVisible();
  await expect(page.getByText('Every failure leaves a trail.')).toBeVisible();

  const canvas = page.locator('canvas');
  await expect(canvas).toBeVisible({ timeout: 15_000 });

  // Wait for entrance animation to settle
  await page.waitForTimeout(1600);

  // Move pointer across viewport and click PAX state controls
  await page.mouse.move(900, 320);
  await page.waitForTimeout(250);
  await page.mouse.move(400, 480);
  await page.waitForTimeout(250);

  await page.getByRole('button', { name: 'Curious' }).click();
  await expect(page.getByRole('button', { name: 'Curious' })).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(400);

  // No horizontal overflow at 1366x768
  const overflowDesktop = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflowDesktop).toBe(false);

  // Navigate to console via CTA
  await page.getByRole('link', { name: 'Open Live Console' }).first().click();
  await expect(page).toHaveURL(/\/console$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Investigation Console' })).toBeVisible();
  await expect(page.getByText('Disconnected')).toBeVisible({ timeout: 10_000 });

  // Filter out the expected browser fetch error message when backend is stopped on :8000
  const unexpected = errors.filter(
    (e) => !/Failed to load resource.*50[0234]|ERR_CONNECTION_REFUSED/i.test(e),
  );
  expect(unexpected).toEqual([]);
});

test('direct /console reload works without downloading Three.js or GSAP chunks', async ({ page }) => {
  const requestedUrls: string[] = [];
  page.on('request', (req) => requestedUrls.push(req.url()));

  await page.goto('/console');
  await expect(page.getByRole('heading', { level: 1, name: 'Investigation Console' })).toBeVisible();
  await expect(page.getByText('Disconnected')).toBeVisible({ timeout: 10_000 });

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Investigation Console' })).toBeVisible();
  await expect(page.getByText('Disconnected')).toBeVisible({ timeout: 10_000 });

  const heavyAssets = requestedUrls.filter((url) =>
    /three-vendor|gsap-vendor|SceneCanvas|bricolage-grotesque/i.test(url),
  );
  expect(heavyAssets).toEqual([]);
});

test('reduced motion renders cleanly and WebGL fallback works when getContext returns null', async ({
  browser,
}) => {
  const reducedCtx = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    reducedMotion: 'reduce',
  });
  const reducedPage = await reducedCtx.newPage();
  await reducedPage.goto('/');
  await expect(reducedPage.getByText(/Reduced motion active/i)).toBeVisible({ timeout: 15_000 });
  await reducedCtx.close();

  const noWebglCtx = await browser.newContext({
    viewport: { width: 1366, height: 768 },
  });
  const noWebglPage = await noWebglCtx.newPage();
  await noWebglPage.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type: string, ...args: unknown[]) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        return null;
      }
      return orig.apply(this, [type, ...args] as Parameters<typeof orig>);
    } as typeof HTMLCanvasElement.prototype.getContext;
  });
  await noWebglPage.goto('/');
  await expect(noWebglPage.getByTestId('pax-fallback')).toBeVisible({ timeout: 10_000 });
  await expect(noWebglPage.getByText(/2D fallback active/i)).toBeVisible();
  await noWebglCtx.close();
});

test('mobile viewport 390x844 has no horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'CAUSALCHAIN' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});
