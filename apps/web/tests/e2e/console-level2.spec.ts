import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = process.env.CAUSALCHAIN_SHOT_DIR ?? '';

const SYSTEM_STATUS_OK = {
  application: 'causalchain-api',
  version: '0.1.0',
  timestamp: '2026-12-28T10:00:00Z',
  ready: true,
  status: 'ready',
  uptime_seconds: 215,
  dependencies: {
    postgres: { status: 'healthy', latency_ms: 1.9 },
    redis: { status: 'healthy', latency_ms: 0.7 },
  },
};

function makeV2IncidentReport(trackingId: string) {
  return {
    schema_version: '2',
    investigation_id: 'inv-l2-demo-0001',
    generated_at: '2026-12-28T10:00:18Z',
    mode: 'model_backed',
    model: {
      provider: 'nvidia_nemotron',
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      tool_calls: [
        {
          tool_name: 'get_tracking_evidence',
          arguments: { tracking_id: trackingId },
          evidence_ref: 'ev-1',
          status: 'available',
          duration_ms: 24.6,
        },
      ],
      attempts: [
        {
          provider: 'nvidia_nemotron',
          model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
          status: 'accepted',
          error_code: null,
          duration_ms: 18420.2,
        },
      ],
      total_deadline_seconds: 60,
      elapsed_ms: 18444.8,
      usage: { prompt_tokens: null, completion_tokens: null, total_tokens: null },
    },
    tracking_id: trackingId,
    alert: {
      alert_id: 'alert-l2-demo-001',
      alert_type: 'STALE_TRACKING',
      summary: 'Tracking status has not progressed as expected for this shipment.',
      source: 'operator-console',
      triggered_at: '2026-12-28T10:00:00Z',
      last_seen_sequence: 1,
      expected_max_age_seconds: 900,
    },
    outcome: 'published_projection_trailing',
    last_observed_stage: 'outbox_published',
    classification: 'incident',
    severity: 'high',
    failure_domain: 'tracking-projection',
    confidence: {
      level: 'medium',
      score: 0.72,
      explanation:
        'Accepted scan #2 is PUBLISHED while projection remains at #1; worker liveness is not observed.',
    },
    timeline: [
      {
        id: 'tl-1',
        timestamp: '2026-12-28T09:58:10Z',
        component: 'scanner',
        kind: 'observed',
        summary: 'Scan #2 (PICKED_UP · DEL) accepted and stored in shipment_events.',
        evidence_refs: ['ev-1'],
      },
      {
        id: 'tl-2',
        timestamp: '2026-12-28T09:58:12Z',
        component: 'outbox-publisher',
        kind: 'observed',
        summary: 'Outbox row marked PUBLISHED to causalchain:shipments:v1.',
        evidence_refs: ['ev-1'],
      },
      {
        id: 'tl-3',
        timestamp: '2026-12-28T10:00:03Z',
        component: 'tracking-worker',
        kind: 'hypothesis',
        summary: 'Worker may be paused or stalled; no direct liveness check is available.',
        evidence_refs: ['ev-1'],
      },
    ],
    primary_diagnosis: 'Scan #2 is published in the outbox while tracking remains at scan #1.',
    causal_chain: [
      {
        id: 'cc-1',
        component: 'scanner',
        description: 'Accepted scan #2 atomically with outbox row.',
        status: 'observed',
        evidence_refs: ['ev-1'],
      },
      {
        id: 'cc-2',
        component: 'outbox-publisher',
        description: 'Published scan #2 to Redis Streams.',
        status: 'observed',
        evidence_refs: ['ev-1'],
      },
      {
        id: 'cc-3',
        component: 'tracking-worker',
        description: 'Liveness unobserved; projection still at scan #1.',
        status: 'unknown',
        evidence_refs: ['ev-1'],
      },
    ],
    evidence: [
      {
        ref_id: 'ev-1',
        source: 'tracking_evidence_api',
        tool_name: 'get_tracking_evidence',
        target: `/api/v1/tracking/${trackingId}/evidence`,
        status: 'available',
        http_status: 200,
        observed_at: '2026-12-28T10:00:03Z',
        collected_at: '2026-12-28T10:00:03.080Z',
        error_code: null,
        error_detail: null,
        data: {
          tracking_id: trackingId,
          shipment_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          observed_at: '2026-12-28T10:00:03Z',
          accepted: {
            event_id: '22222222-2222-4222-8222-222222222222',
            sequence: 2,
            event_type: 'PICKED_UP',
            facility_id: 'DEL',
            correlation_id: '33333333-3333-4333-8333-333333333333',
            occurred_at: '2026-12-28T09:58:10Z',
            ingested_at: '2026-12-28T09:58:10.500Z',
            outbox: {
              outbox_id: '44444444-4444-4444-8444-444444444444',
              status: 'PUBLISHED',
              created_at: '2026-12-28T09:58:10.500Z',
              published_at: '2026-12-28T09:58:12Z',
              attempt_count: 1,
              stream_message_id: '1766915892000-0',
              last_error: null,
            },
          },
          projection: {
            event_id: '55555555-5555-4555-8555-555555555555',
            sequence: 1,
            event_type: 'SHIPMENT_CREATED',
            facility_id: 'DEL',
            correlation_id: '33333333-3333-4333-8333-333333333333',
            occurred_at: '2026-12-28T09:50:00Z',
            ingested_at: '2026-12-28T09:50:00.500Z',
            projected_at: '2026-12-28T09:50:01Z',
          },
          comparison: {
            accepted_sequence: 2,
            projected_sequence: 1,
            projection_lag_events: 1,
            projection_caught_up: false,
          },
          redis_consumer_group: {
            scope: 'consumer_group_wide',
            status: 'available',
            stream: 'causalchain:shipments:v1',
            consumer_group: 'tracking-projector-v1',
            pending_entries: 0,
            lag: 1,
            consumers: 1,
            error: null,
          },
        },
      },
    ],
    findings: [
      {
        id: 'f-1',
        statement:
          'Accepted sequence 2 is ahead of projected sequence 1 (lag=1). Outbox status is PUBLISHED.',
        certainty: 'observed',
        evidence_refs: ['ev-1'],
        field_paths: [
          'ev-1:data.comparison.accepted_sequence',
          'ev-1:data.comparison.projected_sequence',
          'ev-1:data.accepted.outbox.status',
        ],
      },
    ],
    alternative_explanations: [
      {
        id: 'alt-1',
        explanation: 'The tracking worker may be paused or stalled.',
        why_not_proven: 'Direct worker liveness is not reported by the evidence API.',
        evidence_refs: ['ev-1'],
        required_evidence: 'Read-only tracking-worker health status and recent logs.',
      },
    ],
    uncertainty_notes: [
      'No direct tracking-worker liveness observation is included in the collected evidence.',
    ],
    next_check: {
      action: 'Inspect tracking-worker status and recent logs in read-only mode.',
      rationale: 'Confirm whether consumer progress stopped or slowed.',
      evidence_refs: ['ev-1'],
      read_only: true,
    },
    recommendation: {
      status: 'proposed',
      withheld_reason: null,
      proposed_actions: [
        {
          id: 'act-1',
          title: 'Inspect tracking-worker logs (read-only)',
          description: 'Capture recent consumer errors before deciding on any manual recovery.',
          target_component: 'tracking-worker',
          read_only_instruction: 'docker compose logs --tail=100 tracking-worker',
        },
        {
          id: 'act-2',
          title: 'Verify stream lag progression',
          description: 'Confirm whether group-wide lag=1 is draining or stuck.',
          target_component: 'redis-streams',
          read_only_instruction: null,
        },
      ],
      justification:
        'Publication succeeded, so manual verification should focus on the tracking consumer before any state change.',
      prerequisites: ['Read-only operator access to tracking-worker logs'],
      expected_impact: 'No service impact during inspection.',
      affected_components: ['tracking-worker', 'redis-streams'],
      risks_and_mitigations: [
        {
          risk: 'Restarting before log capture hides root cause',
          mitigation: 'Save log snapshot prior to any manual operator action',
        },
      ],
      validation_checklist: [
        'Confirm worker consumer is active in tracking-projector-v1',
        'Verify tracking projection reaches scan #2 with zero duplicates',
      ],
      success_criteria: ['projected_sequence equals accepted_sequence (2/2)'],
      rollback_conditions: ['Manual recovery causes duplicate errors or lag growth'],
      rollback_procedure: ['Stop manual change and escalate with captured evidence package'],
      evidence_refs: ['ev-1'],
      requires_human_approval: true,
      executed: false,
    },
    safety: {
      read_only_tools_only: true,
      database_credentials_exposed_to_model: false,
      automatic_remediation_performed: false,
      allowed_tools: ['get_tracking_evidence'],
    },
  };
}

