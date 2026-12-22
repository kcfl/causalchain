import { expect, test } from '@playwright/test';

const SYSTEM_STATUS_OK = {
  application: 'causalchain-api',
  version: '0.1.0',
  timestamp: '2026-12-21T06:00:00Z',
  ready: true,
  status: 'ready',
  uptime_seconds: 95,
  dependencies: {
    postgres: { status: 'healthy', latency_ms: 1.8 },
    redis: { status: 'healthy', latency_ms: 0.6 },
  },
};

function makeEvidence(
  trackingId: string,
  opts?: { acceptedSeq?: number; projectedSeq?: number; occurredAt?: string; redisUnavailable?: boolean },
) {
  const acceptedSeq = opts?.acceptedSeq ?? 3;
  const projectedSeq = opts?.projectedSeq ?? 2;
  const occurredAt = opts?.occurredAt ?? '2026-12-21T05:40:00Z';
  const caughtUp = projectedSeq >= acceptedSeq;
  return {
    tracking_id: trackingId,
    shipment_id: '11111111-1111-4111-8111-111111111111',
    observed_at: '2026-12-21T05:45:00Z',
    accepted: {
      event_id: '22222222-2222-4222-8222-222222222222',
      sequence: acceptedSeq,
      event_type: 'IN_TRANSIT',
      facility_id: 'BLR',
      correlation_id: '33333333-3333-4333-8333-333333333333',
      occurred_at: occurredAt,
      ingested_at: '2026-12-21T05:40:01Z',
      outbox: {
        outbox_id: '44444444-4444-4444-8444-444444444444',
        status: 'PUBLISHED',
        created_at: '2026-12-21T05:40:01Z',
        published_at: '2026-12-21T05:40:02Z',
        attempt_count: 1,
        stream_message_id: '1734759601250-0',
        last_error: null,
      },
    },
    projection: {
      event_id: caughtUp
        ? '22222222-2222-4222-8222-222222222222'
        : '55555555-5555-4555-8555-555555555555',
      sequence: projectedSeq,
      event_type: caughtUp ? 'IN_TRANSIT' : 'PICKED_UP',
      facility_id: caughtUp ? 'BLR' : 'DEL',
      correlation_id: '33333333-3333-4333-8333-333333333333',
      occurred_at: caughtUp ? occurredAt : '2026-12-21T05:35:00Z',
      ingested_at: '2026-12-21T05:35:01Z',
      projected_at: '2026-12-21T05:35:02Z',
    },
    comparison: {
      accepted_sequence: acceptedSeq,
      projected_sequence: projectedSeq,
      projection_lag_events: Math.max(0, acceptedSeq - projectedSeq),
      projection_caught_up: caughtUp,
    },
    redis_consumer_group: opts?.redisUnavailable
      ? {
          scope: 'consumer_group_wide',
          status: 'unavailable',
          stream: 'causalchain:shipments:v1',
          consumer_group: 'tracking-projector-v1',
          pending_entries: null,
          lag: null,
          consumers: null,
          error: 'unavailable',
        }
      : {
          scope: 'consumer_group_wide',
          status: 'available',
          stream: 'causalchain:shipments:v1',
          consumer_group: 'tracking-projector-v1',
          pending_entries: 0,
          lag: caughtUp ? 0 : 1,
          consumers: 1,
          error: null,
        },
  };
}

