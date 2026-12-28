import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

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

function makeReport(trackingId: string) {
  return {
    schema_version: '1',
    investigation_id: 'inv-e2e-0001',
    generated_at: '2026-12-21T06:00:05Z',
    mode: 'model_backed',
    model: {
      provider: 'openai_compatible',
      model: 'gpt-4o-mini',
      tool_calls: [
        {
          tool_name: 'get_tracking_evidence',
          arguments: { tracking_id: trackingId },
          evidence_ref: 'ev-1',
          status: 'available',
          duration_ms: 18.4,
        },
      ],
    },
    tracking_id: trackingId,
    alert: {
      alert_id: 'alert-e2e-001',
      alert_type: 'STALE_TRACKING',
      summary: 'Tracking status has not progressed as expected for this shipment.',
      source: 'operator-console',
      triggered_at: '2026-12-21T06:00:00Z',
      last_seen_sequence: null,
      expected_max_age_seconds: null,
    },
    outcome: 'published_projection_trailing',
    last_observed_stage: 'outbox_published',
    evidence: [
      {
        ref_id: 'ev-1',
        source: 'tracking_evidence_api',
        tool_name: 'get_tracking_evidence',
        target: `/api/v1/tracking/${trackingId}/evidence`,
        status: 'available',
        http_status: 200,
        observed_at: '2026-12-21T06:00:02Z',
        collected_at: '2026-12-21T06:00:02.120Z',
        error_code: null,
        error_detail: null,
        data: {
          tracking_id: trackingId,
          shipment_id: '11111111-1111-4111-8111-111111111111',
          observed_at: '2026-12-21T06:00:02Z',
          accepted: {
            event_id: '22222222-2222-4222-8222-222222222222',
            sequence: 3,
            event_type: 'IN_TRANSIT',
            facility_id: 'BLR',
            correlation_id: '33333333-3333-4333-8333-333333333333',
            occurred_at: '2026-12-21T05:40:00Z',
            ingested_at: '2026-12-21T05:40:01Z',
            outbox: {
              outbox_id: '44444444-4444-4444-8444-444444444444',
              status: 'PUBLISHED',
              created_at: '2026-12-21T05:40:01Z',
              published_at: '2026-12-21T05:40:02Z',
              attempt_count: 1,
              stream_message_id: '1734759602000-0',
              last_error: null,
            },
          },
          projection: {
            event_id: '55555555-5555-4555-8555-555555555555',
            sequence: 2,
            event_type: 'PICKED_UP',
            facility_id: 'DEL',
            correlation_id: '33333333-3333-4333-8333-333333333333',
            occurred_at: '2026-12-21T05:35:00Z',
            ingested_at: '2026-12-21T05:35:01Z',
            projected_at: '2026-12-21T05:35:02Z',
          },
          comparison: {
            accepted_sequence: 3,
            projected_sequence: 2,
            projection_lag_events: 1,
            projection_caught_up: false,
          },
          redis_consumer_group: {
            scope: 'consumer_group_wide',
            status: 'unavailable',
            stream: 'causalchain:shipments:v1',
            consumer_group: 'tracking-projector-v1',
            pending_entries: null,
            lag: null,
            consumers: null,
            error: 'timeout',
          },
        },
      },
    ],
    findings: [
      {
        id: 'f-1',
        statement: 'Scan 3 was accepted and published, while tracking projection remains at scan 2.',
        certainty: 'observed',
        evidence_refs: ['ev-1'],
        field_paths: [
          'ev-1:status',
          'ev-1:data.comparison.projection_caught_up',
          'ev-1:data.redis_consumer_group.pending_entries',
        ],
      },
    ],
    alternative_explanations: [
      {
        id: 'alt-1',
        explanation: 'Consumer throughput may be delayed rather than halted.',
        why_not_proven: 'Redis consumer-group metrics were unavailable and no worker liveness exists.',
        evidence_refs: ['ev-1'],
        required_evidence: 'Direct worker liveness check and read-only worker logs.',
      },
    ],
    uncertainty_notes: [
      'Redis consumer-group metrics were unavailable (timeout); missing counts were preserved as null and not coerced to zero.',
      'No direct tracking-worker liveness observation is included in the collected evidence.',
    ],
    next_check: {
      action: 'Check tracking-worker status and recent logs in read-only mode.',
      rationale: 'Confirm whether the worker is actively consuming published stream entries.',
      evidence_refs: ['ev-1'],
      read_only: true,
    },
    safety: {
      read_only_tools_only: true,
      database_credentials_exposed_to_model: false,
      automatic_remediation_performed: false,
      allowed_tools: ['get_tracking_evidence'],
    },
  };
}

