import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true, ...(process.env.VAULTS_BROWSER_EXECUTABLE ? { executablePath: process.env.VAULTS_BROWSER_EXECUTABLE } : {}) });
let vite;
try {
  let origin = 'http://127.0.0.1:1421';
  if (process.argv.includes('--isolated')) {
    const root = fileURLToPath(new URL('../../../apps/desktop/', import.meta.url));
    const modulePath = require.resolve('vite', { paths: [root] });
    const { createServer } = await import(pathToFileURL(modulePath).href);
    vite = await createServer({
      root,
      envFile: false,
      logLevel: 'warn',
      server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false, open: false },
    });
    await vite.listen();
    const address = vite.httpServer.address();
    assert.equal(address.address, '127.0.0.1');
    origin = 'http://127.0.0.1:' + address.port;
  }
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  // Share one generated value across the synthetic items to exercise reuse.
  const repeatedPassword = randomBytes(20).toString('hex');
  const unlockPassword = randomBytes(24).toString('hex');
  await context.addInitScript(({ repeatedPassword }) => {
    const items = Array.from({ length: 80 }, (_, i) => i === 0 ? 'Alpha' : i === 1 ? 'Beta' : `Fixture ${i}`).map((title, i) => ({ title, itemId: `item-${i}`, vaultId: 'private', code: '', website: 'https://example.invalid', username: 'fixture-user', customFields: [] }));
    for (const item of items) item.itemType = 'login';
    items[70].website = '';
    items[71].website = 'https://login.example.invalid';
    items[72].title = 'Repeated account';
    items[73].title = 'Repeated account';
    items[74].favorite = true;
    items[75].itemType = 'note';
    let next = 0; const callbacks = new Map(), listeners = new Map();
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback(fn) { const id = ++next; callbacks.set(id, fn); return id; },
      unregisterCallback(id) { callbacks.delete(id); },
      async invoke(cmd, args) {
        if (cmd === 'desktop_info') return { configured: true, cachedUsername: 'fixture', hasCachedSecret: true, credentialRotationPending: window.__credentialPending };
        if (cmd === 'unlock') return { sessionEpoch: 1, online: Boolean(window.__credentialFixture), vaultId: 'private', vaults: [{ vaultId: 'private', name: 'Private', code: '' }], items, settings: { collections: [], defaultView: null }, viewKind: 'single', secretRemembered: true };
        if (cmd === 'change_credentials') {
          const fixture = window.__credentialFixture;
          if (!fixture || args.accountSecret !== fixture.secret || args.masterPassword !== fixture.password ||
              args.replacement !== (args.action === 'password' ? fixture.replacement : '')) throw Error('Unexpected credential test submission');
          if (args.action === 'password') { window.__credentialPending = true; throw Error('Synthetic reply lost'); }
          if (args.action !== 'abort') throw Error('Unexpected recovery action');
          window.__credentialPending = false;
        }
        if (cmd === 'license_status' || cmd === 'license_access_status') return { mode: 'active', plan: 'synthetic', expiresAt: new Date(Date.now() + 86400000).toISOString(), enforcement: 'active' };
        if (cmd === 'item_get') return items.find(item => item.itemId === args.itemId);
        if (cmd === 'item_secret') return repeatedPassword;
        if (cmd === 'item_list') return items;
        if (cmd === 'replica_status') return {
          pending: 0, conflicts: 0, online: Boolean(window.__credentialFixture), vaultCount: 1, activeVaultCount: 1,
          syncErrors: 0, unverifiedAcknowledgements: 0, peerTrustRequired: false,
          offlineRecordPresent: true, lastVerifiedSyncAt: Math.floor(Date.now() / 1000) - 3600,
        };
        if (cmd === 'sync_review') return { items: [], settingsPending: false, settingsConflict: false, unverifiedAcknowledgements: 0 };
        if (cmd === 'plugin:event|listen') { listeners.set(args.event, args.handler); return ++next; }
        if (cmd === 'plugin:event|emit') { callbacks.get(listeners.get(args.event))?.({ payload: args.payload }); }
        if (cmd === 'plugin:window|get_all_windows') return [];
        if (cmd === 'plugin:webview|create_webview_window') window.__createdWindow = args.options;
        return null;
      },
    };
  }, { repeatedPassword });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(origin);
  await page.getByLabel('Master password', { exact: true }).fill(unlockPassword);
  await page.getByRole('button', { name: 'Unlock encrypted replica' }).click();
  const search = page.getByRole('textbox', { name: 'Search items and actions' });
  const rows = page.locator('[data-desktop-item]');
  const filters = page.locator('#item-filters');
  const openFilters = page.locator('[aria-controls="item-filters"]');
  const reset = page.locator('.desktop-filter-summary').getByRole('button', { name: 'Reset' });
  await openFilters.click();
  await search.fill('invalid ALPHA');
  assert.equal(await rows.count(), 1);
  await filters.getByLabel('Search in').selectOption('title');
  assert.equal(await rows.count(), 0);
  await filters.getByLabel('Search in').selectOption('host');
  await search.fill('login.example.invalid');
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().innerText(), /Fixture 71/);
  await reset.click();
  assert.ok(await search.evaluate(node => node === document.activeElement));
  await filters.getByLabel('Review').selectOption('missing');
  assert.equal(await rows.count(), 1);
  assert.match(await rows.first().innerText(), /Fixture 70/);
  await filters.getByLabel('Review').selectOption('repeated');
  assert.equal(await rows.count(), 2);
  await reset.click();
  await filters.getByLabel('Order').selectOption('favorites');
  assert.match(await rows.first().innerText(), /Fixture 74/);
  await filters.getByLabel('Order').selectOption('website');
  assert.equal(await page.locator('.desktop-group-heading').count(), 3);
  await reset.click();
  await filters.getByLabel('Filter by item type').selectOption('note');
  assert.equal(await rows.count(), 1);
  await reset.click();
  await openFilters.click();
  await page.getByRole('button', { name: 'Review sync', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Review changes waiting to sync' });
  await review.getByText('Before going offline').waitFor();
  await review.getByText('Reconnect to receive changes from other devices.').waitFor();
  assert.ok(!(await review.innerText()).includes(repeatedPassword));
  await review.getByRole('button', { name: 'Close' }).click();
  await review.waitFor({ state: 'hidden' });
  // Real wheel input must still scroll after the periodic replica refresh.
  for (const mode of ['List view', 'Grid view']) {
    await page.getByRole('button', { name: mode, exact: true }).click();
    const viewport = page.locator('.desktop-items');
    assert(await viewport.evaluate(node => node.scrollHeight > node.clientHeight));
    await viewport.evaluate(node => { node.scrollTop = 0; });
    await viewport.hover();
    await page.mouse.wheel(0, 350);
    await page.waitForFunction(() => document.querySelector('.desktop-items').scrollTop > 0);
    await page.waitForTimeout(5500);
    const before = await viewport.evaluate(node => node.scrollTop);
    await page.mouse.wheel(0, 350);
    await page.waitForFunction(before => document.querySelector('.desktop-items').scrollTop > before, before);
    assert(await viewport.evaluate(node => node.getBoundingClientRect().bottom <= innerHeight - 31));
    assert.equal(await viewport.evaluate(node => getComputedStyle(node).overscrollBehavior), 'none');
    assert.equal(await page.locator('[data-desktop-item]').first().evaluate(node => getComputedStyle(node).overscrollBehavior), 'auto', 'Do not suppress overscroll on every descendant');
    await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await viewport.hover();
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(200);
    const end = await viewport.evaluate(node => node.scrollTop);
    await page.mouse.wheel(0, -350);
    await page.waitForFunction(end => document.querySelector('.desktop-items').scrollTop < end, end);
    await viewport.evaluate(node => { node.scrollTop = 0; });
    await page.mouse.wheel(0, -700);
    await page.waitForTimeout(200);
    await page.mouse.wheel(0, 350);
    await page.waitForFunction(() => document.querySelector('.desktop-items').scrollTop > 0);
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
  }
  // Exercise detail scrolling at its bottom boundary with tall synthetic content.
  const detail = page.locator('.desktop-detail');
  await detail.evaluate(node => { const probe = document.createElement('div'); probe.id = 'scroll-boundary-probe'; probe.style.height = '2400px'; node.append(probe); node.scrollTop = node.scrollHeight; });
  await detail.hover();
  await page.mouse.wheel(0, 700);
  await page.waitForTimeout(200);
  const detailEnd = await detail.evaluate(node => node.scrollTop);
  await page.mouse.wheel(0, -350);
  await page.waitForFunction(end => document.querySelector('.desktop-detail').scrollTop < end, detailEnd);
  assert.equal(await detail.evaluate(node => getComputedStyle(node).overscrollBehavior), 'none');
  assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
  await detail.evaluate(node => { node.querySelector('#scroll-boundary-probe').remove(); node.scrollTop = 0; });
  console.log('Long item lists scroll in both layouts after background refresh.');
  await page.getByRole('button', { name: 'List view', exact: true }).click();
  await page.locator('.desktop-items').evaluate(node => { node.scrollTop = 0; });
  await page.getByRole('button', { name: 'Keep in tab' }).click();
  await page.locator('[data-desktop-item]').filter({ hasText: 'Beta' }).click();
  await page.getByRole('button', { name: 'Keep in tab' }).click();
  assert.equal(await page.getByRole('tab').count(), 2);
  await page.getByRole('tab', { name: 'Alpha' }).click();
  await page.locator('.desktop-detail h2').filter({ hasText: 'Alpha' }).waitFor();
  // Password Health is a persistent workspace tab alongside the real item tabs.
  await page.getByRole('button', { name: 'Password health', exact: true }).click();
  await page.getByRole('tab', { name: 'Password health', selected: true }).waitFor();
  await page.getByText('80 affected password fields.', { exact: false }).waitFor();
  assert.equal(await page.getByRole('dialog', { name: 'Password health' }).count(), 0);
  assert(await page.locator('.desktop-list').isVisible());
  assert(await page.locator('.desktop-detail .password-health table').isVisible());
  const healthSearch = page.getByRole('searchbox', { name: 'Search findings' });
  await healthSearch.fill('ALPHA example');
  assert.equal(await page.locator('.password-health table tbody tr').count(), 1);
  assert.ok(!(await page.locator('.password-health').innerText()).includes(repeatedPassword));
  await page.getByRole('button', { name: 'Reset review' }).click();
  await page.getByRole('button', { name: 'Short (0)', exact: true }).click();
  await page.getByText('No issues found in this category.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Reused (80)', exact: true }).click();
  await page.locator('.password-health').getByRole('button', { name: 'Open saved item', exact: true }).first().click();
  await page.locator('.desktop-detail h2').filter({ hasText: 'Alpha' }).waitFor();
  assert(await page.getByRole('tab', { name: 'Password health', selected: false }).isVisible());
  await page.getByRole('tab', { name: 'Password health' }).click();
  await page.locator('.password-health table').waitFor();
  await page.getByRole('button', { name: 'New item', exact: true }).click();
  await page.getByRole('heading', { name: 'Create item', exact: true }).waitFor();
  assert.equal(await page.locator('.password-health').count(), 0);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Close tab Password health', exact: true }).click();
  await page.getByRole('tab', { name: 'Alpha' }).click();
  assert.equal(await page.getByRole('tab').count(), 2);
  console.log('Password Health keeps the item list, filters findings, returns to items, and survives tab switching.');
  const sidebarRows = () => page.locator('.desktop-nav-content button:not(.desktop-row-menu button)').evaluateAll(nodes => nodes.map(node => ({ y: node.getBoundingClientRect().y, height: node.getBoundingClientRect().height })));
  const expandedRows = await sidebarRows();
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await page.waitForFunction(() => Math.round(document.querySelector('.desktop-sidebar').getBoundingClientRect().width) === 72);
  assert.deepEqual(await sidebarRows(), expandedRows, 'Sidebar rows must retain vertical positions and heights');
  assert.equal(await page.locator('.desktop-nav-content').evaluate(node => getComputedStyle(node).overflowX), 'hidden');
  assert.equal(await page.locator('.desktop-sidebar').evaluate(node => Math.round(node.getBoundingClientRect().width)), 72);
  await page.getByRole('button', { name: 'Grid view', exact: true }).click();
  assert.equal(await page.locator('.desktop-sidebar').evaluate(node => Math.round(node.getBoundingClientRect().width)), 72);
  await page.getByRole('button', { name: 'List view', exact: true }).click();
  await page.getByRole('button', { name: 'Edit item', exact: true }).click();
  for (const size of [{width:1180,height:760},{width:800,height:560}]) {
    await page.setViewportSize(size);
    const pane = page.locator('.desktop-detail');
    await page.locator('.desktop-title-fields summary').scrollIntoViewIfNeeded();
    const before = await pane.evaluate(node => ({height:node.scrollHeight,top:node.scrollTop}));
    await page.locator('.desktop-title-fields summary').click();
    const menu = page.locator('.ui-type-popover:popover-open');
    await menu.waitFor();
    const bounds = await menu.boundingBox();
    assert(bounds.y >= 16 && bounds.y + bounds.height <= size.height - 15, 'Type menu stays inside viewport');
    assert(await menu.evaluate(node => node.scrollHeight > node.clientHeight), 'Type menu has its own scroll area');
    assert.equal(await pane.evaluate(node => node.scrollHeight), before.height, 'Type menu must not enlarge detail scroll area');
    await menu.hover(); await page.mouse.wheel(0, 400);
    await page.waitForFunction(() => document.querySelector('.ui-type-popover:popover-open').scrollTop > 0);
    assert.equal(await pane.evaluate(node => node.scrollTop), before.top, 'Scrolling type options must not scroll details');
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
  }
  await page.setViewportSize({width:1600,height:900});

  await page.getByLabel('Title', { exact: true }).fill('Unsaved change');
  const decision = page.getByRole('dialog', { name: 'Confirm action' });
  await search.fill('create item');
  await page.getByRole('button', { name: /Create item Add a new login/ }).click();
  await decision.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.getByLabel('Title', { exact: true }).inputValue(), 'Unsaved change');
  await search.fill('edit selected');
  await page.getByRole('button', { name: /Edit selected item/ }).click();
  assert.ok(await page.getByLabel('Title', { exact: true }).evaluate(input => document.activeElement === input));
  await page.getByRole('tab', { name: 'Beta' }).click();
  await decision.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.getByLabel('Title', { exact: true }).inputValue(), 'Unsaved change');
  await search.fill('create item');
  await page.getByRole('button', { name: /Create item Add a new login/ }).click();
  await decision.getByRole('button', { name: 'Confirm' }).click();
  await page.getByRole('heading', { name: 'Create item', exact: true }).waitFor();
  assert.equal(await page.getByLabel('Title', { exact: true }).inputValue(), '');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('tab', { name: 'Alpha' }).click();
  await page.getByRole('button', { name: 'Open in window' }).click();
  const options = await page.evaluate(() => window.__createdWindow);
  assert.ok(options.url.includes('detail=item-0&vault=private'));
  assert.ok(!JSON.stringify(options).includes(repeatedPassword));
  const child = await context.newPage();
  await child.goto(new URL(options.url, origin + '/').href);
  await child.getByRole('heading', { name: 'Alpha', exact: true }).waitFor();
  await child.getByRole('button', { name: 'Reveal Password', exact: true }).click();
  await child.getByText(repeatedPassword, { exact: true }).waitFor();
  await child.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'vaults-locked' }));
  await child.getByText('Vault locked.', { exact: false }).waitFor();
  assert.equal(await child.getByText(repeatedPassword, { exact: true }).count(), 0);
  console.log('Original workspace checks passed; checking many tabs.');
  await child.close();
  await page.bringToFront();
  // More than ten tabs remain readable, scrollable and reachable by the menu.
  for (let index = 2; index < 14; index++) {
    await page.locator('[data-desktop-item]').filter({ hasText: new RegExp('^Fixture ' + index + 'https:') }).click();
    await page.getByRole('button', { name: 'Keep in tab', exact: true }).click();
  }
  assert.equal(await page.getByRole('tab').count(), 14);
  await page.getByLabel('Close item details', { exact: true }).click();
  assert(await page.locator('.desktop-detail').evaluate(node => node.scrollHeight <= node.clientHeight + 1), 'Empty detail plus tabs must fit without a vertical scrollbar');
  assert(await page.locator('.desktop-items').evaluate(node => getComputedStyle(node, '::-webkit-scrollbar').width === '6px' || getComputedStyle(node).scrollbarWidth === 'thin'));
  await page.getByRole('tab', { name: 'Fixture 13', exact: true }).click();
  const strip = page.getByRole('tablist', { name: 'Open items' });
  assert.equal(await strip.evaluate(node => getComputedStyle(node).scrollbarWidth), 'none');
  assert(await strip.evaluate(node => node.scrollWidth > node.clientWidth));
  const active = page.getByRole('tab', { selected: true });
  assert(await active.evaluate(node => { const tab = node.parentElement.getBoundingClientRect(), view = node.closest('[role=tablist]').getBoundingClientRect(); return tab.left >= view.left - 1 && tab.right <= view.right + 1; }));
  await strip.hover();
  const beforeWheel = await strip.evaluate(node => node.scrollLeft);
  await page.mouse.wheel(0, -300);
  await page.waitForFunction(before => document.querySelector('.item-tabs').scrollLeft < before, beforeWheel);
  await page.getByLabel('Open tabs (14)', { exact: true }).click();
  await page.getByRole('navigation', { name: 'Find an open tab' }).getByRole('button', { name: 'Alpha', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[role=tab][aria-selected=true]')?.textContent === 'Alpha');
  await page.getByRole('tab', { name: 'Alpha', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('[role=tab][aria-selected=true]')?.textContent === 'Beta');
  await page.getByLabel('Close tab Beta', { exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[role=tab][aria-selected=true]')?.textContent === 'Fixture 2');
  for (const width of [768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const toggle = page.getByRole('button', { name: 'Toggle navigation', exact: true });
    assert.ok((await toggle.boundingBox()).x < 50, 'Brand menu control should stay at the top left');
    await toggle.click();
    assert.equal(await page.locator('.desktop-nav-content').isVisible(), true);
    await toggle.click();
    assert.equal(await page.locator('.desktop-nav-content').isVisible(), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  const divider = page.getByRole('separator', { name: 'Resize detail pane', exact: true });
  const detailWidth = () => page.locator('.desktop-detail').evaluate(node => node.getBoundingClientRect().width);
  for (const mode of ['List view', 'Grid view']) {
    await page.getByRole('button', { name: mode, exact: true }).click();
    await divider.waitFor();
    const before = await detailWidth(), handle = await divider.boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 100);
    await page.mouse.down();
    await page.mouse.move(handle.x - 120, handle.y + 100, { steps: 8 });
    await page.mouse.up();
    assert(await detailWidth() > before + 100, `${mode}: dragging left enlarges details`);
    assert(await page.locator('.desktop-list').evaluate(node => node.getBoundingClientRect().width >= 279));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await divider.focus();
    const dragged = await detailWidth();
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(width => document.querySelector('.desktop-detail').getBoundingClientRect().width < width - 10, dragged);
    await page.keyboard.press('Home');
    await page.waitForFunction(() => Math.abs(document.querySelector('.desktop-detail').getBoundingClientRect().width - 320) < 1);
    await page.keyboard.press('End');
    assert(await page.locator('.desktop-list').evaluate(node => node.getBoundingClientRect().width >= 279));
    await divider.dblclick();
    await page.waitForFunction(() => localStorage.getItem('127vaults:desktop-detail-width') === null);
    await page.waitForFunction(width => Math.abs(document.querySelector('.desktop-detail').getBoundingClientRect().width - width) < 2, before);
  }
  await divider.focus();
  await page.keyboard.press('ArrowLeft');
  const savedWidth = await detailWidth();
  assert.equal(Number(await page.evaluate(() => localStorage.getItem('127vaults:desktop-detail-width'))), Math.round(savedWidth));
  await page.reload();
  await page.getByLabel('Master password', { exact: true }).fill(unlockPassword);
  await page.getByRole('button', { name: 'Unlock encrypted replica' }).click();
  await page.locator('[data-desktop-item]').first().click();
  await page.waitForFunction(width => Math.abs(document.querySelector('.desktop-detail').getBoundingClientRect().width - width) < 2, savedWidth);
  await page.getByRole('button', { name: 'Password health', exact: true }).click();
  await page.locator('.password-health table').waitFor();
  assert(Math.abs(await detailWidth() - savedWidth) < 2, 'Password Health uses the same preferred width');
  for (const width of [1180, 800, 390, 1600]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `No horizontal overflow at ${width}px`);
    if (width <= 620) assert.equal(await divider.isVisible(), false);
  }
  await page.waitForFunction(width => Math.abs(document.querySelector('.desktop-detail').getBoundingClientRect().width - width) < 2, savedWidth);
  console.log('Detail pane resize passed: pointer, keyboard, bounds, reset, persistence, Password Health, responsive window sizing.');
  await page.getByRole('button', { name: 'Lock', exact: true }).click();
  await page.getByRole('heading', { name: 'Unlock 127Vaults' }).waitFor();
  assert.equal(await page.getByRole('tab').count(), 0);
  console.log('Desktop workspace smoke passed: tabs, unsaved edits, independent sidebar/layout, popout routing and lock clearing.');
  const credentials = { secret: randomBytes(32).toString('hex'), password: unlockPassword, replacement: randomBytes(24).toString('hex') };
  await page.evaluate(value => { window.__credentialFixture = value; }, credentials);
  await page.getByLabel('Master password', { exact: true }).fill(unlockPassword);
  await page.getByRole('button', { name: 'Unlock encrypted replica' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByText('Change Vault credentials', { exact: true }).click();
  const form = page.locator('details').filter({ hasText: 'Change Vault credentials' }).locator('form');
  await form.getByLabel('Account secret', { exact: true }).fill(credentials.secret);
  await form.getByLabel('Master password', { exact: true }).fill(credentials.password);
  await form.getByLabel('New master password').fill(credentials.replacement);
  await form.getByLabel('Confirm replacement').fill(credentials.replacement);
  await form.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('Resolve pending credential change', { exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Unlock encrypted replica' }).isEnabled(), false);
  const recovery = page.locator('details').filter({ hasText: 'Resolve pending credential change' }).locator('form');
  await recovery.getByLabel('Action').selectOption('abort');
  await recovery.getByLabel('Account secret', { exact: true }).fill(credentials.secret);
  await recovery.getByLabel('Master password', { exact: true }).fill(credentials.password);
  await recovery.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('Credential change verified. Sign in with the confirmed credentials.').waitFor();
  await recovery.waitFor({ state: 'detached' });
  console.log('Desktop credential UI passed: native change submission, ambiguous-result lock, and recovery.');
} finally { await browser.close(); await vite?.close(); }
