import test from 'node:test';
import assert from 'node:assert/strict';
import { SettingsService } from '@simplewebauthn/server';
import { passkeyAlgorithms } from '../cloudflare/customer-passkeys.mjs';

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
