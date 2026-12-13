// Read-only browser regression scenarios. Use only loopback review servers,
// in-memory public assets and synthetic account records.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createAdminReview } from './admin-review.mjs';
import { createManageReview } from './manage-review.mjs';
import { publicAssets, readSiteAsset } from './assets.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
const faqOrigin = 'http://127.0.0.1:12951';
const day = 86400000;
const now = Date.now();
const at = days => new Date(now + days * day).toISOString();
const requests = [
  { email: 'alex@example.invalid', emailState: 'bounced', receivedAt: at(-2) },
  { email: 'other.alex@example.invalid', emailState: 'unconfirmed', receivedAt: at(-5) },
  { email: 'ops@example.invalid', emailState: 'limited', receivedAt: at(-1) },
  { email: 'request@example.invalid', state: 'requested', receivedAt: at(-4) },
  { email: 'expired@example.invalid', linkExpiresAt: at(-1), receivedAt: at(-3) },
  { email: 'preview@example.invalid', kind: 'development', receivedAt: at(0) },
].map((fields, index) => ({
  id: String(index + 1).repeat(64), kind: 'trial', plan: 'personal', state: 'approved',
  canPreviewInvitation: true, linkExpiresAt: at(5), ...fields,
}));
const orders = [
  { id: 'a'.repeat(64), plan: 'personal', state: 'approved', createdAt: at(-1), paidThrough: at(20),
    billingStatus: 'active', billingMode: 'live_mode', installationId: '12345678-1234-4234-8234-123456789abc' },
  { id: 'b'.repeat(64), plan: 'commercial', state: 'approved', createdAt: at(-2), expiresAt: at(2) },
  { id: 'c'.repeat(64), plan: 'personal', state: 'requested', createdAt: at(-3) },
];

async function localPage(browser, width, origin) {
  const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: 'block' });
  const errors = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.origin === 'https://fonts.googleapis.com' && url.pathname === '/css2') {
      return route.fulfill({ contentType: 'text/css', body: '' });
    }
    if (url.origin !== origin || request.method() !== 'GET') {
      errors.push('Unexpected request ' + request.method() + ' ' + url.pathname);
      return route.abort();
    }
    if (origin === faqOrigin) {
      if (url.pathname === '/api/waitlist') return route.fulfill({ json: { open: true, protected: false } });
      const name = url.pathname.slice(1);
      if (!publicAssets.includes(name)) return route.fulfill({ status: 404 });
      const type = { html: 'text/html', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }[name.split('.').at(-1)];
      return route.fulfill({ body: await readSiteAsset('public', name), contentType: type + '; charset=utf-8' });
    }
    if (url.pathname === '/api/customer/me') {
      return route.fulfill({ json: { email: 'alex@example.invalid', scope: 'email', requests: orders, cloudTenants: [] } });
    }
    if (url.pathname === '/api/access-admin/requests') return route.fulfill({ json: { requests, emailDryRun: true } });
    return route.continue();
  });
  return {
    page,
    async finish() {
      assert.deepEqual(errors, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'Horizontal overflow at ' + width + 'px on ' + origin);
      await page.close();
    },
  };
}

