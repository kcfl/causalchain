import { expect, test } from '@playwright/test';

// Optional live backend integration test: run with CAUSALCHAIN_LIVE_API=1 when FastAPI is running.
test.skip(
  process.env.CAUSALCHAIN_LIVE_API !== '1',
  'Skipped unless CAUSALCHAIN_LIVE_API=1 and backend is running on configured proxy target.',
);

test('live backend returns valid readiness state on /console', async ({ page }) => {
  await page.goto('/console');
  await expect(page.locator('[data-status]')).toHaveAttribute(
    'data-status',
    /^(healthy|degraded)$/,
    { timeout: 10_000 },
  );
});
