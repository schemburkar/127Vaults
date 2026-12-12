import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewFindings } from '../src/health-review.ts';

const settings = { query: '', category: 'All issues', order: 'priority', vault: '' };
const findings = [
  { vaultId: 'home', itemId: 'one', title: 'Account', label: 'Password', issues: ['Short password'] },
  { vaultId: 'work', itemId: 'one', title: 'Account', label: 'Password', issues: ['Reused across 2 items'] },
  { vaultId: 'home', itemId: 'two', title: 'Work email', label: 'Password', issues: ['Common or predictable pattern'] },
  { vaultId: 'work', itemId: 'one', title: 'Account', label: 'Secondary password', issues: ['Found in known breaches'] },
  { vaultId: 'home', itemId: 'three', title: 'Mail', label: 'Password', website: 'https://example.invalid', issues: ['Reused across 2 items'] },
];

test('review separates vaults and groups multiple affected fields in priority order', () => {
  const { rows, counts, affectedFields } = reviewFindings(findings, settings);
  assert.equal(affectedFields, 5);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0].fields, [findings[1], findings[3]]);
  assert.deepEqual(rows.map(row => row.priority), [3, 2, 1, 0]);
  assert.equal(counts.get('All issues'), 5);
  assert.equal(counts.get('Reused'), 2);
  assert.equal(counts.get('Breached'), 1);
  assert.equal(rows.at(-1).first.vaultId, 'home');
});

test('category counts reflect search and vault scope while preserving other categories', () => {
  const { rows, counts } = reviewFindings(findings, { ...settings, vault: 'home', category: 'Reused' });
  assert.equal(counts.get('Breached'), 0);
  assert.equal(counts.get('Short'), 1);
  assert.equal(counts.get('All issues'), 3);
  assert.deepEqual(rows.map(row => row.first), [findings[4]]);
  assert.equal(reviewFindings(findings, { ...settings, query: ' EXAMPLE  mail ' }).rows.length, 1);
  assert.equal(reviewFindings(findings, { ...settings, query: 'Secondary password' }).rows.length, 0);
  assert.equal(reviewFindings(findings, { ...settings, vault: 'missing' }).rows.length, 0);
});

test('title ordering is stable and keeps the scanner data unchanged', () => {
  const copy = structuredClone(findings);
  const { rows } = reviewFindings(findings, { ...settings, order: 'title' });
  assert.deepEqual(rows.map(row => row.first.title), ['Account', 'Account', 'Mail', 'Work email']);
  assert.deepEqual(findings, copy);
});