async function faq(browser, width) {
  const { page, finish } = await localPage(browser, width, faqOrigin);
  await page.goto(faqOrigin + '/faq.html');
  const search = page.getByRole('searchbox');
  const topic = page.getByRole('combobox', { name: 'Topic' });
  const cards = page.locator('#answers article:visible');
  await search.waitFor();
  const total = await cards.count();
  assert.ok(total >= 18);
  const ids = await cards.evaluateAll(nodes => nodes.map(node => node.id));
  assert.equal(new Set(ids).size, total);
  assert.ok(ids.every(id => /^[a-z0-9-]+$/.test(id)));
  await search.fill('WIPE device');
  assert.equal(await cards.count(), 1);
  assert.equal(await cards.first().getAttribute('id'), 'lost-device');
  await page.locator('#lost-device .answer-link').click();
  assert.equal(new URL(page.url()).hash, '#lost-device');
  await topic.selectOption('offline access');
  assert.equal(await cards.count(), 0);
  await page.locator('.faq-tools a').waitFor();
  await page.locator('.faq-tools button').click();
  assert.ok(await search.evaluate(node => document.activeElement === node));
  assert.equal(await cards.count(), total);
  await topic.selectOption('offline access');
  assert.ok(await cards.count() >= 3);
  await page.locator('.faq-recovery summary').click();
  const situation = page.locator('#recovery-symptom');
  for (const value of ['new', 'lost', 'offline', 'account', 'fill', 'credentials']) {
    await situation.selectOption(value);
    assert.equal(await page.locator('#recovery-path li').count(), 3);
    const links = await page.locator('#recovery-path a').evaluateAll(nodes => nodes.map(node => node.hash.slice(1)));
    assert.ok(links.length >= 2 && links.every(id => ids.includes(id)));
  }
  await page.locator('#recovery-path a').first().click();
  await page.locator('#sign-in').waitFor();
  assert.equal(await topic.inputValue(), '');
  await page.goto(faqOrigin + '/faq.html#support-details');
  await page.locator('#support-details').waitFor();
  await page.goto(faqOrigin + '/faq.html#preparation');
  const ticks = page.locator('#preparation-steps input');
  await ticks.first().check();
  assert.match(await page.locator('#preparation-progress').innerText(), /1 of 7/);
  await page.getByLabel('Switch devices', { exact: true }).check();
  assert.ok(!await ticks.first().isChecked());
  await page.getByLabel('Travel offline', { exact: true }).check();
  assert.ok(await ticks.first().isChecked());
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#save-preparation').click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), '127vaults-travel-checklist.txt');
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  assert.equal(body.match(/\[x\]/g).length, 1);
  assert.equal(body.match(/\[ \]/g).length, 6);
  await download.delete();
  await page.locator('#reset-preparation').click();
  assert.equal(await page.locator('#preparation-steps :checked').count(), 0);
  await ticks.first().check();
  await page.reload();
  await ticks.first().waitFor();
  assert.ok(!await ticks.first().isChecked());
  assert.equal(new URL(page.url()).search, '');
  await finish();
}

async function support(browser, width) {
  const { page, finish } = await localPage(browser, width, faqOrigin);
  await page.goto(faqOrigin + '/support.html');
  const message = page.locator('textarea[name=message]');
  await page.locator('input[name=contactName]').fill('Synthetic reviewer');
  await page.locator('input[name=email]').fill('review@example.invalid');
  await page.locator('input[name=consent]').check();
  const draft = 'Sign-in code: 123456';
  await message.fill(draft);
  await page.locator('#support-warning').waitFor();
  await page.getByRole('button', { name: 'Send message' }).click();
  assert.equal(await message.inputValue(), draft);
  assert.ok(await message.evaluate(node => node === document.activeElement));
  assert.doesNotMatch(await page.locator('#support-warning').innerText(), /123456/);
  await message.fill('The email code expired. How do I try again?');
  assert.equal(await page.locator('#support-warning').isVisible(), false);
  assert.ok(await message.evaluate(node => node.validity.valid));
  await finish();
}

