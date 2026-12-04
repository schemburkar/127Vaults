import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createPublicKey, verify, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { verifyRegistrationResponse, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { configurePqcPasskeys, createPasskey, assertPasskey, passkeyFields, readMetadata, encode, decode } from '../src/passkeys.mjs';

const require = createRequire(import.meta.url);
const core = require('../../server/wasm-auth/vaults_browser_fixture.cjs');
const origin = 'https://pq-passkey.example.invalid';
const rpID = new URL(origin).hostname;
const fresh = n => encode(randomBytes(n));

test('Rust/WASM ML-DSA-65 passkey interoperates with maintained WebAuthn verifier', async () => {
  configurePqcPasskeys(async () => core);
  const classicalOnly = { challenge: fresh(32), rp: { id: rpID }, user: { id: fresh(32), name: 'synthetic', displayName: 'Synthetic' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], allowClassical: true };
  await assert.rejects(createPasskey(classicalOnly, origin, true, {allowClassical:false}), /does not offer.*supported/);
  const options = { challenge: fresh(32), rp: { id: rpID, name: 'Synthetic RP' },
    user: { id: fresh(32), name: 'synthetic', displayName: 'Synthetic test' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -49 }] };
  const made = await createPasskey(options, origin, true);
  assert.equal(made.metadata.algorithm, -49);
  assert.equal(made.metadata.version, 2);
  assert.equal(decode(made.privateKey).length, 32);
  assert.deepEqual(readMetadata(passkeyFields(made.metadata, made.privateKey)), made.metadata);
  const registered = await verifyRegistrationResponse({ response: made.response,
    expectedChallenge: options.challenge, expectedOrigin: origin, expectedRPID: rpID,
    requireUserVerification: true, supportedAlgorithmIDs: [-49] });
  assert.equal(registered.verified, true);
  const get = { challenge: fresh(32), rpId: rpID, userVerification: 'required' };
  const assertion = await assertPasskey(made.metadata, made.privateKey, get, origin, true);
  const input = { response: assertion, expectedChallenge: get.challenge, expectedOrigin: origin,
    expectedRPID: rpID, requireUserVerification: true, credential: registered.registrationInfo.credential };
  assert.equal((await verifyAuthenticationResponse(input)).verified, true);
  // Independent native verifier also checks the optional SPKI bytes/OID.
  const publicKey = createPublicKey({ key: Buffer.from(decode(made.response.response.publicKey)), type: 'spki', format: 'der' });
  const message = Buffer.concat([decode(assertion.response.authenticatorData), createHash('sha256').update(decode(assertion.response.clientDataJSON)).digest()]);
  assert.equal(verify(null, message, publicKey, decode(assertion.response.signature)), true);
  await assert.rejects(verifyAuthenticationResponse({ ...input, expectedChallenge: fresh(32) }));
  await assert.rejects(assertPasskey(made.metadata, made.privateKey, get, 'https://evil.example.invalid', true));
  await assert.rejects(assertPasskey(made.metadata, made.privateKey, get, origin, false));
  const bad = decode(assertion.response.signature); bad[0] ^= 1;
  const failed = await verifyAuthenticationResponse({ ...input, response: { ...assertion, response: { ...assertion.response, signature: encode(bad) } } });
  assert.equal(failed.verified, false);
  assert.throws(() => passkeyFields(made.metadata, fresh(31)));
  assert.throws(() => readMetadata([{ id: '__127vaults_passkey', type: 'metadata', value: ' '.repeat(4097) }]));
  configurePqcPasskeys(undefined);
  await assert.rejects(createPasskey(options, origin, true), /backend unavailable/);
  configurePqcPasskeys(async () => { throw Error('entropy failure'); });
  await assert.rejects(createPasskey(options, origin, true), /entropy failure/);
});