test('console investigation renders cited report, jumps to evidence record, and handles 503 MODEL_UNAVAILABLE', async ({
  page,
}) => {
  const requestedUrls: string[] = [];
  page.on('request', (req) => requestedUrls.push(req.url()));

  await page.route('**/api/v1/system/status', async (route) => {
    await route.fulfill({ status: 200, json: SYSTEM_STATUS_OK });
  });

  let callCount = 0;
  await page.route('**/api/v1/investigations', async (route) => {
    callCount += 1;
    if (callCount === 2) {
      await route.fulfill({
        status: 503,
        json: {
          detail: 'Investigation model is not configured.',
          error_code: 'MODEL_UNAVAILABLE',
        },
      });
      return;
    }
    const body = route.request().postDataJSON() as { tracking_id: string };
    await route.fulfill({ status: 200, json: makeReport(body.tracking_id) });
  });

  await page.goto('/console');
  await expect(page.locator('[data-status="healthy"]')).toBeVisible();
  await expect(page.locator('[data-investigation-state="idle"]')).toBeVisible();

  const idInput = page.getByLabel('Investigation Tracking ID');
  const alertInput = page.getByLabel('Alert wording');
  const idBox = await idInput.boundingBox();
  const alertBox = await alertInput.boundingBox();
  expect(idBox?.height ?? 999).toBeLessThan(60);
  expect(alertBox?.height ?? 999).toBeLessThan(60);

  await page.getByLabel('Investigation contract version').selectOption('1');
  await idInput.fill('CC-INV-001');
  await page.getByRole('button', { name: 'Investigate shipment' }).click();

  await expect(page.locator('[data-investigation-outcome="published_projection_trailing"]')).toBeVisible();
  await expect(
    page.getByText('Scan 3 was accepted and published, while tracking projection remains at scan 2.'),
  ).toBeVisible();
  await expect(page.getByText(/pending=null · lag=null · consumers=null/i)).toBeVisible();
  await expect(
    page.locator('[data-citation-raw="ev-1:status"]'),
  ).toContainText('ev-1:status = "available"');
  await expect(
    page.locator('[data-citation-raw="ev-1:data.comparison.projection_caught_up"]'),
  ).toContainText('ev-1:data.comparison.projection_caught_up = false');
  await expect(
    page.locator('[data-citation-raw="ev-1:data.redis_consumer_group.pending_entries"]'),
  ).toContainText('ev-1:data.redis_consumer_group.pending_entries = null');

  // Follow citation chip to evidence record
  await page.getByRole('button', { name: 'Jump to evidence ev-1' }).first().click();
  await expect(page.locator('[data-evidence-record="ev-1"]')).toHaveAttribute(
    'data-highlighted',
    'true',
  );
  await expect(page.locator('[data-evidence-record="ev-1"]')).toBeFocused();

  // Re-run fails with 503 MODEL_UNAVAILABLE -> preserves previous report with warning
  await page.getByRole('button', { name: 'Investigate shipment' }).click();
  await expect(page.locator('[data-investigation-error="model_unavailable"]')).toBeVisible();
  await expect(page.getByText('Investigation re-run failed — showing previous report')).toBeVisible();
  await expect(page.getByText('Previous report', { exact: true })).toBeVisible();

  const heavyAssets = requestedUrls.filter((u) => /SceneCanvas|three|gsap/i.test(u));
  expect(heavyAssets).toEqual([]);
});

