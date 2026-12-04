// Disposable packaged-extension fixture. No native host or live vault is opened.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, appendFile, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { packageExtension } from './release/package.mjs';
import { verifyRegistrationResponse, verifyAuthenticationResponse } from '@simplewebauthn/server';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
const directory = await mkdtemp(join(tmpdir(), '127v-pqc-extension-'));
let context;
try {
  await packageExtension(directory);
  const extension = join(directory, '127vaults-extension');
  // Only the disposable fixture exposes a test driver. The production worker,
  // static module imports, CSP and WASM bytes are retained verbatim.
  await appendFile(join(extension, 'src/background.mjs'), `
import {createPasskey,assertPasskey} from './passkeys.mjs';
globalThis.pqcFixture = async ({options,origin,get}) => {
  const made=await createPasskey(options,origin,true);
  const assertion=await assertPasskey(made.metadata,made.privateKey,get,origin,true);
  let refusedOrigin=false,refusedUnverified=false;
  try{await assertPasskey(made.metadata,made.privateKey,get,'https://evil.example.invalid',true)}catch{refusedOrigin=true}
  try{await assertPasskey(made.metadata,made.privateKey,get,origin,false)}catch{refusedUnverified=true}
  return {registration:made.response,assertion,algorithm:made.metadata.algorithm,refusedOrigin,refusedUnverified};
};
`);
  context = await chromium.launchPersistentContext(join(directory, 'profile'), {
    channel: 'msedge', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 20000 });
  assert.match(worker.url(), /^chrome-extension:\/\//);
  const errors = [];
  context.on('weberror', error => errors.push(error.error().message));
  const fresh = () => randomBytes(32).toString('base64url');
  const origin = 'https://pq-worker.example.invalid', rpID = new URL(origin).hostname;
  const options = { challenge: fresh(), rp: { id: rpID, name: 'Synthetic RP' },
    user: { id: fresh(), name: 'synthetic', displayName: 'Synthetic' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -49 }] };
  const get = { challenge: fresh(), rpId: rpID, userVerification: 'required' };
  const result = await worker.evaluate(input => globalThis.pqcFixture(input), { options, origin, get });
  assert.equal(result.algorithm, -49);
  assert.equal(result.refusedOrigin, true);
  assert.equal(result.refusedUnverified, true);
  const registration = await verifyRegistrationResponse({ response: result.registration,
    expectedChallenge: options.challenge, expectedOrigin: origin, expectedRPID: rpID,
    supportedAlgorithmIDs: [-49], requireUserVerification: true });
  assert.equal(registration.verified, true);
  assert.equal((await verifyAuthenticationResponse({ response: result.assertion,
    expectedChallenge: get.challenge, expectedOrigin: origin, expectedRPID: rpID,
    credential: registration.registrationInfo.credential, requireUserVerification: true })).verified, true);
  assert.deepEqual(errors, []);
  const digest = createHash('sha256');
  for (const path of ['apps/extension/src/background.mjs', 'apps/extension/src/passkeys.mjs', 'apps/extension/manifest.json', 'packages/domain/src/passkey-metadata.mjs', 'apps/web/wasm/vaults_browser_fixture_bg.wasm', 'scripts/extension-assets.mjs']) digest.update(path).update(await readFile(path));
  await writeFile('docs/security/pqc-extension-browser-verification.json', JSON.stringify({
    checkedAt: new Date().toISOString(), sourceDigest: digest.digest('hex'), browser: 'Edge',
    version: context.browser().version(), mode: 'packaged MV3 service worker',
    checks: ['production static worker imports and packaged WASM load under extension CSP', 'ML-DSA-65 selected ahead of ES256', 'standard registration and assertion independently verified', 'wrong origin and missing user verification refused'],
    productionAccounts: false, productionKeys: false, nativeHostOpened: false,
  }, null, 2) + '\n');
  console.log('Packaged Edge MV3 worker ML-DSA-65 registration and assertion passed.');
} finally {
  await context?.close();
  const target = resolve(directory);
  if (!target.startsWith(resolve(tmpdir()) + sep) || !target.split(sep).at(-1).startsWith('127v-pqc-extension-')) throw Error('Unsafe fixture cleanup target');
  await rm(target, { recursive: true, force: true });
}
