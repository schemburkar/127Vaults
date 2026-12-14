import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { siteAssets } from '../scripts/sites/assets.mjs';
import { installerStages, readProgress, stages, stepForAnchor } from './setup-guide.mjs';

test('Mac guide links select the checklist step containing the instructions', () => {
  const document = { getElementById: id => id === 'macos'
    ? { closest: () => ({ dataset: { setupStep: 'prerequisites' } }) } : null };
  assert.equal(stepForAnchor(document, 'macos'), 0);
  assert.equal(stepForAnchor(document, 'clients'), 5);
  assert.equal(stepForAnchor(document, 'unknown'), -1);
});

test('the installer and manual guides each have ordered steps and a separate public and Manage route', async () => {
  for (const [file, expected] of [['setup-guide.html', installerStages], ['setup-guide-manual.html', stages]]) {
    const guide = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.deepEqual([...guide.matchAll(/data-setup-step="([a-z]+)"/g)].map(match => match[1]), expected);
    assert.deepEqual([...guide.matchAll(/data-step-link="([a-z]+)"/g)].map(match => match[1]), expected);
    assert.ok(siteAssets.public.includes(file));
    assert.ok(siteAssets.customer.includes(file));
    assert.ok(!siteAssets.admin.includes(file));
  }
  const recovery = JSON.stringify({ version: 1, step: 7, completed: [] });
  assert.equal(readProgress(recovery, installerStages).step, 7);
  assert.equal(readProgress(recovery, stages).step, 0);
});

test('resume accepts checklist identifiers only and never restores supplied secrets or addresses', () => {
  assert.deepEqual(readProgress(JSON.stringify({ version: 1, step: 3, completed: ['prerequisites', 'packages', 'packages'],
    password: 'not-saved', endpoint: 'not-saved' })), { version: 1, step: 3, completed: ['prerequisites', 'packages'] });
  for (const invalid of [null, '{', '{}', JSON.stringify({version:1,step:100,completed:[]}),
    JSON.stringify({version:1,step:0,completed:['secret']})]) {
    assert.deepEqual(readProgress(invalid), {version:1,step:0,completed:[]});
  }
  assert.equal(stages.length, 7);
});