test('console investigation layout has no horizontal overflow at 390x844 and 1366x768', async ({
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
    await page.route('**/api/v1/investigations', async (route) => {
      const body = route.request().postDataJSON() as { tracking_id: string };
      await route.fulfill({ status: 200, json: makeReport(body.tracking_id) });
    });
    await page.goto('/console');
    const idInput = page.getByLabel('Investigation Tracking ID');
  const alertInput = page.getByLabel('Alert wording');
  const idBox = await idInput.boundingBox();
  const alertBox = await alertInput.boundingBox();
  expect(idBox?.height ?? 999).toBeLessThan(60);
  expect(alertBox?.height ?? 999).toBeLessThan(60);

  await page.getByLabel('Investigation contract version').selectOption('1');
  await idInput.fill('CC-INV-001');
    await page.getByRole('button', { name: 'Investigate shipment' }).click();
    await expect(page.locator('[data-investigation-state="ready"]')).toBeVisible();
    await page.getByRole('button', { name: 'Review package' }).click();
    await expect(page.locator('[data-review-package="CC-INV-001"]')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow, `Overflow at ${viewport.width}x${viewport.height}`).toBe(false);
    await ctx.close();
  }
});

test('review package exports Markdown with zero extra calls and never exports A under B after B fails', async ({
  page,
}) => {
  const investigationBodies: string[] = [];

  await page.route('**/api/v1/system/status', async (route) => {
    await route.fulfill({ status: 200, json: SYSTEM_STATUS_OK });
  });
  await page.route('**/api/v1/investigations', async (route) => {
    const body = route.request().postDataJSON() as { tracking_id: string };
    investigationBodies.push(body.tracking_id);
    if (body.tracking_id === 'CC-SHIP-B') {
      await route.fulfill({
        status: 503,
        json: {
          detail: 'Investigation model is temporarily unavailable.',
          error_code: 'MODEL_UNAVAILABLE',
        },
      });
      return;
    }
    await route.fulfill({ status: 200, json: makeReport(body.tracking_id) });
  });

  await page.goto('/console');
  await page.getByLabel('Investigation contract version').selectOption('1');
  const idInput = page.getByLabel('Investigation Tracking ID');
  await idInput.fill('CC-SHIP-A');
  await page.getByRole('button', { name: 'Investigate shipment' }).click();
  await expect(page.locator('[data-investigation-outcome="published_projection_trailing"]')).toBeVisible();

  await page.getByRole('button', { name: 'Review package' }).click();
  const pkgPanel = page.locator('[data-review-package="CC-SHIP-A"]');
  await expect(pkgPanel).toBeVisible();
  await expect(pkgPanel).toContainText('11111111-1111-4111-8111-111111111111');
  await expect(pkgPanel).toContainText('Not a remediation proposal');
  await pkgPanel.getByText('Alert & Model Provenance').click();
  await expect(pkgPanel).toContainText('alert-e2e-001');
  await expect(pkgPanel).toContainText('operator-console');

  const downloadA = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Markdown' }).click();
  const fileA = await downloadA;
  expect(fileA.suggestedFilename()).toBe('causalchain-review-CC-SHIP-A-inv-e2e-0001.md');
  const pathA = await fileA.path();
  const markdownA = pathA ? await readFile(pathA, 'utf8') : '';
  expect(markdownA).toContain('# CausalChain Review Package — CC-SHIP-A');
  expect(markdownA).toContain('## Next Read-Only Check (Verification Step)');
  expect(markdownA).toContain('## Remediation Proposal');
  expect(markdownA).toContain('## Alert & Model Provenance');
  expect(markdownA).toContain('- **Alert ID:** `alert-e2e-001`');
  expect(markdownA).not.toContain('**Provider attempts:**');
  expect(investigationBodies).toEqual(['CC-SHIP-A']);

  // Now investigate B and force B to fail.
  await idInput.fill('CC-SHIP-B');
  await page.getByRole('button', { name: 'Investigate shipment' }).click();
  await expect(page.getByText('Investigation for CC-SHIP-B failed — no report generated')).toBeVisible();
  await expect(pkgPanel).toBeHidden();
  await expect(page.getByText('Previous report (CC-SHIP-A)')).toBeVisible();
  expect(investigationBodies).toEqual(['CC-SHIP-A', 'CC-SHIP-B']);

  // Reopening and exporting stays bound exclusively to CC-SHIP-A, never CC-SHIP-B.
  await page.getByRole('button', { name: 'Review package (CC-SHIP-A)' }).click();
  await expect(page.locator('[data-review-package="CC-SHIP-A"]')).toContainText(
    'Bound to CC-SHIP-A.',
  );

  const downloadAfterFail = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Markdown (CC-SHIP-A)' }).click();
  const fileAfterFail = await downloadAfterFail;
  expect(fileAfterFail.suggestedFilename()).toBe('causalchain-review-CC-SHIP-A-inv-e2e-0001.md');
  expect(fileAfterFail.suggestedFilename()).not.toContain('CC-SHIP-B');
  const pathAfterFail = await fileAfterFail.path();
  const markdownAfterFail = pathAfterFail ? await readFile(pathAfterFail, 'utf8') : '';
  expect(markdownAfterFail).toContain('CC-SHIP-A');
  expect(markdownAfterFail).not.toContain('CC-SHIP-B');
  expect(investigationBodies).toEqual(['CC-SHIP-A', 'CC-SHIP-B']);
});

