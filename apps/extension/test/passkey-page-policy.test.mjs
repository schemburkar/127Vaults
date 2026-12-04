import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('active page adapter never silently invokes native credentials after unsupported or rejected requests', async () => {
  let nativeCalls = 0;
  const listeners = [];
  const location = { origin: 'https://fixture.example.invalid', hostname: 'fixture.example.invalid' };
  const window = {
    addEventListener(_event, listener) { listeners.push(listener); },
    postMessage(message) {
      if (message.channel === '127vaults.passkey.request') for (const listener of listeners) listener({
        source: window, origin: location.origin, data: { channel: '127vaults.passkey.response', id: message.id, error: 'Unsupported PQ passkey request.' },
      });
    },
  };
  window.top = window;
  const navigator = { credentials: { async create() { nativeCalls++; }, async get() { nativeCalls++; } } };
  vm.runInNewContext(await readFile(new URL('../src/passkey-page.js', import.meta.url), 'utf8'), {
    window, location, navigator, crypto, DOMException, Promise, Uint8Array, ArrayBuffer,
    setTimeout, clearTimeout, btoa, atob,
  });
  const publicKey = { challenge: crypto.getRandomValues(new Uint8Array(32)), timeout: 1000, rp: { id: location.hostname },
    user: { id: Uint8Array.of(1), name: 'synthetic', displayName: 'Synthetic' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }] };
  await assert.rejects(navigator.credentials.create({ publicKey }), /Unsupported PQ/);
  await assert.rejects(navigator.credentials.create({ publicKey: { ...publicKey, extensions: { prf: {} } } }), /unsupported/i);
  await assert.rejects(navigator.credentials.create({ publicKey, signal: { aborted: true } }), error => error.name === 'AbortError');
  assert.equal(nativeCalls, 0);
});
