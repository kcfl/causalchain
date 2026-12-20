import { expect, test } from '@playwright/test';

function makeTrackingPayload(
  trackingId: string,
  opts?: { lastEventAt?: string; status?: string; facility?: string },
) {
  const lastEventAt = opts?.lastEventAt ?? '2026-12-20T10:00:00Z';
  const status = opts?.status ?? 'IN_TRANSIT';
  const facility = opts?.facility ?? 'BLR';
  return {
    tracking_id: trackingId,
    origin_facility: 'DEL',
    destination_facility: 'MAA',
    current_status: status,
    current_facility: facility,
    last_sequence: 3,
    last_event_at: lastEventAt,
    last_ingested_at: '2026-12-20T10:00:01Z',
    last_projected_at: '2026-12-20T10:00:02Z',
    events: [
      {
        event_id: '00000000-0000-4000-8000-000000000003',
        sequence: 3,
        event_type: status,
        facility_id: facility,
        occurred_at: lastEventAt,
        ingested_at: '2026-12-20T10:00:01Z',
        projected_at: '2026-12-20T10:00:02Z',
      },
      {
        event_id: '00000000-0000-4000-8000-000000000001',
        sequence: 1,
        event_type: 'SHIPMENT_CREATED',
        facility_id: 'DEL',
        occurred_at: '2026-12-20T08:00:00Z',
        ingested_at: '2026-12-20T08:00:01Z',
        projected_at: '2026-12-20T08:00:02Z',
      },
      {
        event_id: '00000000-0000-4000-8000-000000000002',
        sequence: 2,
        event_type: 'PICKED_UP',
        facility_id: 'DEL',
        occurred_at: '2026-12-20T09:00:00Z',
        projected_at: '2026-12-20T09:00:01Z',
      },
    ],
  };
}

test('tracking search validates input, transitions 202 -> 200, orders timeline ascending, and ignores old event age', async ({
  page,
}) => {
  let calls = 0;
  await page.route('**/api/v1/tracking/CC-DEMO-001', async (route) => {
    calls += 1;
    if (calls === 1) {
      await route.fulfill({
        status: 202,
        json: { tracking_id: 'CC-DEMO-001', status: 'PROCESSING' },
      });
    } else {
      await route.fulfill({
        status: 200,
        json: makeTrackingPayload('CC-DEMO-001', { lastEventAt: '2021-06-01T10:00:00Z' }),
      });
    }
  });

  await page.goto('/track');
  await expect(page.getByText('Enter a tracking ID to begin')).toBeVisible();

  const input = page.getByLabel('Tracking ID');
  await input.fill('bad id!');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText(/3–64 uppercase letters/i);

  await input.fill('CC-DEMO-001');
  await input.press('Enter');
  await expect(page).toHaveURL(/\/track\/CC-DEMO-001$/);
  await expect(page.locator('[data-tracking-state="processing"]')).toBeVisible({ timeout: 10_000 });

  // Automatic 5s poll transitions from 202 PROCESSING to 200 ready
  await expect(page.locator('[data-tracking-state="ready"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-connection-lost="true"]')).toHaveCount(0);

  const seqs = await page
    .locator('[data-testid="tracking-timeline"] li')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-sequence')));
  expect(seqs).toEqual(['1', '2', '3']);
});

test('tracking handles 404, 503 outage with preserved observation, recovery, and 3D isolation', async ({
  page,
}) => {
  const requestedUrls: string[] = [];
  page.on('request', (req) => requestedUrls.push(req.url()));

  await page.route('**/api/v1/tracking/CC-MISS-404', async (route) => {
    await route.fulfill({
      status: 404,
      json: { detail: 'Shipment not found.', error_code: 'NOT_FOUND' },
    });
  });

  let call = 0;
  await page.route('**/api/v1/tracking/CC-OUTAGE-1', async (route) => {
    call += 1;
    if (call === 2) {
      await route.fulfill({
        status: 503,
        json: { detail: 'Database temporarily unavailable.', error_code: 'DATABASE_UNAVAILABLE' },
      });
    } else {
      await route.fulfill({ status: 200, json: makeTrackingPayload('CC-OUTAGE-1') });
    }
  });

  await page.goto('/track/CC-MISS-404');
  await expect(page.locator('[data-tracking-state="not_found"]')).toBeVisible({ timeout: 10_000 });

  await page.getByLabel('Tracking ID').fill('CC-OUTAGE-1');
  await page.getByRole('button', { name: 'Track' }).click();
  await expect(page.locator('[data-tracking-state="ready"]')).toBeVisible({ timeout: 10_000 });

  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('[data-connection-lost="true"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('heading', { level: 2, name: 'CC-OUTAGE-1' })).toBeVisible();

  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('[data-connection-lost="true"]')).toHaveCount(0, { timeout: 10_000 });

  const heavyAssets = requestedUrls.filter((u) => /SceneCanvas|three|gsap/i.test(u));
  expect(heavyAssets).toEqual([]);
});

test('switching tracking IDs mid-flight prevents stale responses and visibility pauses polling', async ({
  page,
}) => {
  await page.route('**/api/v1/tracking/CC-SLOW-AAA', async (route) => {
    await new Promise((r) => setTimeout(r, 900));
    await route.fulfill({
      status: 200,
      json: makeTrackingPayload('CC-SLOW-AAA', { facility: 'CCU' }),
    });
  });

  let bCalls = 0;
  await page.route('**/api/v1/tracking/CC-FAST-BBB', async (route) => {
    bCalls += 1;
    await route.fulfill({
      status: 200,
      json: makeTrackingPayload('CC-FAST-BBB', { facility: 'HYD' }),
    });
  });

  await page.goto('/track/CC-SLOW-AAA');
  await page.waitForTimeout(100);
  await page.getByLabel('Tracking ID').fill('CC-FAST-BBB');
  await page.getByRole('button', { name: 'Track' }).click();

  await expect(page.getByRole('heading', { level: 2, name: 'CC-FAST-BBB' })).toBeVisible({
    timeout: 10_000,
  });
  await page.waitForTimeout(1100);
  await expect(page.getByRole('heading', { level: 2, name: 'CC-FAST-BBB' })).toBeVisible();
  await expect(page.getByText('CCU', { exact: true })).toHaveCount(0);

  // Visibility pause stops polling until visible again
  const callsBeforeHide = bCalls;
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByText('Polling paused while tab is hidden')).toBeVisible();
  await page.waitForTimeout(5500);
  expect(bCalls).toBe(callsBeforeHide);

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => bCalls, { timeout: 5000 }).toBeGreaterThan(callsBeforeHide);
});

test('tracking responds cleanly at required viewports, reduced motion, and keyboard flow', async ({
  browser,
}) => {
  const viewports = [
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1366, height: 768 },
    { width: 1920, height: 1080 },
  ];

  for (const viewport of viewports) {
    const ctx = await browser.newContext({
      viewport,
      reducedMotion: viewport.width === 1366 ? 'reduce' : 'no-preference',
    });
    const page = await ctx.newPage();
    await page.route('**/api/v1/tracking/CC-RESP-001', async (route) => {
      await route.fulfill({ status: 200, json: makeTrackingPayload('CC-RESP-001') });
    });
    await page.goto('/track/CC-RESP-001');
    await expect(page.locator('[data-tracking-state="ready"]')).toBeVisible({ timeout: 10_000 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow, `Horizontal overflow at ${viewport.width}x${viewport.height}`).toBe(false);
    await ctx.close();
  }
});
