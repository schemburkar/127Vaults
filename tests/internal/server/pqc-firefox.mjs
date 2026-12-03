import assert from 'node:assert/strict';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

export async function probeFirefox(dir,port,authenticate) {
  const require = createRequire(import.meta.url);
  const { firefox } = require(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
  const untrusted = await firefox.launchPersistentContext(join(dir,'untrusted-browser-profile'),{ignoreHTTPSErrors:false});
  try {
    const page = await untrusted.newPage();
    await assert.rejects(page.goto('https://127.0.0.1:'+port+'/api/v1/vaults'), /SEC_ERROR_UNKNOWN_ISSUER/);
  } finally { await untrusted.close(); }
  const profile = join(dir,'browser-profile');
  await mkdir(profile);
  await copyFile(join(dir,'installation-ca.pem'),join(profile,'fixture-ca.pem'));
  const nss = args => promisify(execFile)('podman',['run','--rm','--network=none','--pull=never',
    '-v',profile + ':/profile','localhost/127vaults-nss-fixture:local',...args]);
  await nss(['-N','--empty-password','-d','sql:/profile']);
  await nss(['-A','-d','sql:/profile','-n','disposable Vault CA','-t','C,,','-i','/profile/fixture-ca.pem']);
  const browser = await firefox.launchPersistentContext(profile,{ignoreHTTPSErrors:false});
  try {
    const page = await browser.newPage();
    const response = await page.goto('https://127.0.0.1:'+port+'/api/v1/vaults');
    assert.equal(response.status(),401);
    assert.match(await response.text(),/authentication_required/);
    const signing = await page.evaluate(async () => {
      try { await crypto.subtle.generateKey('ML-DSA-65',false,['sign','verify']); return 'supported'; }
      catch(error) { return error.name; }
    });
    console.log('Firefox',browser.browser().version(),'nonextractable ML-DSA-65 device key generation:',signing);
    if (authenticate) await authenticate(page);
  } finally { await browser.close(); }
}
