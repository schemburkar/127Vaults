import test from 'node:test';
import assert from 'node:assert/strict';
import { offlineSnapshot, preparationSteps } from '../src/offline-review.ts';

const base = {
  activeVaultCount: 1, vaultCount: 2, pending: 0, conflicts: 0, syncErrors: 0,
  unverifiedAcknowledgements: 0, peerTrustRequired: false, offlineRecordPresent: true,
  online: true, lastVerifiedSyncAt: 100,
};

test('only the expected local summary is retained for offline review', () => {
  assert.deepEqual(offlineSnapshot({ ...base, offlineReason: 'private fixture message', names: ['private'] }), base);
  for (const invalid of [undefined, null, [], {}, { ...base, activeVaultCount: 3 },
    { ...base, syncErrors: 4 }, { ...base, pending: -1 }, { ...base, online: 'yes' },
    { ...base, lastVerifiedSyncAt: -1 }, { ...base, unverifiedAcknowledgements: 1.5 }]) {
    assert.equal(offlineSnapshot(invalid), null);
  }
});

test('offline review keeps uncertainty visible and lists simultaneous concerns', () => {
  const { verifiedAt, actions } = preparationSteps(base, 101000);
  assert.equal(verifiedAt.getTime(), 100000);
  assert.deepEqual(actions, []);
  for (const timestamp of [0, null, 102]) {
    const invalid = preparationSteps({ ...base, lastVerifiedSyncAt: timestamp }, 101000);
    assert.equal(invalid.verifiedAt, null);
    assert.match(invalid.actions[0], /clock/);
  }
  const review = preparationSteps({ ...base, online: false, pending: 1, syncErrors: 1,
    offlineRecordPresent: false, activeVaultCount: 0, conflicts: 1,
    peerTrustRequired: true, unverifiedAcknowledgements: 2 }, 101000);
  assert.equal(review.actions.length, 8);
  assert.match(review.actions[0], /server identity/);
  assert.match(review.actions.join(' '), /only here/);
});