test('Level 2 operator journey at 1920x1080, 1366x768, and 390x844 (fixture preview + screenshots)', async ({
  browser,
}) => {
  const captureShots = Boolean(SCREENSHOT_DIR);
  if (captureShots) {
    await mkdir(SCREENSHOT_DIR, { recursive: true });
  }

  for (const vp of [
    { width: 1920, height: 1080, tag: '1920x1080' },
    { width: 1366, height: 768, tag: '1366x768' },
    { width: 390, height: 844, tag: '390x844' },
  ]) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      reducedMotion: vp.tag === '390x844' ? 'reduce' : 'no-preference',
      acceptDownloads: true,
    });
    const page = await ctx.newPage();

    let invPosts = 0;
    await page.route('**/api/v1/system/status', async (route) => {
      await route.fulfill({ status: 200, json: SYSTEM_STATUS_OK });
    });
    await page.route('**/api/v1/investigations', async (route) => {
      invPosts += 1;
      const body = route.request().postDataJSON() as { tracking_id: string };
      await route.fulfill({ status: 200, json: makeV2IncidentReport(body.tracking_id) });
    });

    await page.goto('/console');
    await expect(page.locator('[data-status="healthy"]')).toBeVisible();
    await page.getByLabel('Investigation Tracking ID').fill('CC-L2-DEMO-001');
    await page.getByRole('button', { name: 'Investigate shipment' }).click();

    await expect(page.locator('[data-incident-summary="true"]')).toBeVisible();
    await expect(page.locator('[data-causal-timeline="true"]')).toBeVisible();
    await expect(page.locator('[data-recommendation-state="proposed"]')).toBeVisible();
    await expect(page.locator('[data-human-review-gate="pending"]')).toBeVisible();
    await expect(page.locator('[data-token-total="true"]')).toHaveText('Unavailable');

    // Verify no mutating remediation controls exist
    await expect(
      page.getByRole('button', { name: /execute fix|apply changes|restart worker/i }),
    ).toHaveCount(0);

    // Jump from timeline to evidence
    await page.locator('#stage-timeline').getByRole('button', { name: 'Jump to evidence ev-1' }).first().click();
    await expect(page.locator('[data-evidence-record="ev-1"]')).toBeFocused();

    // Confirm local-only human approval decision
    await page.getByLabel(/Reviewer comments/i).fill('Reviewed evidence; capture worker logs before manual action.');
    await page.getByRole('button', { name: 'Record review decision…' }).click();
    await expect(page.locator('[data-review-confirm="true"]')).toBeVisible();
    await page.getByRole('button', { name: 'Confirm decision' }).click();
    await expect(page.locator('[data-review-status="approved"]')).toHaveText('Approved recommendation');

    // Zero extra model calls for JSON & Markdown export
    const [jsonDl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export JSON' }).click(),
    ]);
    const [mdDl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export Markdown' }).click(),
    ]);
    expect(invPosts).toBe(1);

    const jsonPath = await jsonDl.path();
    const mdPath = await mdDl.path();
    expect(jsonPath).toBeTruthy();
    expect(mdPath).toBeTruthy();
    const jsonContent = JSON.parse(await readFile(jsonPath!, 'utf-8')) as {
      review_decision: { decision: string; persistence: string; comment: string };
      safety: { approval_records_human_decision_only: boolean };
    };
    expect(jsonContent.review_decision.decision).toBe('approved');
    expect(jsonContent.review_decision.persistence).toBe('local_only');
    expect(jsonContent.safety.approval_records_human_decision_only).toBe(true);
    const mdContent = await readFile(mdPath!, 'utf-8');
    expect(mdContent).toContain('Approved recommendation (`approved`)');
    expect(mdContent).toContain('local_only');

    // Assert zero horizontal overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow).toBe(false);

    if (captureShots) {
      if (vp.tag === '1920x1080') {
        await page.locator('#stage-alert').scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(SCREENSHOT_DIR, '01_summary_1920x1080.png'), fullPage: false });
        await page.locator('#stage-recommendation').scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(SCREENSHOT_DIR, '02_recommendation_1920x1080.png'), fullPage: false });
        await page.locator('#stage-human-review').scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(SCREENSHOT_DIR, '03_human_review_1920x1080.png'), fullPage: false });
      } else if (vp.tag === '1366x768') {
        await page.screenshot({ path: join(SCREENSHOT_DIR, '04_full_journey_1366x768.png'), fullPage: true });
      } else {
        await page.locator('#stage-human-review').scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(SCREENSHOT_DIR, '05_mobile_review_390x844.png'), fullPage: false });
      }
    }

    await ctx.close();
  }
});
