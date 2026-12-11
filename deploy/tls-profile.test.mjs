// Explicit disposable certificate fixture; never invoked against installed trust.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { runTls, certificateKeySummary } from '../scripts/tls.mjs';

test('new CA and leaf use ML-DSA and renewal preserves the trust anchor', { skip: process.env.VAULTS_TLS_PROFILE_FIXTURE !== '1', timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), '127v-tls-profile-'));
  try {
    runTls(['init', '127.0.0.1', directory, '--pq-auth']);
    const ca = await readFile(join(directory, 'ca/ca.crt'));
    const first = await readFile(join(directory, 'live/server.crt'));
    assert.deepEqual(certificateKeySummary(ca), { isCA: true, algorithm:'ml-dsa-65', namedCurve: null, p256CA: false });
    assert.deepEqual(certificateKeySummary(first), { isCA: false, algorithm:'ml-dsa-65', namedCurve: null, p256CA: false });
    runTls(['renew', '127.0.0.1', directory]);
    assert.deepEqual(await readFile(join(directory, 'ca/ca.crt')), ca);
    assert.notDeepEqual(await readFile(join(directory, 'live/server.crt')), first);
    assert.deepEqual(await readFile(join(directory, 'previous/server.crt')), first);
    const classical = join(directory,'explicit-classical');
    runTls(['init','127.0.0.1',classical]);
    const classicalCa = await readFile(join(classical,'ca/ca.crt'));
    assert.equal(certificateKeySummary(classicalCa).namedCurve,'secp384r1');
    runTls(['renew','127.0.0.1',classical]);
    assert.throws(()=>runTls(['renew','127.0.0.1',classical,'--pq-auth']),/separate ML-DSA CA/);
    assert.throws(()=>runTls(['renew','127.0.0.1',directory,'--classical-certificates']),/separate conventional CA/);
    assert.deepEqual(await readFile(join(classical,'ca/ca.crt')),classicalCa);
    const receipt = { checkedAt: new Date().toISOString(), checks: ['fresh ML-DSA-65 CA and leaf', 'validated scripted issuance', 'renewal preserves CA bytes and previous leaf','browser-compatible default; renewal preserves either CA; changing algorithms requires explicit CA migration'],
      caFingerprint: createHash('sha256').update(ca).digest('hex'), productionKeys: false };
    const { writeFile } = await import('node:fs/promises');
    await writeFile(new URL('../docs/security/pqc-certificate-profile-verification.json', import.meta.url), JSON.stringify(receipt, null, 2) + '\n');
  } finally {
    const target = resolve(directory);
    if (!target.startsWith(resolve(tmpdir()) + sep) || !target.split(sep).at(-1).startsWith('127v-tls-profile-')) throw Error('Unsafe certificate fixture cleanup target');
    await rm(target, { recursive: true, force: true });
  }
});
