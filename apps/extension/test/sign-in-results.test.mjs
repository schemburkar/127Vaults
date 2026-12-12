import assert from 'node:assert/strict';
import test from 'node:test';
import { signInResults } from '../src/match.mjs';

const url = 'https://example.test/login';
const accounts = [
  { title: 'Work account', website: 'example.test', username: 'Zulu' },
  { title: 'Personal', website: 'www.example.test', username: 'Alice' },
  { title: 'Work', website: 'example.test.invalid', username: 'Alice' },
  { title: 'Work', website: 'https://example.test:444', username: 'Alice' }
];
const keys = [
  { title: 'Key', metadata: { username: 'Max', rpId: 'example.test' }, vaultName: 'Team', sync: { pending: true } },
  { title: 'Key', metadata: { username: 'Ben', rpId: 'example.test' }, vaultName: 'Private' }
];
const results = (query, options) => signInResults(accounts, keys, url, { query, kind: 'all', ...options });

test('account search never expands the eligible site set', () => {
  assert.deepEqual(results('zulu WORK').logins, [accounts[0]]);
  assert.deepEqual(results('work Alice').logins, []);
  assert.deepEqual(results('work', { usernameOnly: true }).logins, []);
  assert.deepEqual(results('alice', { usernameOnly: true }).logins, [accounts[1]]);
  assert.equal(results('nothing').available, 4);
  assert.equal(signInResults(accounts, [], 'http://example.test', { query: '', kind: 'all' }).available, 0);
});

test('filters respect pending, unknown sync status and vault labels', () => {
  assert.deepEqual(results('team max').keys, [keys[0]]);
  assert.deepEqual(results('', { kind: 'pending' }).keys, [keys[0]]);
  assert.deepEqual(results('', { kind: 'pending' }).logins, []);
  assert.deepEqual(results('', { kind: 'login' }).keys, []);
  assert.deepEqual(results('', { kind: 'passkey' }).logins, []);
  assert.deepEqual(results('', { alphabetical: true }).keys, [keys[1], keys[0]]);
  assert.deepEqual(results('', { alphabetical: true }).logins, [accounts[1], accounts[0]]);
  assert.deepEqual(results('').keys.map(key => key.metadata.username), ['Max', 'Ben']);
});

test('identical account labels stay attached to original references across sorting', () => {
  const one = { ...accounts[0], vaultId: 'first', itemId: 'main', vaultCode: 'V-0123456789', itemCode: 'I-0123456789' };
  const two = { ...one, vaultId: 'second', itemId: 'related', entryId: 'entry', vaultCode: 'V-ABCDEF0123' };
  const otherSite = { ...one, vaultId: 'hidden', website: 'other.example.test' };
  const data = [one, otherSite, two, accounts[1]];
  const original = structuredClone(data);
  const { labels, logins } = signInResults(data, [], url, { query: '', kind: 'all', alphabetical: true });
  assert.equal(logins.length, 3);
  assert.equal(logins[0], accounts[1]);
  assert.equal(logins[1], one);
  assert.equal(logins[2], two);
  assert.equal(labels.get(one), 'V-0123456789 / I-0123456789 / Main login / 1 of 2');
  assert.equal(labels.get(two), 'V-ABCDEF0123 / I-0123456789 / Related login / 2 of 2');
  assert.ok(!labels.has(otherSite));
  assert.ok(!labels.has(accounts[1]));
  assert.deepEqual(data, original);
});

test('older sources get local ordinals without exposing internal IDs or unsafe labels', () => {
  const first = { ...accounts[0], vaultId: 'private-id', vaultCode: 'bad vault code', itemCode: 'bad item code' };
  const second = { ...accounts[0], vaultId: 'different-id' };
  const { labels } = signInResults([first, second], [], url, { query: 'work', kind: 'login' });
  assert.equal(labels.get(first), 'Vault 1 / Main login / 1 of 2');
  assert.equal(labels.get(second), 'Vault 2 / Main login / 2 of 2');
});
