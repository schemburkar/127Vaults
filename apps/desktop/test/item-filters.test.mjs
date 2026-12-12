import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultFilters, filterIndex, websiteGroups, websiteHost } from '../src/item-filters.ts';

const vaults = new Map([['a', 'Home'], ['b', 'Shared projects']]);
const items = [
  { vaultId: 'a', title: 'Mail', website: 'https://accounts.example/auth', itemType: 'login' },
  { vaultId: 'b', title: 'mail', website: 'https://work.example/accounts.example', itemType: 'login' },
  { vaultId: 'b', title: 'Hosting', website: 'accounts.example:8443', itemType: 'login', favorite: true },
  { vaultId: 'a', title: 'Travel', website: '', itemType: 'note' },
  { vaultId: 'a', title: 'Legacy', website: '   ', itemType: 'login' },
  { vaultId: 'a', title: 'Personal', website: 'sub.accounts.example', itemType: 'login' },
];
const find = (query = '', filters = {}, type = 'all', favorites = false) =>
  filterIndex(items, vaults, query, { ...defaultFilters, ...filters }, type, favorites);

test('search words across index metadata and limit the field explicitly', () => {
  assert.deepEqual(find('auth MAIL'), [items[0]]);
  assert.deepEqual(find('  auth  MAIL  '), [items[0]]);
  assert.deepEqual(find('auth MAIL', { search: 'title' }), []);
  assert.deepEqual(find('projects SHARED', { search: 'vault' }), [items[2], items[1]]);
  assert.deepEqual(find('Home', { search: 'vault' }, 'note'), [items[3]]);
  assert.deepEqual(find('projects', { search: 'vault' }, 'all', true), [items[2]]);
});

test('host comparisons use the parsed host even with ports or paths', () => {
  assert.deepEqual(find('ACCOUNTS.EXAMPLE', { search: 'host' }), [items[2], items[0]]);
  assert.deepEqual(find('https://accounts.example/other', { search: 'host' }), [items[2], items[0]]);
  assert.deepEqual(find('accounts.example.invalid', { search: 'host' }), []);
  assert.deepEqual(find('https://', { search: 'host' }), []);
  for (const value of ['//accounts.example', 'file:///accounts.example', 'https://test@accounts.example',
    'https://accounts.example:bad', 'https://exam ple.test', '*', 'x'.repeat(4097)]) {
    assert.equal(websiteHost(value), '');
  }
});

test('review filters compose inside the visible selection', () => {
  assert.deepEqual(find('', { review: 'missing' }), [items[4]]);
  assert.deepEqual(find('', { review: 'repeated' }), [items[0], items[1]]);
  assert.deepEqual(find('work', { review: 'repeated' }), []);
  assert.deepEqual(find('Home', { search: 'vault', review: 'repeated' }), []);
  assert.deepEqual(find('', {}, 'note'), [items[3]]);
});

test('website grouping and favorite ordering preserve the original index', () => {
  const original = structuredClone(items);
  const favorites = filterIndex([...items, { title: 'Zed', website: '', favorite: true }], vaults, '',
    { ...defaultFilters, order: 'favorites' }, 'all', false);
  assert.deepEqual(favorites.slice(0, 2).map(item => item.title), ['Hosting', 'Zed']);
  const groups = websiteGroups(find());
  assert.deepEqual(groups.map(group => group.key), ['accounts.example', 'sub.accounts.example', 'work.example', '']);
  assert.deepEqual(groups[0].items, [items[2], items[0]]);
  assert.equal(groups.at(-1).items.length, 2);
  assert.deepEqual(items, original);
});
