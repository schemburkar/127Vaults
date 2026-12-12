// Serve the actual portal assets against loopback synthetic review data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createAdminReview, reviewRecords } from './admin-review.mjs';
import { createManageReview } from './manage-review.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
const executablePath = process.env.VAULTS_BROWSER_EXECUTABLE;
const admin = await createAdminReview(0);
let manage, browser;
const now = Date.now(), day = 86400000;
const fixture = reviewRecords(now)[1];
const older = new Date(now - 4 * day).toISOString(), recent = now - day;
const expiry = new Date(now + 20 * day).toISOString();
const rows = [
  { ...fixture, contactName: 'Activated', email: 'activated@example.invalid', receivedAt: recent, activatedAt: new Date(now - day / 2).toISOString(),
    expiresAt: expiry, issuerLicenseStatus: 'verified', activationEvidence: 'recorded' },
  { ...fixture, id: '2'.repeat(64), contactName: 'Approved', email: 'approved@example.invalid', receivedAt: String(recent - 1000), approvedAt: older,
    installationId: null, issuerLicenseStatus: 'none', activationEvidence: 'none', setupLinkIssuedAt: older, setupLinkExpiresAt: expiry },
  { ...fixture, id: '3'.repeat(64), contactName: 'Legacy', email: 'legacy@example.invalid', receivedAt: older,
    issuerLicenseStatus: 'unverified', activationEvidence: 'recorded', previewRolloverAvailable: true },
  { ...fixture, id: '4'.repeat(64), contactName: 'Replaced', email: 'replaced@example.invalid', receivedAt: 'invalid',
    installationId: null, replacementReady: true, retiredInstallations: [{ retiredAt: older }] },
  { ...fixture, id: '5'.repeat(64), contactName: 'New', email: 'new@example.invalid', receivedAt: null, state: 'requested',
    installationId: null, billingStatus: null, canPreviewInvitation: false },
];

try {
  manage = await createManageReview(0);
  browser = await chromium.launch({ ...(executablePath ? { executablePath } : { channel: process.env.VAULTS_BROWSER_CHANNEL || 'msedge' }), headless: true });
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.route('**/*', route => {
      const origin = new URL(route.request().url()).origin;
      return [admin.origin, manage.origin].includes(origin) ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => { if (response.status() >= 400) errors.push(response.status() + ' ' + new URL(response.url()).pathname); });
    await page.route(admin.origin + '/api/access-admin/requests', route => route.fulfill({ json: { requests: rows } }));
    const checkWidth = async name => {
      const layout = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        protruding: [...document.querySelectorAll('body *')].filter(item => !item.closest('.request-table-wrap')
          && item.getBoundingClientRect().right > innerWidth + 1).slice(0, 12).map(item => item.className || item.tagName),
      }));
      assert.ok(layout.width <= width + 1, name + ' overflows ' + width + 'px: ' + JSON.stringify(layout));
    };
    const names = () => page.locator('.workspace-table tbody .record-identity strong').allTextContents();
    const rowNamed = name => page.locator('.workspace-table tbody tr').filter({ has: page.getByText(name, { exact: true }) });

    await page.goto(admin.origin + '/access-admin');
    try { await rowNamed('Activated').waitFor(); }
    catch (error) { throw Error('Could not open Access Requests: ' + JSON.stringify({ errors, body: await page.locator('body').innerText() }), { cause: error }); }
    assert.deepEqual(await names(), ['Activated', 'Approved', 'Legacy', 'Replaced', 'New']);
    await page.getByRole('button', { name: 'Requested', exact: true }).press('Enter');
    assert.deepEqual(await names(), ['Legacy', 'Approved', 'Activated', 'Replaced', 'New']);
    assert.match(await rowNamed('Replaced').textContent(), /Invalid timestamp/);
    assert.match(await rowNamed('New').textContent(), /Time unavailable/);
    assert.equal(await page.getByRole('region', { name: 'Requests table' }).getAttribute('tabindex'), '0');
    await checkWidth('Access Requests');
    const openApproved = rowNamed('Approved').getByRole('button', { name: 'Open approved@example.invalid' });
    await openApproved.press('Enter');
    const trail = page.locator('.request-journey');
    await trail.getByText('Installer setup link issued', { exact: false }).waitFor();
    assert.equal(await trail.locator('time').count(), 3);
    assert.match(await trail.textContent(), /Installation start is unreported/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Open approved@example.invalid');

    await page.goto(admin.origin + '/subscriptions');
    await rowNamed('Legacy').getByText('Preview license eligible').waitFor();
    await checkWidth('Subscriptions');
    assert.match(await rowNamed('Approved').textContent(), /active.*No license issued.*No server activated/i);
    assert.match(await rowNamed('Replaced').textContent(), /Previous license retired.*Replacement pending/);
    assert.match(await rowNamed('Activated').textContent(), /Current license.*Activation recorded/);
    await rowNamed('Legacy').getByRole('button', { name: 'Open legacy@example.invalid' }).click();
    await page.getByRole('heading', { name: 'Billing and server status' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Review access request' }).getAttribute('href'), '/access-admin?request=' + rows[2].id);

    await page.goto(manage.origin + '/setup-guide');
    await page.getByRole('heading', { name: 'Set up with the installer' }).waitFor();
    assert.equal(await page.locator('#manual-setup').evaluate(node => node.open), false);
    await page.getByRole('link', { name: 'browser certificate instructions' }).click();
    await page.getByRole('heading', { name: 'Trust the private HTTPS certificate' }).waitFor();
    assert.equal(await page.locator('#manual-setup').evaluate(node => node.open), true);
    await page.goto(manage.origin + '/setup-guide#macos');
    await page.getByRole('heading', { name: 'Experimental Intel Mac setup' }).waitFor();
    await checkWidth('Setup Guide');

    await page.goto(manage.origin + '/portal?review=email');
    await page.getByRole('button', { name: 'Subscriptions & access', exact: true }).click();
    await page.getByRole('link', { name: 'Manage subscription', exact: true }).click();
    const replace = page.getByRole('link', { name: 'Replace server', exact: true });
    assert.match(await replace.getAttribute('href'), /&action=replace$/);
    await replace.click();
    const confirm = page.getByRole('checkbox', { name: /confirm this server is lost or retired/ });
    await confirm.waitFor();
    assert.equal(await confirm.isChecked(), false);
    assert.equal(await page.locator('#trial-manual').evaluate(node => node.open), false);
    assert.equal(await page.locator('#replacement-heading').evaluate(node => node === document.activeElement), true);
    await checkWidth('Replacement page');
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log('Access Requests, Subscriptions, Setup Guide anchors, and Manage replacement passed at 1440, 390 and 320 pixels.');
} finally {
  await browser?.close();
  await manage?.close();
  await admin.close();
}
