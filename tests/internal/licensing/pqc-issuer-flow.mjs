import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { verifyLicenseFile, verifyLicenseRevocationFile, verifyLicenseValidationFile } from '../../../apps/server/src/license-status.mjs';

const require = createRequire(import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve('wrangler/package.json'))('miniflare');
const {privateKey,publicKey} = generateKeyPairSync('ml-dsa-65');
const pub = publicKey.export({type:'spki',format:'pem'});
const keyId = 'isolated-issuer';
const installationId = randomUUID();
const bundle = await build({entryPoints:[fileURLToPath(new URL('./fixtures/pqc-issuer-flow-worker.mjs',import.meta.url))],bundle:true,format:'esm',write:false});
const worker = new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',modules:true,compatibilityDate:'2026-07-01',
  compatibilityFlags:['webcrypto_modern_algorithms'],script:bundle.outputFiles[0].text,bindings:{
    TRIAL_ISSUER_KEY_ID:keyId,installationId,fixturePublic:pub,fixturePrivate:JSON.stringify(privateKey.export({format:'jwk'}))}}));
try {
  const response = await worker.dispatchFetch('http://fixture.invalid');
  if (!response.ok) throw Error(await response.text());
  const {license,validation,revocation} = await response.json();
  const pins = {[keyId]:pub};
  const accepted = verifyLicenseFile(license,pins,installationId);
  verifyLicenseValidationFile(validation,pins,installationId,accepted);
  verifyLicenseRevocationFile(revocation,pins,installationId,accepted.licenseId);
  assert.throws(() => verifyLicenseFile(validation,pins,installationId));
  assert.throws(() => verifyLicenseFile(license,{},installationId));
  const legacy = generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'});
  assert.throws(() => verifyLicenseFile(license,{...pins,legacy},installationId));
  const renamed = JSON.parse(license);
  const header = JSON.parse(Buffer.from(renamed.protected,'base64url'));
  renamed.protected = Buffer.from(JSON.stringify({...header,kid:'replacement'})).toString('base64url');
  assert.throws(() => verifyLicenseFile(JSON.stringify(renamed),{replacement:pub},installationId));
  const modified = JSON.parse(license);
  modified.payload = Buffer.from('{}').toString('base64url');
  assert.throws(() => verifyLicenseFile(JSON.stringify(modified),pins,installationId));
  console.log('Worker billing issuance, validation and revocation verified by the self-hosted server; invalid purpose, removed pin and tampering rejected.');
} finally { await worker.dispose(); }
