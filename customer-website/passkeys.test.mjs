import test from 'node:test';
import assert from 'node:assert/strict';
import { passkeyErrorMessage } from './portal-client.mjs';

test('Manage explains provider rejection during creation without claiming cancellation is incompatibility', () => {
  const context = { operation: 'register', requiresPqc: true };
  for (const name of ['NotSupportedError', 'NotAllowedError']) {
    const message = passkeyErrorMessage(new DOMException('Browser error', name), context);
    assert.match(message, /No passkey was added/);
    assert.match(message, /ML-DSA/);
    assert.match(message, /email codes/);
  }
  assert.match(passkeyErrorMessage(new DOMException('', 'NotAllowedError')), /cancelled/);
  assert.match(passkeyErrorMessage(new DOMException('', 'InvalidStateError'), context), /already registered/);
  assert.doesNotMatch(passkeyErrorMessage(new DOMException('', 'NotSupportedError'), { operation: 'register' }), /ML-DSA/);
  assert.equal(passkeyErrorMessage(Error('Site error'), context), 'Site error');
});
