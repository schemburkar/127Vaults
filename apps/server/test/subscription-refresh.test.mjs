import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, randomUUID, randomBytes, createPrivateKey } from 'node:crypto';
import { issueSelfHostedLicense } from '../../../scripts/ops/issue-self-hosted-license.mjs';
import { issueLicenseRevocation } from '../../../scripts/ops/issue-license-revocation.mjs';
import { subscriptionLicense } from '../src/subscription-refresh.mjs';
import { verifyLicenseFile, verifyLicenseRevocationFile, verifyLicenseValidationFile, licenseStatus, loadLicenseStatus } from '../src/license-status.mjs';
import { LicenseClock } from '../src/license-clock.mjs';

import { signIssuerRecord } from '../../../scripts/ops/sign-issuer-record.mjs';

// Run the same lifecycle and hostile-input checks for standard PQ and explicitly enabled legacy issuer suites.
function test(name, body) {
  for (const algorithm of ['ed25519', 'ml-dsa-65']) {
    nodeTest(`${name} [${algorithm}]`, t => {
      t.issuerAlgorithm = algorithm;
      return body(t);
    });
  }
}

async function fixture(t, algorithm = t.issuerAlgorithm) {
  const dir = await mkdtemp(join(tmpdir(), 'vaults-subscription-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const privateKeyPem = generateKeyPairSync(algorithm).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const installationId = randomUUID(), now = Date.now();
  const issue = sequence => issueSelfHostedLicense({ allowClassicalIssuer:algorithm === 'ed25519', privateKeyPem, keyId: 'test', installationId,
    plan: 'commercial', majorVersion: null, maxActiveUsers: 8, sequence,
    expiresAt: new Date(now + sequence * 86400000).toISOString(), now: new Date(now) });
  const first = issue(1), second = issue(2);
  const configFile = join(dir, 'config.json'), stateFile = join(dir, 'state.json');
  const refreshToken = randomBytes(32).toString('base64url');
  await writeFile(configFile, JSON.stringify({ refreshUrl: `https://example.com/api/billing/${randomBytes(32).toString('hex')}/refresh`, refreshToken }));
  const keys = JSON.parse(first.publicKeys);
  // The issuer helper returns the public key map used by installation verification.
  const options = { configFile, stateFile, installationId, original: first.license, keys,
    verify: verifyLicenseFile, verifyRevocation: verifyLicenseRevocationFile, verifyValidation: verifyLicenseValidationFile, now };
  const positive = (license = second.license, at = now) => {
    const accepted = verifyLicenseFile(license, keys, installationId);
    const payload = Buffer.from(JSON.stringify({ installationId, licenseId: accepted.licenseId, sequence: accepted.sequence,
      checkedAt: new Date(at).toISOString(), nextCheckAt: new Date(at + 7 * 86400000).toISOString(), validUntil: new Date(at + 30 * 86400000).toISOString() }));
    return { license, validation: signIssuerRecord(createPrivateKey(privateKeyPem),'test','127Vaults licence validation v1',payload,{allowClassical:algorithm === 'ed25519'}) };
  };
  return { ...options, dir, first, second, issue, privateKeyPem, refreshToken, positive };
}
test('subscription refresh verifies signed renewals, coalesces parallel requests and persists across restart', async t => {
  const f = await fixture(t); let calls = 0;
  const fetcher = async (_url, options) => { calls++; assert.equal(options.headers.Authorization, `Bearer ${f.refreshToken}`); return Response.json(f.positive()); };
  const results = await Promise.all(Array.from({ length: 8 }, () => subscriptionLicense({ ...f, fetcher })));
  assert.equal(calls, 1); assert.ok(results.every(v => v.license === f.second.license));
  const cached = await subscriptionLicense({ ...f, fetcher: async () => { throw Error('must use durable state'); } });
  assert.equal(cached.license, f.second.license);
  assert.equal(JSON.parse(await readFile(f.stateFile, 'utf8')).license, f.second.license);
});
test('subscription provider outages and rollback attempts cannot extend or replace the last signed license', async t => {
  const f = await fixture(t);
  await subscriptionLicense({ ...f, fetcher: async () => Response.json(f.positive()) });
  let at = f.now;
  for (const fetcher of [async () => { throw Error('offline'); }, async () => Response.json({ license: f.first.license }),
    async () => Response.json({ license: f.second.license.replace('signature', 'forged') })]) {
    const result = await subscriptionLicense({ ...f, now: at += 8 * 86400000, fetcher });
    assert.equal(result.license, f.second.license);
    assert.equal(licenseStatus(verifyLicenseFile(result.license, f.keys, f.installationId), new Date(f.now + 3 * 86400000)).mode, 'read-only');
  }
});
test('subscription refresh retains signed revocations through provider outages', async t => {
  const f = await fixture(t);
  const license = verifyLicenseFile(f.second.license, f.keys, f.installationId);
  const result = issueLicenseRevocation({ allowClassicalIssuer:t.issuerAlgorithm === 'ed25519', privateKeyPem: f.privateKeyPem, keyId: 'test', installationId: f.installationId,
    licenseId: license.licenseId, revokedAt: 'now', now: new Date(f.now) });
  const revocation = result;
  const accepted = await subscriptionLicense({ ...f, fetcher: async () => Response.json({ license: f.second.license, revocation }) });
  assert.equal(accepted.revocation, revocation);
  const offline = await subscriptionLicense({ ...f, now: f.now + 86400000, fetcher: async () => { throw Error('offline'); } });
  assert.equal(offline.revocation, revocation);
});

test('subscription refresh cannot race another process holding the durable state lock', async t => {
  const f = await fixture(t);
  await writeFile(`${f.stateFile}.lock`, '');
  let requests = 0;
  const result = await subscriptionLicense({ ...f, fetcher: async () => { requests++; return Response.json(f.positive()); } });
  assert.equal(result.license, f.first.license); assert.equal(requests, 0);
});

test('seven-day checks and retries survive restarts without extending the signed thirty-day offline allowance', async t => {
  const f = await fixture(t); let calls = 0;
  const online = async () => { calls++; return Response.json(f.positive()); };
  const first = await subscriptionLicense({ ...f, fetcher: online });
  assert.equal(first.validationState, 'current');
  for (const day of [0, 1, 5, 6]) await subscriptionLicense({ ...f, now: f.now + day * 86400000, fetcher: online });
  assert.equal(calls, 1);
  const offline = async () => { calls++; throw Error('offline'); };
  for (const day of [7, 8, 12, 13]) await subscriptionLicense({ ...f, now: f.now + day * 86400000, fetcher: offline });
  assert.equal(calls, 2);
  assert.equal((await subscriptionLicense({ ...f, now: f.now + 14 * 86400000, fetcher: offline })).validationState, 'current');
  const stale = await subscriptionLicense({ ...f, now: f.now + 30 * 86400000, fetcher: offline });
  assert.equal(stale.validationState, 'overdue');
  assert.equal(stale.offlineUntil, first.offlineUntil);
  // A forged scheduling timestamp cannot grant validity after lease expiry.
  const saved = JSON.parse(await readFile(f.stateFile, 'utf8'));
  await writeFile(f.stateFile, JSON.stringify({ ...saved, attemptedAt: f.now + 31 * 86400000 }));
  assert.equal((await subscriptionLicense({ ...f, now: f.now + 31 * 86400000, fetcher: offline })).validationState, 'overdue');
});

test('a revoked server stops checking and cannot lose its signed revocation during restart or outage', async t => {
  const f = await fixture(t), license = verifyLicenseFile(f.second.license, f.keys, f.installationId);
  const revocation = issueLicenseRevocation({ allowClassicalIssuer:t.issuerAlgorithm === 'ed25519', privateKeyPem: f.privateKeyPem, keyId: 'test', installationId: f.installationId,
    licenseId: license.licenseId, revokedAt: 'now', now: new Date(f.now) });
  await subscriptionLicense({ ...f, fetcher: async () => Response.json({ license: f.second.license, revocation }) });
  let calls = 0;
  const result = await subscriptionLicense({ ...f, now: f.now + 40 * 86400000, fetcher: async () => { calls++; throw Error('offline'); } });
  assert.equal(calls, 0); assert.equal(result.revocation, revocation);
});

test('missing, forged, cross-installation, replayed and oversized leases cannot establish or extend validity', async t => {
  for (const invalid of ['missing', 'forged', 'wrong-installation', 'oversized', 'future']) {
    const f = await fixture(t);
    let result = f.positive();
    if (invalid === 'missing') delete result.validation;
    if (invalid === 'forged') result.validation = result.validation.replace('signature', 'invalid');
    if (invalid === 'wrong-installation') {
      const other = await fixture(t); result = other.positive();
    }
    if (invalid === 'oversized') result.validation = 'x'.repeat(25000);
    if (invalid === 'future') result = f.positive(f.second.license, f.now + 86400000);
    const accepted = await subscriptionLicense({ ...f, fetcher: async () => Response.json(result) });
    assert.equal(accepted.validationState, 'overdue'); assert.equal(accepted.license, f.first.license);
  }
  const f = await fixture(t);
  await subscriptionLicense({ ...f, fetcher: async () => Response.json(f.positive()) });
  const at = f.now + 31 * 86400000;
  assert.equal((await subscriptionLicense({ ...f, now: at, fetcher: async () => Response.json(f.positive()) })).validationState, 'overdue');
  await assert.rejects(subscriptionLicense({ ...f, now: NaN }), /invalid_license_clock/);
});

test('stale process locks recover automatically and malformed local state fails closed', async t => {
  const f = await fixture(t);
  await writeFile(`${f.stateFile}.lock`, 'previous process');
  const past = new Date(Date.now() - 120000); await utimes(`${f.stateFile}.lock`, past, past);
  assert.equal((await subscriptionLicense({ ...f, fetcher: async () => Response.json(f.positive()) })).validationState, 'current');
  await writeFile(f.stateFile, 'x'.repeat(24577));
  await assert.rejects(subscriptionLicense({ ...f }), /license_state_too_large/);
});

test('offline grace changes actual licence status to read-only, revalidation recovers and clock rollback stays locked', async t => {
  const f = await fixture(t), original = f.issue(90).license;
  const licenseFile = join(f.dir, 'license.json'), publicKeyFile = join(f.dir, 'keys.json');
  await writeFile(licenseFile, original); await writeFile(publicKeyFile, JSON.stringify(f.keys));
  let wall = f.now, clock = new LicenseClock(join(f.dir, 'clock.json'), { wallNow: () => wall });
  const options = { licenseFile, publicKeyFile, installationId: f.installationId, subscriptionFile: f.configFile };
  const online = () => Response.json(f.positive(original, wall));
  const offline = () => { throw Error('offline'); };
  assert.equal((await loadLicenseStatus({ ...options, clock, fetcher: online })).mode, 'active');
  wall = f.now + 7 * 86400000;
  assert.equal((await loadLicenseStatus({ ...options, clock, fetcher: offline })).mode, 'active');
  wall = f.now + 30 * 86400000;
  const overdue = await loadLicenseStatus({ ...options, clock, fetcher: offline });
  assert.equal(overdue.mode, 'read-only'); assert.equal(overdue.validation.state, 'overdue');
  wall = f.now + 37 * 86400000;
  assert.equal((await loadLicenseStatus({ ...options, clock, fetcher: online })).mode, 'active');
  // Restart loads the persisted high-water mark, not an in-memory clock.
  wall = f.now;
  clock = new LicenseClock(join(f.dir, 'clock.json'), { wallNow: () => wall });
  assert.equal((await loadLicenseStatus({ ...options, clock, fetcher: offline })).mode, 'locked');
});

test('credential rotation can recover an overdue server without inheriting the previous failed-request delay', async t => {
  const f = await fixture(t), at = f.now + 31 * 86400000;
  await subscriptionLicense({ ...f, fetcher: async () => Response.json(f.positive()) });
  await subscriptionLicense({ ...f, now: at, fetcher: async () => { throw Error('old credential rejected'); } });
  const config = JSON.parse(await readFile(f.configFile, 'utf8'));
  await writeFile(f.configFile, JSON.stringify({ ...config, refreshToken: randomBytes(32).toString('base64url') }));
  const result = await subscriptionLicense({ ...f, now: at, fetcher: async () => Response.json(f.positive(f.second.license, at)) });
  assert.equal(result.validationState, 'current');
});
nodeTest('ML-DSA renewal and lease survive restart offline and expire without extending trust', async t => {
  const f = await fixture(t,'ml-dsa-65');
  const online = await subscriptionLicense({...f,fetcher:async () => Response.json(f.positive())});
  assert.equal(online.license,f.second.license);
  assert.equal(online.validationState,'current');
  const offline = now => subscriptionLicense({...f,now,fetcher:async () => {throw Error('offline');}});
  assert.equal((await offline(f.now + 86400000)).validationState,'current');
  assert.equal((await offline(f.now + 31 * 86400000)).validationState,'overdue');
});


test('failed initial validation exposes a safe reason and supports retry without new credentials',async t=>{
 const f=await fixture(t);let calls=0;
 const outage=async()=>{calls++;throw new TypeError('must never persist provider details',{cause:{code:'EAI_AGAIN'}});};
 const failed=await subscriptionLicense({...f,fetcher:outage});
 assert.equal(failed.validationState,'overdue');assert.equal(failed.lastError,'license_dns_unavailable');
 await subscriptionLicense({...f,now:f.now+1000,fetcher:outage});assert.equal(calls,1);
 const retried=await subscriptionLicense({...f,now:f.now+60001,fetcher:async()=>Response.json(f.positive(f.first.license,f.now+60001))});
 assert.equal(retried.validationState,'current');assert.equal(retried.lastError,null);
 const saved=await readFile(f.stateFile,'utf8');assert.ok(!saved.includes(f.refreshToken));assert.ok(!saved.includes('provider details'));
});

test('host-local explicit retry bypasses failed scheduling but cannot bypass signed validation',async t=>{
 const f=await fixture(t);
 await subscriptionLicense({...f,fetcher:async()=>new Response('',{status:503})});
 const failed=await subscriptionLicense({...f,force:true,fetcher:async()=>Response.json({license:f.first.license})});
 assert.equal(failed.validationState,'overdue');
 const accepted=await subscriptionLicense({...f,force:true,fetcher:async()=>Response.json(f.positive())});
 assert.equal(accepted.validationState,'current');
});
