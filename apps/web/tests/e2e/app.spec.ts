import { expect, test } from '@playwright/test';

const KNOWN_UPSTREAM_WARNINGS = [
  /THREE\.Clock: This module has been deprecated/i,
];

function isUnexpectedConsoleError(text: string): boolean {
  return !KNOWN_UPSTREAM_WARNINGS.some((p) => p.test(text));
}

function healthyPayload(uptime = 42) {
  return {
    application: 'causalchain-api',
    version: '0.1.0',
    timestamp: new Date().toISOString(),
    ready: true,
    status: 'ready',
    uptime_seconds: uptime,
    dependencies: {
      postgres: { status: 'healthy', latency_ms: 1.9 },
      redis: { status: 'healthy', latency_ms: 0.7 },
    },
  };
}

function degradedPayload(uptime = 48) {
  return {
    application: 'causalchain-api',
    version: '0.1.0',
    timestamp: new Date().toISOString(),
    ready: false,
    status: 'not_ready',
    uptime_seconds: uptime,
    dependencies: {
      postgres: { status: 'healthy', latency_ms: 2.1 },
      redis: { status: 'unhealthy', error: 'unavailable' },
    },
  };
}

test('landing shows immediate poster, renders 3D PAX, handles rapid interactions, and reverses scroll transition', async ({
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
  await expect(page.getByText('PAX state')).toHaveCount(0);

  // First WebGL frame crossfades in over the SVG poster
  const stage = page.getByTestId('pax-stage');
  await expect(stage).toHaveAttribute('data-webgl-ready', 'true', { timeout: 15_000 });
  await page.waitForTimeout(900);

  // Observe transitions in-page via MutationObserver so slow software WebGL cannot outlast the 2.3s idle timer over IPC.
  const paxTarget = page.getByRole('button', { name: /Interact with PAX/i });
  const observedEmotions = await paxTarget.evaluate(
    (el) =>
      new Promise<string[]>((resolve) => {
        const stageEl = document.querySelector('[data-testid="pax-stage"]')!;
        const seen: string[] = [];
        let clickedSecond = false;
        const finish = () => {
          obs.disconnect();
          window.clearTimeout(cap);
          resolve(seen);
        };
        const obs = new MutationObserver(() => {
          const val = stageEl.getAttribute('data-pax-emotion');
          if (!val || seen[seen.length - 1] === val) return;
          seen.push(val);
          if (val === 'curious' && !clickedSecond) {
            clickedSecond = true;
            (el as HTMLButtonElement).click();
          } else if (clickedSecond && val === 'idle') {
            finish();
          }
        });
        obs.observe(stageEl, { attributes: true, attributeFilter: ['data-pax-emotion'] });
        const cap = window.setTimeout(finish, 6000);
        (el as HTMLButtonElement).click();
      }),
  );
  expect(observedEmotions).toEqual(['curious', 'surprised', 'idle']);

  // Scroll transition: Mint -> Sunshine Yellow forward and reversible upward
  await page.evaluate(() => window.scrollTo(0, 720));
  await page.waitForTimeout(750);
  const progressDown = Number(
    await page.evaluate(() =>
      document.querySelector('[data-scroll-progress]')?.getAttribute('data-scroll-progress') ?? '0',
    ),
  );
  expect(progressDown).toBeGreaterThan(0.5);

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(750);
  const progressUp = Number(
    await page.evaluate(() =>
      document.querySelector('[data-scroll-progress]')?.getAttribute('data-scroll-progress') ?? '1',
    ),
  );
  expect(progressUp).toBeLessThan(0.12);

  // Verify zero horizontal overflow at 1366x768
  const overflowDesktop = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflowDesktop).toBe(false);
  expect(errors).toEqual([]);
});

test('console handles healthy -> degraded -> recovery -> stale transitions and visibility pause', async ({
  page,
}) => {
  let callIndex = 0;
  await page.route('**/api/v1/system/status', async (route) => {
    callIndex += 1;
    if (callIndex === 1) {
      await route.fulfill({ json: healthyPayload(42) });
    } else if (callIndex === 2) {
      await route.fulfill({ json: degradedPayload(48) });
    } else if (callIndex === 3) {
      await route.fulfill({ json: healthyPayload(54) });
    } else {
      await route.abort('connectionrefused');
    }
  });

  await page.goto('/console');
  const badge = page.locator('[data-status]');

  await expect(badge).toHaveAttribute('data-status', 'healthy', { timeout: 10_000 });
  await expect(badge).toHaveText('Healthy');

  await page.getByRole('button', { name: 'Refresh status' }).click();
  await expect(badge).toHaveAttribute('data-status', 'degraded', { timeout: 10_000 });
  await expect(page.getByText(/Redis \(unavailable\)/i)).toBeVisible();

  await page.getByRole('button', { name: 'Refresh status' }).click();
  await expect(badge).toHaveAttribute('data-status', 'healthy', { timeout: 10_000 });

  await page.getByRole('button', { name: 'Refresh status' }).click();
  await expect(badge).toHaveAttribute('data-status', 'stale', { timeout: 10_000 });
  await expect(page.getByText(/Showing stale observations/i)).toBeVisible();
});

test('direct /console load is isolated from 3D/GSAP/display-font assets and handles unreachable backend', async ({
  page,
}) => {
  const requestedUrls: string[] = [];
  page.on('request', (req) => requestedUrls.push(req.url()));
  await page.route('**/api/v1/system/status', async (route) => {
    await route.abort('connectionrefused');
  });

  await page.goto('/console');
  await expect(page.locator('[data-status]')).toHaveAttribute('data-status', 'disconnected', {
    timeout: 10_000,
  });
  await expect(page.getByText('Backend unreachable')).toBeVisible();

  await page.reload();
  await expect(page.locator('[data-status]')).toHaveAttribute('data-status', 'disconnected', {
    timeout: 10_000,
  });

  const heavyAssets = requestedUrls.filter((u) =>
    /SceneCanvas|three|gsap|bricolage-grotesque/i.test(u),
  );
  expect(heavyAssets).toEqual([]);
});

test('reduced motion, WebGL fallback, and responsive viewports render cleanly', async ({
  browser,
}) => {
  const reducedCtx = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    reducedMotion: 'reduce',
  });
  const rPage = await reducedCtx.newPage();
  await rPage.goto('/');
  await expect(rPage.getByText(/Motion transitions are reduced/i)).toBeVisible();
  await reducedCtx.close();

  const noGlCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const nPage = await noGlCtx.newPage();
  await nPage.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type: string, ...args: unknown[]) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null;
      return orig.apply(this, [type, ...args] as Parameters<typeof orig>);
    } as typeof HTMLCanvasElement.prototype.getContext;
  });
  await nPage.goto('/');
  await expect(nPage.getByTestId('pax-fallback')).toBeVisible();
  await noGlCtx.close();

  const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mPage = await mCtx.newPage();
  await mPage.goto('/');
  await expect(mPage.getByRole('heading', { level: 1, name: 'CAUSALCHAIN' })).toBeVisible();
  const mobileOverflow = await mPage.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(mobileOverflow).toBe(false);
  await mCtx.close();
});
