// Fresh disposable credentials; serves only the two generated WASM bridge assets.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { verifyPqcSignature } from '../../../apps/server/src/pqc-signatures.mjs';

const assets = new Map(await Promise.all(['js', 'wasm'].map(async ext => {
  const name = ext === 'js' ? 'vaults_browser_fixture.js' : 'vaults_browser_fixture_bg.wasm';
  return ['/' + name, { body: await readFile(new URL('../../../apps/web/wasm/' + name, import.meta.url)), type: ext === 'js' ? 'text/javascript' : 'application/wasm' }];
})));
const server = createServer((req, res) => {
  if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<title>Isolated PQ device key test</title>'); return; }
  const asset = assets.get(req.url);
  res.writeHead(asset ? 200 : 404, { 'Content-Type': asset?.type || 'text/plain' }); res.end(asset?.body || 'Not found');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { firefox } = createRequire(import.meta.url)(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
let browser;
try {
  browser = await firefox.launch();
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port);
  const result = await page.evaluate(async () => {
    const module = await import('/vaults_browser_fixture.js'); await module.default();
    const core = new module.ExperimentalEcf1Core();
    const uuid = () => Uint8Array.from(crypto.randomUUID().replaceAll('-', '').match(/../g), b => parseInt(b, 16));
    const template = new Uint8Array(77); template[0] = 1;
    template.set(uuid(), 1); template.set(uuid(), 17); new DataView(template.buffer).setUint32(65, 1); template[76] = 1;
    const password = crypto.getRandomValues(new Uint8Array(32)), secret = crypto.getRandomValues(new Uint8Array(32));
    const root = core.create_root(template, password, secret), device = uuid();
    const signer = core.create_device_signer(root, device), publicKey = signer.public_key(), envelope = signer.envelope();
    const message = crypto.getRandomValues(new Uint8Array(64));
    const proofs = [];
    for (let purpose = 1; purpose <= 8; purpose++) {
      const signature = core.sign_device(signer, purpose, message);
      core.verify_device(publicKey, purpose, message, signature);
      proofs.push({ purpose, signature: Array.from(signature) });
    }
    const throws = fn => { try { fn(); return false; } catch { return true; } };
    if (!throws(() => core.verify_device(publicKey, 2, message, Uint8Array.from(proofs[0].signature)))) throw Error('purpose confusion');
    if (!throws(() => core.sign_device(signer, 1, new Uint8Array(65537)))) throw Error('missing size bound');
    const context = root.context(), wrappedRoot = root.envelope();
    core.lock();
    if (!throws(() => core.sign_device(signer, 1, message))) throw Error('lock did not erase signer');
    const restarted = new module.ExperimentalEcf1Core();
    const restoredRoot = restarted.unwrap_root(wrappedRoot, context, password, secret);
    const restored = restarted.open_device_signer(restoredRoot, device, envelope, publicKey);
    const restoredProof = restarted.sign_device(restored, 1, message);
    restarted.verify_device(publicKey, 1, message, restoredProof);
    const corrupt = envelope.slice(); corrupt[corrupt.length - 1] ^= 1;
    if (!throws(() => restarted.open_device_signer(restoredRoot, device, corrupt, publicKey))) throw Error('tampered seed accepted');
    restarted.release_device_signer(restored);
    if (!throws(() => restarted.sign_device(restored, 1, message))) throw Error('released signer accepted');
    password.fill(0); secret.fill(0); restarted.lock();
    return { publicKey: Array.from(publicKey), message: Array.from(message), proofs,
      restoredProof: Array.from(restoredProof), envelopeBytes: envelope.length,
      seedExport: Object.getOwnPropertyNames(module.DeviceSigningKey.prototype).some(name => /seed|private|secret|export/.test(name)) };
  });
  const publicKey = Buffer.from(result.publicKey), message = Buffer.from(result.message);
  assert.equal(result.seedExport, false); assert.equal(result.envelopeBytes, 205);
  for (const proof of result.proofs) assert.equal(verifyPqcSignature(publicKey, proof.purpose, message, Buffer.from(proof.signature)), true);
  assert.equal(verifyPqcSignature(publicKey, 1, message, Buffer.from(result.restoredProof)), true);
  const changed = Buffer.from(message); changed[0] ^= 1;
  assert.equal(verifyPqcSignature(publicKey, 1, changed, Buffer.from(result.restoredProof)), false);
  const receipt = { checkedAt: new Date().toISOString(), browser: browser.version(), suite: 'ML-DSA-65',
    checks: ['all eight purposes: actual browser/WASM signing and independent Node/OpenSSL verification',
      'root-wrapped seed restart', 'tampering and purpose confusion refused', 'size bound before signing',
      'lock and explicit release invalidate handles', 'no seed export API'], publicKeyBytes: publicKey.length,
    signatureBytes: result.restoredProof.length, wrappedSeedBytes: result.envelopeBytes };
  await mkdir(new URL('../../../.tools/verification/pqc-continuation/', import.meta.url), { recursive: true });
  await writeFile(new URL('../../../.tools/verification/pqc-continuation/device-keys.json', import.meta.url), JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt));
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
