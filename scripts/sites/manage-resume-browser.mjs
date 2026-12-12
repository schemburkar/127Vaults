// Exercise signed-in Manage with the local review session and synthetic responses.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createManageReview } from './manage-review.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
const review = await createManageReview(0);
const browser = await chromium.launch({ executablePath: process.env.VAULTS_BROWSER_EXECUTABLE });
const expiry = new Date(Date.now() + 30 * 86400000).toISOString();
const account = {
  id: 'a'.repeat(64), plan: 'personal', kind: 'personal-purchase', state: 'approved',
  billingStatus: 'active', paidThrough: expiry, installationId: null, maxUsers: 5,
  setupAvailable: true, createdAt: new Date().toISOString(),
};
const installationId = '12345678-1234-4234-8234-123456789abc';
try {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let row = account, unavailable = false;
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== review.origin) return route.abort();
      if (url.pathname === '/api/customer/me') return route.fulfill({ json: {
        scope: 'email', email: 'alex@example.invalid', requests: [row], cloudTenants: [],
      } });
      if (url.pathname === '/api/billing/' + row.id) {
        assert.equal(route.request().method(), 'GET');
        if (unavailable) return route.fulfill({ status: 503, json: {} });
        return route.fulfill({ json: {
          status: row.billingStatus, plan: 'personal-annual', paidThrough: expiry,
          hasSubscription: true, hasCustomerPortal: true, accessReady: true,
          hasLicense: Boolean(row.installationId), cancelAtPeriodEnd: row.cancelAtPeriodEnd,
          settlement: { state: 'settled_discounted', amount: 0, normalAmount: 2000, discountAmount: 2000, currency: 'USD' },
        } });
      }
      return route.continue();
    });
    const overview = page.locator('#manage-overview');
    const dialog = page.getByRole('dialog');
    const capture = async name => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (await dialog.isVisible()) assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
      if (process.env.MANAGE_SCREENSHOTS && width !== 320) {
        await page.screenshot({ path: process.env.MANAGE_SCREENSHOTS + '/' + name + '-' + width + '.png' });
      }
    };
    const home = async () => {
      await page.goto(review.origin + '/portal?review=email');
      await overview.waitFor();
    };
    const subscriptions = page.getByRole('button', { name: 'Subscriptions & access', exact: true });
    const trigger = page.getByRole('link', { name: 'Manage subscription', exact: true });
    async function open() {
      await subscriptions.click();
      await trigger.press('Enter');
      await dialog.locator('#billing-state').getByText(/Active|Cancellation scheduled|unavailable/).waitFor();
      assert.ok(await dialog.getByRole('button', { name: 'Close' }).evaluate(node => node === document.activeElement));
    }
    await home();
    await overview.getByText('Download installer').waitFor();
    await capture('setup');
    await open();
    assert.match(await dialog.innerText(), /No server activated/);
    assert.match(await dialog.innerText(), /Amount due for this period.*0\.00/);
    await capture('billing');
    await page.keyboard.press('Tab');
    assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)));
    await dialog.locator('#cancel').press('Enter');
    await page.getByRole('button', { name: 'Keep unchanged' }).click();
    await page.waitForFunction(() => document.activeElement.id === 'cancel');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate(node => node === document.activeElement));
    await page.getByRole('button', { name: 'Overview' }).click();
    row = { ...account, installationId, expiresAt: expiry, cancelAtPeriodEnd: true };
    await overview.getByText('Refresh activation status').click();
    await overview.getByText('Get Desktop').waitFor();
    await open();
    assert.match(await dialog.innerText(), /Access ends/);
    assert.match(await dialog.innerText(), /Bound to server/);
    assert.equal(await dialog.locator('#cancel').isVisible(), false);
    await capture('bound');
    await dialog.getByRole('button', { name: 'Close' }).click();
    unavailable = true;
    await open();
    await dialog.getByText('Billing details unavailable').waitFor();
    assert.equal(await dialog.locator('#controls').isVisible(), false);
    assert.match(await dialog.innerText(), /Bound to server/);
    row = { ...account, replacementReady: true, expiresAt: expiry };
    await home();
    await overview.getByText('Set up the replacement').waitFor();
    row = { ...account, state: 'purchase_pending', setupAvailable: false };
    await home();
    await overview.getByText('Review subscription').waitFor();
    assert.equal(await overview.getByText('Download installer').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Manage setup, recovery states and billing drawer passed at 1440, 390 and 320 pixels.');
} finally {
  await browser.close();
  await review.close();
}
