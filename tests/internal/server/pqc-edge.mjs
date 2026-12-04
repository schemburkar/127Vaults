import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { X509Certificate, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function probeEdge(directory, port, authenticate, { pwa = false } = {}) {
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
  const origin = `https://127.0.0.1:${port}`;
  const untrusted = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await untrusted.newPage();
    await assert.rejects(page.goto(origin + '/api/v1/vaults'), /ERR_CERT_AUTHORITY_INVALID/);
  } finally { await untrusted.close(); }
  // Trust exactly this fresh fixture's leaf SPKI, without altering Windows trust.
  const certificate = new X509Certificate(await readFile(join(directory, 'leaf.pem')));
  const pin = createHash('sha256').update(certificate.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  const context = await chromium.launchPersistentContext(join(directory, 'edge-profile'), {
    channel: 'msedge', headless: !pwa, ignoreHTTPSErrors: false,
    // PWA.launch needs a real window manager. Keep this disposable fixture offscreen.
    args: [`--ignore-certificate-errors-spki-list=${pin}`, ...(pwa ? ['--window-position=-32000,-32000', '--window-size=1200,800'] : [])],
  });
  let cdp, installed = false;
  const command = async (name, parameters) => {
    let timer;
    try {
      return await Promise.race([cdp.send(name, parameters), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(`${name} timed out in disposable Edge profile`)), 30000);
      })]);
    } finally { clearTimeout(timer); }
  };
  try {
    let page = await context.newPage();
    const response = await page.goto(origin + '/api/v1/vaults');
    assert.equal(response.status(), 401);
    assert.match(await response.text(), /authentication_required/);
    if (pwa) {
      await page.goto(origin + '/');
      cdp = await context.browser().newBrowserCDPSession();
      installed = true;
      await command('PWA.install', { manifestId: origin + '/', installUrlOrBundleUrl: origin + '/' });
      await command('PWA.changeAppUserSettings', { manifestId: origin + '/', displayMode: 'standalone' });
      const launched = await command('PWA.launch', { manifestId: origin + '/' });
      let appPage;
      for (let attempt = 0; attempt < 40 && !appPage; attempt++) {
        for (const candidate of context.pages()) {
          const session = await context.newCDPSession(candidate);
          try {
            const { targetInfo } = await session.send('Target.getTargetInfo');
            const standalone = candidate.url().startsWith(origin + '/')
              && await candidate.evaluate(() => matchMedia('(display-mode: standalone)').matches);
            if (targetInfo.targetId === launched.targetId || standalone) appPage = candidate;
          } finally { await session.detach(); }
        }
        if (!appPage) await delay(250);
      }
      if (!appPage) console.error('Disposable PWA attachment:', { launched, targets: (await command('Target.getTargets')).targetInfos.filter(target => target.url.startsWith(origin)).map(({targetId,type,url,browserContextId})=>({targetId,type,url,browserContextId})) });
      assert.ok(appPage, 'installed PWA target attached to the disposable browser context');
      page = appPage;
      await page.waitForLoadState();
      assert.equal(await page.evaluate(() => matchMedia('(display-mode: standalone)').matches), true);
    }
    if (authenticate) await authenticate(page, { browser: pwa ? 'Edge installed PWA' : 'Edge' });
    console.log(pwa ? 'Installed Edge PWA verified in standalone display mode.' : 'Edge pinned fixture TLS and protected route verified.');
  } finally {
    try { if (installed) await command('PWA.uninstall', { manifestId: origin + '/' }); }
    finally { await context.close(); }
  }
}
