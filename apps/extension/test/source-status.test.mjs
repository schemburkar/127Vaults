import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceStatus } from '../src/source-status.mjs';

test('offline source reports verified snapshot age without implying live freshness', () => {
  const rendered = sourceStatus({ localUnlocked: true, online: false, sync: { lastVerifiedSyncAt: 1_700_000_000 } }, 'en-US');
  assert.match(rendered, /Offline copy; may be stale/);
  assert.match(rendered, /last synced/);
});

test('legacy replicas report unknown sync time', () => {
  assert.match(sourceStatus({ active: true, online: false, sync: { lastVerifiedSyncAt: null } }), /unknown/);
  assert.match(sourceStatus({ active: false, localUnlocked: false }), /locked/);
});

test('online agent state does not claim the server is reachable', () => {
  assert.match(sourceStatus({ active: true, online: true, sync: { lastVerifiedSyncAt: null } }), /server not checked/);
});

test('freshness advice prioritizes trust and changes over snapshot age', async () => {
  const { freshnessAdvice } = await import('../src/source-status.mjs');
  const now = 1900000000000;
  const client = { id: 'desktop', active: true, online: true };
  const advice = sync => freshnessAdvice({ ...client, sync }, now);
  assert.equal(freshnessAdvice(null, now), '');
  assert.equal(freshnessAdvice({ ...client, active: false }, now), '');
  assert.equal(advice({ lastVerifiedSyncAt: now / 1000 }), '');
  assert.equal(advice({ lastVerifiedSyncAt: now / 1000 - 86399 }), '');
  assert.match(advice({ lastVerifiedSyncAt: now / 1000 - 86400 }), /at least a day/);
  assert.match(advice({ lastVerifiedSyncAt: now / 1000 + 1 }), /unavailable/);
  assert.match(advice({ lastVerifiedSyncAt: null }), /unavailable/);
  assert.match(advice({ lastVerifiedSyncAt: 'invalid', pending: -1 }), /unavailable/);
  assert.match(advice({ conflicts: 1, peerTrustRequired: true }), /identity/);
  assert.match(advice({ conflicts: 1, pending: 4 }), /Conflicting/);
  assert.match(advice({ pending: 1 }), /waiting to sync/);
  assert.match(advice({ syncErrors: 1 }), /Sync errors/);
  assert.match(advice({ unverifiedAcknowledgements: 1 }), /verification/);
  assert.match(freshnessAdvice({ active: true, id: 'cli', online: false }, now), /Offline copy.*CLI/);
});
