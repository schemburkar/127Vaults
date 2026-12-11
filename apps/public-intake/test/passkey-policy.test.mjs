import test from 'node:test';
import assert from 'node:assert/strict';
import { SettingsService } from '@simplewebauthn/server';
import { handlePasskeys, passkeyAlgorithms } from '../cloudflare/customer-passkeys.mjs';
import { cose, isoCBOR } from '@simplewebauthn/server/helpers';
import { base64url, encryptionKey, limitIdentity, limiterKey, seal } from '../cloudflare/crypto.mjs';
import { randomBytes } from 'node:crypto';

test('default passkey suites require PQ and compatibility must be explicitly enabled', async () => {
  const original = SettingsService.runtimeSupportsPQC;
  try {
    SettingsService.runtimeSupportsPQC = () => true;
    assert.deepEqual(await passkeyAlgorithms(), [-49, -48, -50]);
    assert.deepEqual(await passkeyAlgorithms({ allowClassical: true }), [-49, -48, -50, -7, -257]);
    SettingsService.runtimeSupportsPQC = () => false;
    await assert.rejects(passkeyAlgorithms(), /pqc_passkeys_unavailable/);
    assert.deepEqual(await passkeyAlgorithms({ allowClassical: true }), [-7, -257]);
  } finally { SettingsService.runtimeSupportsPQC = original; }
});

test('Manage retains legacy sign-in and reports explicit PQ and legacy registration choices', async t => {
  t.mock.method(SettingsService, 'runtimeSupportsPQC', () => true);
  const origin = 'https://manage.example.test', email = 'passkeys@example.test';
  const rateLimitKey = await limiterKey(randomBytes(32).toString('hex'));
  const account = await limitIdentity(rateLimitKey, `passkey-account:${origin}:${email}`);
  const key = await encryptionKey(randomBytes(32).toString('hex'), 'test-portal');
  const rows = await Promise.all([['classical', -7], ['pq', -49]].map(async ([id, alg]) => ({
    id, created_at: 1000,
    // Algorithm metadata only; these are not signable keys or authentication fixtures.
    payload: await seal({ name: id, publicKey: base64url(isoCBOR.encode(new Map([[cose.COSEKEYS.alg, alg]]))) }, key, `customer-passkey:${id}`),
  })));
  const store = { limiterKey: rateLimitKey, db: {
    prepare(sql) {
      assert.equal(sql, 'SELECT * FROM customer_passkeys WHERE account = ? ORDER BY created_at, id');
      return { bind(value) { assert.equal(value, account); return { all: async () => ({ results: rows }) }; } };
    },
  } };
  const list = async env => (await (await handlePasskeys(new Request(origin + '/api/customer/passkeys'),
    { CUSTOMER_ORIGIN: origin, ...env }, store, 2000, { kind: 'email', email, authenticatedAt: 1000 }, key,
    () => assert.fail('listing is read only'), (status, value) => Response.json(value, { status }))).json());
  const standard = await list({});
  assert.deepEqual(standard.policy, { requiresPqc: false, canRegister: true, defaultAlgorithm:'pqc',pqcAvailable:true,legacyAvailable:true });
  assert.deepEqual(standard.passkeys.map(row => row.canSignIn), [true, true]);
  assert.ok(standard.passkeys.every(row => !('publicKey' in row)));
  const compatible = await list({ CUSTOMER_CLASSICAL_PASSKEYS: '1' });
  assert.deepEqual(compatible.policy, { requiresPqc: false, canRegister: true, defaultAlgorithm:'pqc',pqcAvailable:true,legacyAvailable:true });
  assert.deepEqual(compatible.passkeys.map(row => row.canSignIn), [true, true]);
  t.mock.method(SettingsService, 'runtimeSupportsPQC', () => false);
  const unavailable = await list({});
  assert.deepEqual(unavailable.policy, { requiresPqc: false, canRegister: true, defaultAlgorithm:'pqc',pqcAvailable:false,legacyAvailable:true });
  assert.deepEqual(unavailable.passkeys.map(row => row.canSignIn), [true, false]);
});
