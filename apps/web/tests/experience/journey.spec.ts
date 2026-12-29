import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

// The scanner writes to the isolated Compose stack configured for this suite.
test('a console pickup reaches the customer timeline and the same shipment evidence', async ({ page }) => {
  const id = 'CC-E2E-' + randomUUID().slice(0, 12).toUpperCase();
  await page.goto('/');
  await expect(page.locator('#hero-title')).toBeVisible();
  await page.locator('header a[href="/console"]').click();
  await expect(page.locator('[data-pipeline-board="live"]')).toBeVisible();
  await page.getByRole('button', { name: 'Add shipment', exact: true }).click();
  const form = page.getByRole('complementary', { name: 'Shipments' }).locator('form');
  await form.locator('[name="tracking_id"]').fill(id);
  await form.locator('[name="origin_facility"]').selectOption('DEL');
  await form.locator('[name="destination_facility"]').selectOption('MAA');
  const create = page.waitForResponse(r => r.url().endsWith('/scanner/api/v1/shipments'));
  await form.getByRole('button', { name: 'Add shipment', exact: true }).click();
  expect((await create).status()).toBe(201);
  const selected = page.locator('[data-shipment-id="' + id + '"]');
  const pickup = page.waitForResponse(r => r.url().endsWith('/shipments/' + id + '/events'));
  await selected.locator('[data-scan="PICKED_UP"]').click();
  expect((await pickup).status()).toBe(201);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/track');
  await page.locator('#tracking-id-input').fill(id);
  await page.locator('#tracking-id-input').press('Enter');
  await expect(page.locator('[data-shipment-status="PICKED_UP"]')).toBeVisible();
  await expect(page.getByTestId('tracking-timeline').locator('[data-sequence]')).toHaveCount(2);
  await expect(page.locator('[data-sequence="2"]')).toContainText('Picked up');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('link', { name: 'Inspect in Live Console' }).click();
  await expect(page.locator('[data-evidence-state="ready"]')).toContainText(id);
  await expect(page.locator('[data-evidence-state="ready"]')).toContainText('Projection matches accepted scan 2');
});

test('unknown tracking IDs stay unknown when the customer returns to the console', async ({ page }) => {
  const id = 'CC-MISSING-' + randomUUID().slice(0, 8).toUpperCase();
  await page.goto('/track/' + id);
  await expect(page.locator('[data-tracking-state="not_found"]')).toContainText(id);
  await page.locator('header a[href^="/console"]').click();
  await expect(page.locator('[data-evidence-state="not_found"]')).toBeVisible();
  await expect(page.locator('[data-evidence-state="ready"]')).toHaveCount(0);
});
