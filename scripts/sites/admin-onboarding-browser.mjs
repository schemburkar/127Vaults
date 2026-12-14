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

    const checkSetupGuide = async () => {
      await page.goto(manage.origin + '/setup-guide');
      await page.getByRole('heading', { name: 'Set up with the installer' }).waitFor();
      const guideNav = page.getByRole('navigation', { name: 'Installer guide' });
      await guideNav.getByRole('link', { name: /Choose apps and access/ }).click();
      await page.getByText('Private IPv4 address of this server', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await page.getByRole('heading', { name: 'Review and install' }).waitFor();
      await page.goBack();
      await page.getByRole('heading', { name: 'Choose apps and access' }).waitFor();
      await page.getByRole('link', { name: /Manual setup guide/ }).click();
      await page.getByRole('heading', { name: 'Manual server setup' }).waitFor();
      assert.match(new URL(page.url()).pathname, /^\/setup-guide-manual(?:\.html)?$/);
      await page.getByRole('link', { name: /Create your owner account/ }).click();
      await page.getByRole('heading', { name: 'Trust the private HTTPS certificate' }).waitFor();
      await page.goto(manage.origin + '/setup-guide#macos');
      await page.getByRole('heading', { name: 'Experimental Mac setup' }).waitFor();
      await checkWidth('Setup Guide');
    };
    if (process.argv.includes('--setup-guide')) {
      await checkSetupGuide();
      assert.deepEqual(errors, []);
      await context.close();
      console.log('Setup guide browser checks passed at ' + width + 'px.');
      continue;
    }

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
    assert.match(await trail.textContent(), /continue in the installer/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Open approved@example.invalid');

    const filter = page.getByLabel('Follow-up', { exact: true });
    assert.equal(await filter.locator('option[value="attention"]').textContent(), 'Needs attention (3)');
    await filter.selectOption('attention');
    assert.deepEqual(await names(), ['Legacy', 'Replaced', 'New']);
    await filter.selectOption('unactivated');
    assert.deepEqual(await names(), ['Approved']);

    await page.goto(admin.origin + '/subscriptions');
    await rowNamed('Legacy').getByText('Preview license eligible').waitFor();
    await checkWidth('Subscriptions');
    assert.match(await rowNamed('Approved').textContent(), /active.*No license issued.*No server activated/i);
    assert.match(await rowNamed('Replaced').textContent(), /Previous license retired.*Replacement pending/);
    assert.match(await rowNamed('Activated').textContent(), /Current license.*Activation recorded/);
    await filter.selectOption('unactivated');
    assert.deepEqual(await names(), ['Approved']);
    await filter.selectOption('rollover');
    assert.deepEqual(await names(), ['Legacy']);
    await rowNamed('Legacy').getByRole('button', { name: 'Open legacy@example.invalid' }).click();
    await page.getByRole('heading', { name: 'Billing and server status' }).waitFor();
    const review = page.getByRole('link', { name: 'Review access request' });
    assert.equal(await review.getAttribute('href'), '/access-admin?request=' + rows[2].id);
    await review.click();
    await page.getByRole('button', { name: 'Move preview license to 0.1.28', exact: true }).waitFor();
    assert.match(await page.locator('.request-journey').textContent(), /issuer verified preview eligibility/);

    const moreLicenses = Array.from({ length: 15 }, (_, index) => {
      const serial = String(index).padStart(2, '0');
      return { ...rows[2], id: 'f'.repeat(62) + serial, contactName: 'Unverified ' + serial,
        email: 'legacy-' + serial + '@example.invalid', previewRolloverAvailable: false };
    });
    const detailsUnavailable = { ...rows[1], id: 'd'.repeat(64), contactName: 'Details unavailable record',
      activationEvidence: 'recorded', issuerLicenseStatus: null };
    await page.route(admin.origin + '/api/access-admin/requests', route => route.fulfill({
      json: { requests: [...rows, detailsUnavailable, ...moreLicenses] },
    }));
    await page.goto(admin.origin + '/licenses');
    await rowNamed('Replaced').waitFor();
    assert.equal(await filter.locator('option[value="unverified-binding"]').textContent(), 'Unverified binding (15)');
    await filter.selectOption('unverified-binding');
    assert.equal((await names()).length, 12);
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    assert.deepEqual(await names(), ['Unverified 12', 'Unverified 13', 'Unverified 14']);
    const search = page.getByRole('searchbox', { name: 'Search licenses by customer or installation ID' });
    await search.fill('legacy-00');
    assert.deepEqual(await names(), ['Unverified 00']);
    await page.getByRole('button', { name: 'Clear search', exact: true }).click();
    await filter.selectOption('unavailable');
    assert.deepEqual(await names(), ['Details unavailable record']);
    await filter.selectOption('replacement');
    assert.deepEqual(await names(), ['Replaced']);
    await checkWidth('Licenses');

    await checkSetupGuide();

    await page.goto(manage.origin + '/portal?review=email');
    await page.getByRole('button', { name: 'Subscriptions & access', exact: true }).click();
    await page.getByRole('link', { name: 'Manage subscription', exact: true }).click();
    const replace = page.getByRole('link', { name: 'Replace a lost server', exact: true });
    assert.match(await replace.getAttribute('href'), /&action=replace$/);
    const setupRoute = manage.origin + '/api/trials/' + 'a'.repeat(64);
    const installationId = '12345678-1234-4234-8234-123456789abc';
    let retired = false, granted = false, retirementCalls = 0;
    await page.route(setupRoute + '/retire-installation', async route => {
      retirementCalls++;
      assert.deepEqual(route.request().postDataJSON(), { installationId, retired: true });
      retired = true;
      await route.fulfill({ json: { installationId: null, replacementReady: true, expiresAt: expiry, retiredInstallationId: installationId } });
    });
    await page.route(manage.origin + '/api/customer/installer-link', async route => {
      const input = route.request().postDataJSON();
      if (!input.read) granted = true;
      const link = retired && !granted ? null : manage.origin + '/trial#' + 'a'.repeat(64) + '.' + (retired ? 'N' : 'O').repeat(43);
      await route.fulfill({ json: { link, expiresAt: link ? new Date(Date.now() + 60000).toISOString() : undefined } });
    });
    await page.route(manage.origin + '/api/trials/' + 'b'.repeat(64), async route => {
      const response = await route.fetch(), record = await response.json();
      await route.fulfill({ response, json: { ...record, installationId: null, billingAvailable: false, personalPurchase: false, trialDays: 10 } });
    });
    await replace.click();
    const confirm = page.getByRole('checkbox', { name: /confirm this server is lost or retired/ });
    await confirm.waitFor();
    assert.equal(await confirm.isChecked(), false);
    assert.equal(await page.locator('#trial-manual').evaluate(node => node.open), false);
    assert.equal(await page.locator('#replacement-heading').evaluate(node => node === document.activeElement), true);
    assert.match(await page.locator('#trial-next').textContent(), /license is bound/);
    await page.getByRole('button', { name: 'Copy setup link' }).waitFor();
    const retire = page.getByRole('button', { name: 'Replace server', exact: true });
    await retire.click();
    assert.equal(retirementCalls, 0);
    await confirm.check();
    await retire.click();
    const generate = page.getByRole('button', { name: 'Generate setup link', exact: true });
    await generate.waitFor();
    assert.equal(await page.locator('#trial-recommended-heading').evaluate(node => node === document.activeElement), true);
    assert.equal(await page.locator('#installer-setup-value').inputValue(), '');
    assert.match(await page.locator('#trial-next').textContent(), /previous binding is retired/);
    await generate.click();
    await page.getByRole('button', { name: 'Copy setup link' }).waitFor();
    assert.match(await page.locator('#installer-setup-value').inputValue(), /N{43}$/);
    assert.equal(retirementCalls, 1);
    await checkWidth('Replacement page');
    await page.goto(manage.origin + '/trial?request=' + 'b'.repeat(64));
    await page.locator('#trial-next').getByText(/Download the installer for your server/).waitFor();
    assert.equal(await page.locator('#trial-recovery').isVisible(), false);
    if (width === 390) {
      const expiredTrial = {
        id: 'c'.repeat(64), plan: 'personal', kind: 'personal-trial', state: 'approved', installationId,
        setupAvailable: false, expiresAt: older, createdAt: older,
      };
      await page.route(manage.origin + '/api/customer/me', route => route.fulfill({ json: {
        scope: 'email', requests: [expiredTrial], email: 'fixture@example.invalid', cloudTenants: [],
      } }));
      await page.goto(manage.origin + '/portal');
      await page.getByRole('link', { name: 'Open the recovery guide' }).waitFor();
      await page.getByRole('button', { name: 'Subscriptions & access', exact: true }).click();
      await page.getByRole('link', { name: 'View access details', exact: true }).click();
      const recoveryDialog = page.locator('#billing-panel');
      assert.equal(await recoveryDialog.getByRole('link', { name: 'Open downloads & setup' }).count(), 0);
      await recoveryDialog.getByRole('link', { name: 'Open the recovery guide' }).click();
      assert.equal(new URL(page.url()).hash, '#recovery');
      await page.getByRole('heading', { name: 'Recover or replace an existing server' }).waitFor();
      await page.goto(manage.origin + '/trial');
      await page.getByRole('link', { name: 'Return to Manage' }).waitFor();
      const blocked = await context.newPage();
      await blocked.route(manage.origin + '/api/trials/' + expiredTrial.id, route => route.fulfill({
        status: 403, json: { error: 'license_expired' },
      }));
      await blocked.goto(manage.origin + '/trial?request=' + expiredTrial.id);
      await blocked.getByRole('link', { name: 'Open the recovery guide' }).waitFor();
      assert.equal(await blocked.locator('#trial-content').isVisible(), false);
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  if (!process.argv.includes('--setup-guide')) console.log('Access Requests, Licenses, Subscriptions, Manage recovery, and replacement passed at 1440, 390 and 320 pixels.');
} finally {
  await browser?.close();
  await manage?.close();
  await admin.close();
}
