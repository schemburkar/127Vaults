import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { verifyLicenseFile, verifyLicenseRevocationFile, verifyLicenseValidationFile } from '../../../apps/server/src/license-status.mjs';

const require = createRequire(import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve('wrangler/package.json'))('miniflare');
const {privateKey,publicKey} = generateKeyPairSync('ml-dsa-65');
const pub = publicKey.export({type:'spki',format:'pem'});
const keyId = 'isolated-issuer';
const installationId = randomUUID();
const source = `
import { issuer,signEnvelope } from './apps/public-intake/cloudflare/crypto.mjs';
import { issuePersonalLicense } from './apps/public-intake/cloudflare/billing.mjs';
import { signedValidation } from './apps/public-intake/cloudflare/license-validation.mjs';
export default {async fetch(request,env) { try {
  const now = Date.now(), kid = env.TRIAL_ISSUER_KEY_ID;
  const signingKey = await issuer(env.fixturePrivate,env.fixturePublic,'ML-DSA-65');
  const release = async () => ({signingKey,catalogue:{issuerPublicKeys:{[kid]:env.fixturePublic}}});
  const record = {installationId:env.installationId,serverMajorVersion:1,maxUsers:2,billing:{paidThrough:new Date(now+86400000).toISOString()}};
  const license = await issuePersonalLicense(record,signingKey,kid,now);
  const {validation} = await signedValidation({license},env,release,now);
  const {licenseId} = JSON.parse(atob(JSON.parse(license).payload.replaceAll('-','+').replaceAll('_','/')));
  const date = new Date(now).toISOString();
  const revocation = await signEnvelope(signingKey,kid,'127Vaults license revocation v1',{
    installationId:env.installationId,licenseId,revocationId:crypto.randomUUID(),issuedAt:date,revokedAt:date});
  return Response.json({license,validation,revocation});
} catch(error) { return new Response(error.name + " " + error.message,{status:500}); } }};`;
const bundle = await build({stdin:{contents:source,resolveDir:process.cwd()},bundle:true,format:'esm',write:false});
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