test('console evidence lookup distinguishes lagging scan, preserves observation on refresh failure, and handles old matched shipment', async ({
  page,
}) => {
  const requestedUrls: string[] = [];
  page.on('request', (req) => requestedUrls.push(req.url()));

  await page.route('**/api/v1/system/status', async (route) => {
    await route.fulfill({ status: 200, json: SYSTEM_STATUS_OK });
  });

  let lagCalls = 0;
  await page.route('**/api/v1/tracking/CC-LAG-001/evidence', async (route) => {
    lagCalls += 1;
    if (lagCalls === 2) {
      await route.fulfill({
        status: 503,
        json: {
          detail: 'Tracking evidence is temporarily unavailable.',
          error_code: 'DATABASE_UNAVAILABLE',
        },
      });
    } else if (lagCalls >= 3) {
      await route.fulfill({
        status: 200,
        json: makeEvidence('CC-LAG-001', { acceptedSeq: 3, projectedSeq: 3 }),
      });
    } else {
      await route.fulfill({
        status: 200,
        json: makeEvidence('CC-LAG-001', { acceptedSeq: 3, projectedSeq: 2 }),
      });
    }
  });

  await page.route('**/api/v1/tracking/CC-OLD-001/evidence', async (route) => {
    await route.fulfill({
      status: 200,
      json: makeEvidence('CC-OLD-001', {
        acceptedSeq: 3,
        projectedSeq: 3,
        occurredAt: '2020-02-01T10:00:00Z',
      }),
    });
  });

  await page.goto('/console');
  await expect(page.locator('[data-status="healthy"]')).toBeVisible();
  await expect(page.locator('[data-evidence-state="idle"]')).toBeVisible();

  await page.getByLabel('Tracking ID', { exact: true }).fill('CC-LAG-001');
  await page.getByRole('button', { name: 'Inspect evidence' }).click();
  await expect(page).toHaveURL(/\/console\?tracking=CC-LAG-001$/);
  await expect(
    page.getByText('Scan 3 was accepted and published. Tracking currently shows scan 2.'),
  ).toBeVisible();
  await expect(page.getByText(/No direct worker liveness observation/i)).toBeVisible();

  // Refresh fails with 503 -> preserves previous evidence with timestamp & unavailable list
  await page.getByRole('button', { name: 'Refresh evidence' }).click();
  await expect(page.locator('[data-evidence-refresh-failed="true"]')).toBeVisible();
  await expect(page.getByText(/Last successful observation:/i)).toBeVisible();
  await expect(page.getByText(/Unavailable on refresh:/i)).toBeVisible();
  await expect(
    page.getByText('Scan 3 was accepted and published. Tracking currently shows scan 2.'),
  ).toBeVisible();

  // Recovery clears warning and catches up
  await page.getByRole('button', { name: 'Refresh evidence' }).click();
  await expect(page.locator('[data-evidence-refresh-failed="true"]')).toHaveCount(0);
  await expect(page.locator('[data-evidence-badge="healthy"]')).toHaveText('Caught up');

  // Old shipment whose sequences match gets NO lag warning
  await page.getByLabel('Tracking ID', { exact: true }).fill('CC-OLD-001');
  await page.getByRole('button', { name: 'Inspect evidence' }).click();
  await expect(page.getByText('Projection matches accepted scan 3.')).toBeVisible();
  await expect(page.locator('[data-evidence-badge="healthy"]')).toHaveText('Caught up');

  const heavyAssets = requestedUrls.filter((u) => /SceneCanvas|three|gsap/i.test(u));
  expect(heavyAssets).toEqual([]);
});

test('console evidence layout has no horizontal overflow at 390x844 and 1366x768', async ({
  browser,
}) => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1366, height: 768 },
  ]) {
    const ctx = await browser.newContext({ viewport });
    const page = await ctx.newPage();
    await page.route('**/api/v1/system/status', async (route) => {
      await route.fulfill({ status: 200, json: SYSTEM_STATUS_OK });
    });
    await page.route('**/api/v1/tracking/CC-LAG-001/evidence', async (route) => {
      await route.fulfill({
        status: 200,
        json: makeEvidence('CC-LAG-001', { acceptedSeq: 3, projectedSeq: 2, redisUnavailable: true }),
      });
    });
    await page.goto('/console?tracking=CC-LAG-001');
    await expect(page.locator('[data-evidence-partial="true"]')).toBeVisible({ timeout: 10_000 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow, `Overflow at ${viewport.width}x${viewport.height}`).toBe(false);
    await ctx.close();
  }
});
