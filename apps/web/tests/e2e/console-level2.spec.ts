import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = process.env.CAUSALCHAIN_SHOT_DIR ?? '';
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = resolve(THIS_DIR, '../../src/test-fixtures/level2');

const SYSTEM_STATUS_OK = {
  application: 'causalchain-api',
  version: '0.1.0',
  timestamp: '2026-12-28T10:20:00Z',
  ready: true,
  status: 'ready',
  uptime_seconds: 215,
  dependencies: {
    postgres: { status: 'healthy', latency_ms: 1.9 },
    redis: { status: 'healthy', latency_ms: 0.7 },
  },
};

test('Level 2 operator journey at 1920x1080, 1366x768, and 390x844 (published v2 fixture)', async ({
  browser,
}) => {
  const captureShots = Boolean(SCREENSHOT_DIR);
  if (captureShots) {
    await mkdir(SCREENSHOT_DIR, { recursive: true });
  }

  const workerUnreachable = JSON.parse(
    await readFile(join(FIXTURE_DIR, 'incident_worker_unreachable.json'), 'utf-8'),
  ) as { tracking_id: string; evidence: { data?: unknown }[] };
  const pipelineHealthFixture = workerUnreachable.evidence[1]?.data;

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
    await page.route('**/api/v1/pipeline/health', async (route) => {
      await route.fulfill({ status: 200, json: pipelineHealthFixture });
    });
    await page.route('**/api/v2/investigations', async (route) => {
      invPosts += 1;
      await route.fulfill({ status: 200, json: workerUnreachable });
    });

    await page.goto('/console');
    await expect(page.locator('[data-status="healthy"]')).toBeVisible();
    await expect(page.locator('[data-pipeline-board="live"]')).toBeVisible();
    await expect(page.locator('[data-station="Tracking worker"]')).toHaveAttribute('data-tone', 'stop');
    await expect(page.locator('[data-station="Tracking worker"]')).toContainText('Unreachable');
    await page.getByLabel('Investigation Tracking ID').fill(workerUnreachable.tracking_id);
    await page.getByRole('button', { name: 'Investigate shipment' }).click();

    await expect(page.locator('[data-incident-summary="true"]')).toBeVisible();
    await expect(page.locator('[data-causal-timeline="true"]')).toBeVisible();
    await expect(page.locator('[data-recommendation-state="proposed"]')).toBeVisible();
    await expect(page.locator('[data-human-review-gate="pending"]')).toBeVisible();
    await expect(page.locator('[data-token-total="true"]')).toHaveText('2260');

    if (captureShots && vp.tag === '1920x1080') {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(SCREENSHOT_DIR, '00_pipeline_board_1920x1080.png'),
        fullPage: false,
      });
    }

    // Verify no mutating remediation controls exist
    await expect(
      page.getByRole('button', { name: /execute fix|apply changes|restart worker/i }),
    ).toHaveCount(0);

    // Jump from timeline to pipeline-health evidence record ev-2
    await page
      .locator('#stage-timeline')
      .getByRole('button', { name: 'Jump to evidence ev-2' })
      .first()
      .click();
    await expect(page.locator('[data-evidence-record="ev-2"]')).toBeFocused();

    // Confirm local-only human approval decision
    await page
      .getByLabel(/Reviewer comments/i)
      .fill('Verified worker probe unreachable; capture logs before manual recovery.');
    await page.getByRole('button', { name: 'Record review decision…' }).click();
    await expect(page.locator('[data-review-confirm="true"]')).toBeVisible();
    await page.getByRole('button', { name: 'Confirm decision' }).click();
    await expect(page.locator('[data-review-status="approved"]')).toHaveText(
      'Approved recommendation',
    );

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
      approval_package: { execution_allowed: boolean; status: string };
      safety: { approval_records_human_decision_only: boolean };
    };
    expect(jsonContent.review_decision.decision).toBe('approved');
    expect(jsonContent.review_decision.persistence).toBe('local_only');
    expect(jsonContent.approval_package.execution_allowed).toBe(false);
    expect(jsonContent.safety.approval_records_human_decision_only).toBe(true);
    const mdContent = await readFile(mdPath!, 'utf-8');
    expect(mdContent).toContain('Approved recommendation (`approved`)');
    expect(mdContent).toContain('local_only');
    expect(mdContent).toContain('execution_allowed=`false`');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow).toBe(false);

    if (captureShots) {
      if (vp.tag === '1920x1080') {
        await page.locator('#stage-alert').scrollIntoViewIfNeeded();
        await page.screenshot({
          path: join(SCREENSHOT_DIR, '01_v2_summary_1920x1080.png'),
          fullPage: false,
        });
        await page.locator('#stage-recommendation').scrollIntoViewIfNeeded();
        await page.screenshot({
          path: join(SCREENSHOT_DIR, '02_v2_recommendation_1920x1080.png'),
          fullPage: false,
        });
        await page.locator('#stage-human-review').scrollIntoViewIfNeeded();
        await page.screenshot({
          path: join(SCREENSHOT_DIR, '03_v2_human_review_1920x1080.png'),
          fullPage: false,
        });
      } else if (vp.tag === '1366x768') {
        await page.screenshot({
          path: join(SCREENSHOT_DIR, '04_v2_full_journey_1366x768.png'),
          fullPage: true,
        });
      } else {
        await page.locator('#stage-human-review').scrollIntoViewIfNeeded();
        await page.screenshot({
          path: join(SCREENSHOT_DIR, '05_v2_mobile_review_390x844.png'),
          fullPage: false,
        });
      }
    }

    await ctx.close();
  }
});