async function manage(browser, width, origin) {
  const { page, finish } = await localPage(browser, width, origin);
  await page.goto(origin + '/portal?review=email');
  const upcoming = page.locator('.manage-upcoming');
  await upcoming.waitFor();
  const nav = page.getByRole('navigation', { name: 'Account sections' });
  assert.equal(await nav.locator('[aria-current=page]').count(), 1);
  const navBox = await nav.boundingBox();
  const sessionBox = await page.locator('.portal-session').boundingBox();
  if (width > 760) assert.ok(navBox.x + navBox.width <= sessionBox.x);
  else assert.ok(navBox.y + navBox.height <= sessionBox.y);
  assert.ok((await page.locator('#portal-logout').boundingBox()).height >= 36);
  assert.equal(await upcoming.locator('li').count(), 2);
  assert.match(await upcoming.locator('li').first().innerText(), /bbbbbbbb/);
  const calendar = upcoming.locator('.term-calendar').first();
  await calendar.locator('summary').click();
  const pending = page.waitForEvent('download');
  await calendar.getByRole('button', { name: 'Download .ics' }).click();
  const download = await pending;
  assert.equal(download.suggestedFilename(), 'account-reminder.ics');
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const event = Buffer.concat(chunks).toString('utf8');
  assert.match(event, /CLASS:PRIVATE/);
  assert.doesNotMatch(event, /127 Vaults|example.invalid|bbbbbbbb|Commercial/);
  await download.delete();
  await upcoming.getByRole('link', { name: /Review license/ }).click();
  await page.locator('#billing-panel[open]').waitFor();
  assert.match(await page.locator('#billing-reference').innerText(), /bbbbbbbb/);
  await page.keyboard.press('Escape');
  const subscriptions = nav.getByRole('button', { name: 'Subscriptions & access', exact: true });
  await subscriptions.click();
  assert.equal(await subscriptions.getAttribute('aria-current'), 'page');
  assert.equal(await nav.locator('[aria-current=page]').count(), 1);
  const rows = page.locator('#portal-requests tr');
  await page.locator('#order-tools').waitFor();
  assert.equal(await rows.count(), 3);
  assert.equal(await page.locator('.term-reminder').count(), 2);
  await page.locator('#order-sort').selectOption('end');
  assert.match(await rows.first().innerText(), /bbbbbbbb/);
  assert.match(await rows.last().innerText(), /cccccccc/);
  await page.locator('#order-query').fill('12345678 PERSONAL');
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().innerText(), /aaaaaaaa/);
  await page.locator('#order-status').selectOption('Awaiting review');
  assert.equal(await rows.count(), 0);
  assert.match(await page.locator('#order-count').innerText(), /No matching/);
  await page.locator('#order-reset').click();
  assert.equal(await rows.count(), 3);
  assert.equal(await page.locator('#order-query').inputValue(), '');
  assert.match(await rows.first().innerText(), /aaaaaaaa/);
  await page.locator('#portal-orders summary').click();
  const support = page.locator('#portal-orders .manage-help a');
  assert.equal(await support.getAttribute('referrerpolicy'), 'no-referrer');
  assert.equal(await support.getAttribute('href'), 'https://127vaults.com/support');
  await finish();
}

async function admin(browser, width, origin) {
  const { page, finish } = await localPage(browser, width, origin);
  await page.goto(origin + '/access-admin');
  const rows = page.locator('.workspace-table tbody tr');
  await page.locator('.workspace-table [data-record-key]').first().waitFor();
  const navigation = page.getByRole('navigation', { name: 'Admin navigation', includeHidden: true });
  if (width <= 760) {
    const toggle = page.getByRole('button', { name: 'Toggle admin navigation' });
    assert.equal(await navigation.isVisible(), false);
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await navigation.isVisible(), true);
    await page.keyboard.press('Escape');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await toggle.evaluate(node => node === document.activeElement), true);
  }
  assert.equal(await navigation.locator('[aria-current=page]').getAttribute('href'), '/access-admin');
  const search = page.locator('.grid-search input');
  const filter = page.getByRole('combobox', { name: 'Follow-up' });
  const triage = page.getByRole('region', { name: 'Customer follow-ups' });
  assert.match(await triage.locator('h2').innerText(), /5 customer requests/);
  await search.fill('unrelated');
  await triage.getByRole('button', { name: /^Waiting 48h/ }).click();
  assert.equal(await filter.inputValue(), 'overdue-review');
  assert.equal(await search.inputValue(), '');
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().innerText(), /4 days ago/);
  await page.getByRole('button', { name: 'Reset filters' }).click();
  for (const [queue, email] of [
    ['bounced', 'alex'], ['uncertain', 'other.alex'], ['manual', 'ops'],
    ['overdue-review', 'request'], ['expired-link', 'expired'],
  ]) {
    await filter.selectOption(queue);
    const guidance = await page.locator('.request-queue-guidance').innerText();
    assert.match(guidance, /simulation/);
    if (queue === 'uncertain') assert.match(guidance, /duplicate/);
    assert.match(await filter.locator('option:checked').textContent(), /\(1\)$/);
    assert.equal(await rows.count(), 1);
    assert.ok((await rows.first().innerText()).includes(email + '@example.invalid'));
  }
  await filter.selectOption('all');
  await search.fill('alex@example.invalid');
  assert.equal(await rows.count(), 2);
  await page.getByLabel('Exact email').check();
  assert.equal(await rows.count(), 1);
  await search.fill('unknown@example.invalid');
  await page.locator('.grid-empty').waitFor();
  await page.getByRole('button', { name: 'Reset filters' }).click();
  assert.equal(await rows.count(), requests.length);
  await page.getByRole('button', { name: 'Oldest first' }).click();
  assert.match(await rows.first().innerText(), /other.alex@/);
  await page.getByRole('button', { name: /^Development\s+1/ }).click();
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().innerText(), /preview@/);
  await page.getByRole('button', { name: /^Customers\s+5/ }).click();
  assert.equal(await rows.count(), 5);
  await finish();
}

