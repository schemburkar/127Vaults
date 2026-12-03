import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { issueSelfHostedLicense } from '../../../scripts/ops/issue-self-hosted-license.mjs';
import { verifyLicenseFile } from '../src/license-status.mjs';

function fixture() {
  const installationId = randomUUID();
  const pair = generateKeyPairSync('ml-dsa-65');
  const issued = issueSelfHostedLicense({ installationId, keyId: 'current',
    privateKeyPem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    plan: 'commercial', majorVersion: null, maxActiveUsers: 2, sequence: 1,
    expiresAt: new Date(Date.now() + 86400000).toISOString() });
  const keys = JSON.parse(issued.publicKeys);
  return { ...issued, installationId, keys,
    verify: (source, pins = keys) => verifyLicenseFile(source, pins, installationId) };
}

test('ML-DSA issuer headers, signatures and payloads reject malformed shapes and substitutions', () => {
  const f = fixture(), envelope = JSON.parse(f.license);
  const header = JSON.parse(Buffer.from(envelope.protected, 'base64url'));
  assert.equal(f.verify(f.license).keyId, 'current');
  for (const replacement of [null, [], {}, { ...header, alg: 'Ed25519' },
    { ...header, kid: 'unknown' }, { ...header, typ: 'application/127vaults-revocation+jws' },
    { ...header, crit: ['unknown'] }]) {
    const source = { ...envelope, protected: Buffer.from(JSON.stringify(replacement)).toString('base64url') };
    assert.throws(() => f.verify(JSON.stringify(source)), /invalid_license/);
  }
  for (const replacement of [null, [], {}, { ...envelope, header },
    { ...envelope, protected: envelope.protected + '=' },
    { ...envelope, payload: '{}' }, { ...envelope, payload: [] },
    { ...envelope, signature: [] }, { ...envelope, signature: envelope.signature.slice(1) },
    { ...envelope, signature: envelope.signature + '=' }]) {
    assert.throws(() => f.verify(JSON.stringify(replacement)), /invalid_license/);
  }
  assert.throws(() => f.verify(' '.repeat(8193)), /invalid_license/);
  assert.throws(() => f.verify(JSON.stringify({ ...envelope, payload: 'A'.repeat(8193) })), /invalid_license/);
});

test('ML-DSA pins permit same-suite overlap, reject mixed suites and stop trusting retired issuers', () => {
  const f = fixture();
  const replacement = generateKeyPairSync('ml-dsa-65').publicKey.export({ type: 'spki', format: 'pem' });
  const overlap = { ...f.keys, replacement };
  assert.equal(f.verify(f.license, overlap).sequence, 1);
  assert.throws(() => f.verify(f.license, { replacement }), /invalid_license/);
  const legacy = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  assert.throws(() => f.verify(f.license, { ...overlap, legacy }), /invalid_license/);
  assert.throws(() => f.verify(f.license, { current: replacement }), /invalid_license/);
  assert.throws(() => f.verify(f.license, { current: 'x'.repeat(4097) }), /invalid_license/);
});
