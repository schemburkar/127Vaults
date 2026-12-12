import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ownerSetupCode } from '../src/owner-code.mjs';

test('owner setup accepts wrapped clipboard text without changing code bytes', () => {
  const code = '127V-B1-' + randomBytes(32).toString('base64url');
  assert.equal(ownerSetupCode(code), code);
  assert.equal(ownerSetupCode(' '+code.slice(0, 20)+' \r\n\t'+code.slice(20)+'\n'), code);
  for (const invalid of [null, '', code.slice(1), code+'x', code+' '.repeat(206), code.replace('-', '+'), code.slice(0,-1)+'!']) {
    assert.equal(ownerSetupCode(invalid), null);
  }
});