async function manageEmailCodes(browser, origin) {
  const { page, finish } = await localPage(browser, 390, origin);
  let starts = 0;
  await page.route(origin + '/api/customer/start', async route => {
    assert.equal(route.request().method(), 'POST');
    assert.deepEqual(route.request().postDataJSON(), { email: 'preview@example.invalid' });
    starts++;
    await route.fulfill({ json: { challengeId: 'local-review', message: 'Local preview' } });
  });
  await page.clock.install();
  await page.goto(origin + '/portal?review=signedout');

  for (const [mode, email, form, id] of [
    ['signin', 'email', 'email-start', 'code'],
    ['signup', 'signup-email', 'signup-start', 'signup-code'],
  ]) {
    await page.getByRole('group', { name: 'Account access mode' }).locator(`[data-auth-mode="${mode}"]`).click();
    await page.locator('#' + email).fill('preview@example.invalid');
    await page.locator('#' + form + ' button[type="submit"]').click();
    const field = page.locator('#' + id);
    const clock = page.locator('#' + mode + '-code-time');
    await field.waitFor();
    assert.match(await clock.innerText(), /10:00|9:59/);
    for (const [value, expected] of [['Code 123456 from your email', ''], ['123-456', '123456']]) {
      await field.evaluate((input, value) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', value);
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      }, value);
      assert.equal(await field.inputValue(), expected);
      if (!expected) assert.match(await page.locator('#' + mode + '-paste-help').innerText(), /six digits/);
    }
    const changeEmail = page.locator('#' + mode + '-change-email');
    if (mode === 'signup') {
      await page.clock.fastForward(601000);
      assert.match(await clock.innerText(), /code may have expired/);
      assert.equal(await changeEmail.innerText(), 'Return to email');
    }
    await changeEmail.click();
    await page.clock.fastForward(601000);
    assert.equal(await clock.textContent(), '');
    assert.equal(await field.inputValue(), '');
    assert.equal(await field.isVisible(), false);
  }
  assert.equal(starts, 2);
  await finish();
}

const browser = await chromium.launch({ executablePath: process.env.VAULTS_BROWSER_EXECUTABLE });
let manageServer, adminServer;
try {
  manageServer = await createManageReview(0);
  adminServer = await createAdminReview(0);
  await manageEmailCodes(browser, manageServer.origin);
  for (const width of [1440, 390, 320]) {
    await faq(browser, width);
    await support(browser, width);
    await manage(browser, width, manageServer.origin);
    await admin(browser, width, adminServer.origin);
    console.log('FAQ, Manage and Admin review completed at ' + width + 'px');
  }
} finally {
  await browser.close();
  await manageServer?.close();
  await adminServer?.close();
}