test('review package details and downloaded Markdown match source tool_calls and attempt error_code=null with zero duration preserved', async ({
  page,
}) => {
  const sourceReport = makeReport('CC-PROV-001');
  sourceReport.model = {
    provider: 'nvidia_nemotron',
    model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    tool_calls: [
      {
        tool_name: 'get_tracking_evidence',
        arguments: { tracking_id: 'CC-PROV-001' },
        evidence_ref: 'ev-1',
        status: 'available',
        duration_ms: 0,
      },
    ],
    attempts: [
      {
        provider: 'gemini',
        model: 'gemini-3.8-flash',
        status: 'failed',
        error_code: 'http_429',
        duration_ms: 0,
      },
      {
        provider: 'nvidia_nemotron',
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        status: 'accepted',
        error_code: null,
        duration_ms: 1420.5,
      },
    ],
    total_deadline_seconds: 60,
    elapsed_ms: 0,
  } as typeof sourceReport.model;

  let investigationCalls = 0;
  await page.route('**/api/v1/system/status', async (route) => {
    await route.fulfill({ status: 200, json: SYSTEM_STATUS_OK });
  });
  await page.route('**/api/v1/investigations', async (route) => {
    investigationCalls += 1;
    await route.fulfill({ status: 200, json: sourceReport });
  });

  await page.goto('/console');
  await page.getByLabel('Investigation contract version').selectOption('1');
  await page.getByLabel('Investigation Tracking ID').fill('CC-PROV-001');
  await page.getByRole('button', { name: 'Investigate shipment' }).click();
  await expect(page.locator('[data-investigation-state="ready"]')).toBeVisible();
  expect(investigationCalls).toBe(1);

  await page.getByRole('button', { name: 'Review package' }).click();
  const details = page.locator('[data-package-details="true"]');
  await details.getByText('Alert & Model Provenance').click();

  const expectedCall = sourceReport.model.tool_calls[0]!;
  const callArgs = JSON.stringify(expectedCall.arguments);
  const toolCallItem = details.locator('[data-tool-call-item="true"]');
  await expect(toolCallItem).toHaveCount(1);
  await expect(toolCallItem).toContainText(expectedCall.tool_name);
  await expect(toolCallItem).toContainText(callArgs);
  await expect(toolCallItem).toContainText(expectedCall.evidence_ref);
  await expect(toolCallItem).toContainText(`(${expectedCall.status})`);
  await expect(toolCallItem).toContainText('0\u00a0ms');

  const attemptsRow = details.locator('[data-package-attempts="true"]');
  await expect(attemptsRow).toContainText(
    'gemini/gemini-3.8-flash: failed (error_code=http_429) · 0\u00a0ms',
  );
  await expect(attemptsRow).toContainText(
    'nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b: accepted (error_code=null) · 1,420.5\u00a0ms',
  );

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Markdown' }).click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  const markdown = downloadPath ? await readFile(downloadPath, 'utf8') : '';

  expect(markdown).toContain(
    `\`${expectedCall.tool_name}\` args=\`${callArgs}\` → \`${expectedCall.evidence_ref}\` (\`${expectedCall.status}\`) — \`0 ms\``,
  );
  expect(markdown).toContain(
    '`gemini/gemini-3.8-flash`: `failed` (error_code=`http_429`) — `0 ms`',
  );
  expect(markdown).toContain(
    '`nvidia_nemotron/nvidia/nemotron-3.5-lightning-30b-a3b`: `accepted` (error_code=`null`) — `1,420.5 ms`',
  );
  expect(investigationCalls).toBe(1);
});
