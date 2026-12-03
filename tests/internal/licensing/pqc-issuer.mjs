import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { LICENSE_VALIDATION_DOMAIN } from '../../../apps/server/src/license-validation-policy.mjs';

// Use the workerd version bundled with the checkout's Wrangler.
const require = createRequire(import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve('wrangler/package.json'))('miniflare');
const worker = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1', modules: true, compatibilityDate: '2026-07-01',
  compatibilityFlags: ['webcrypto_modern_algorithms'],
  script: `export default { async fetch(request) {
    const bytes = await request.arrayBuffer();
    const pair = await crypto.subtle.generateKey('ML-DSA-65', true, ['sign', 'verify']);
    const signature = await crypto.subtle.sign('ML-DSA-65', pair.privateKey, bytes);
    const publicKey = await crypto.subtle.exportKey('raw-public', pair.publicKey);
    return Response.json({ signature: Array.from(new Uint8Array(signature)), publicKey: Array.from(new Uint8Array(publicKey)) });
  } } `,
}));
try {
  for (const domain of ['127Vaults license v1', '127Vaults license revocation v1', LICENSE_VALIDATION_DOMAIN]) {
    const bytes = Buffer.from(domain + '\0' + JSON.stringify({ fixtureOnly: true }));
    const response = await worker.dispatchFetch('http://fixture.invalid/', { method: 'POST', body: bytes });
    assert.equal(response.status, 200, await response.clone().text().then(text => response.ok ? '' : text.slice(0, 400)));
    const { signature, publicKey } = await response.json();
    const key = await webcrypto.subtle.importKey('raw-public', Uint8Array.from(publicKey), 'ML-DSA-65', false, ['verify']);
    const sig = Uint8Array.from(signature);
    const verify = message => webcrypto.subtle.verify('ML-DSA-65', key, sig, message);
    assert.ok(await verify(bytes));
    assert.equal(await verify(Buffer.concat([bytes, Buffer.from('!')])), false);
    sig[0] ^= 1;
    assert.equal(await verify(bytes), false);
    console.log(domain, 'workerd sign / Node verify / modified payload and signature rejected');
  }
} finally { await worker.dispose(); }
