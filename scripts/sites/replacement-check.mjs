import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createManageReview } from './manage-review.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const app = await createManageReview(0);
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const retirements = [];
  page.on('request', request => {
    if (request.url().endsWith('/retire-installation')) retirements.push(request);
  });
  await page.goto(app.origin + '/portal?review=email');
  await page.locator('button[data-view="subscriptions"]').click();
  await page.locator('#portal-requests a[href^="/billing"]').first().click();
  await page.getByRole('link', { name: 'Replace server' }).click();
  await page.waitForSelector('#replacement-retired:focus');
  assert.equal(await page.locator('#trial-manual').getAttribute('open') !== null, true);
  assert.equal(await page.locator('#replacement-retired').isChecked(), false);
  await page.locator('#replacement-request button').click();
  assert.equal(retirements.length, 0);
  const destination = page.url() + '&action=replace';
  await page.route('**/api/trials/*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), expiresAt: new Date(0).toISOString() } });
  });
  await page.goto(destination);
  await page.waitForSelector('#replacement-status:focus');
  assert.equal(await page.locator('#replacement-request').isVisible(), false);
  assert.equal(retirements.length, 0);
  console.log('Manage replacement focus, required confirmation and expired licence passed.');
} finally {
  await browser.close();
  await app.close();
}
