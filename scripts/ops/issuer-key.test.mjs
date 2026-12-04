import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { generateIssuerMaterial, readIssuerPrivateKey, validateIssuerPublicKeys } from './issuer-key.mjs';
import { issuer, signEnvelope, verifyLicenseIssuer } from '../../apps/public-intake/cloudflare/crypto.mjs';

test('fresh issuer material uses ML-DSA in PEM, Worker JWK and licence verification', async () => {
  const material = generateIssuerMaterial();
  assert.equal(material.algorithm, 'ML-DSA-65');
  for (const source of [material.privateKeyPem, material.workerPrivateKey]) assert.equal(readIssuerPrivateKey(source).asymmetricKeyType, 'ml-dsa-65');
  const keys = { current: material.publicKeyPem };
  assert.equal(validateIssuerPublicKeys(keys), 'ML-DSA-65');
  const key = await issuer(material.workerPrivateKey, material.publicKeyPem);
  const signed = await signEnvelope(key, 'current', '127Vaults license v1', { fixture: true });
  assert.equal(await verifyLicenseIssuer(signed, keys), true);
  const tampered = JSON.parse(signed); tampered.payload = Buffer.from('{}').toString('base64url');
  assert.equal(await verifyLicenseIssuer(JSON.stringify(tampered), keys), false);
  const other = generateIssuerMaterial();
  await assert.rejects(issuer(material.workerPrivateKey, other.publicKeyPem), /Issuer mismatch/);
});

test('classical issuer creation, import, signing and verification require explicit compatibility', async () => {
  assert.throws(() => generateIssuerMaterial({algorithm:'Ed25519'}), /compatibility is disabled/);
  const material = generateIssuerMaterial({algorithm:'Ed25519',allowClassical:true});
  const keys = { legacy: material.publicKeyPem };
  assert.throws(() => readIssuerPrivateKey(material.privateKeyPem), /compatibility is disabled/);
  assert.throws(() => validateIssuerPublicKeys(keys), /compatibility is disabled/);
  assert.equal(validateIssuerPublicKeys(keys,{allowClassical:true}), 'Ed25519');
  await assert.rejects(issuer(material.privateKeyPem, material.publicKeyPem, 'Ed25519'), /compatibility is disabled/);
  const key = await issuer(material.privateKeyPem, material.publicKeyPem, 'Ed25519', {allowClassical:true});
  const signed = await signEnvelope(key, 'legacy', '127Vaults license v1', {fixture:true});
  assert.equal(await verifyLicenseIssuer(signed,keys), false);
  assert.equal(await verifyLicenseIssuer(signed,keys,{allowClassical:true}), true);
  const pq = generateIssuerMaterial();
  assert.throws(() => validateIssuerPublicKeys({...keys,pq:pq.publicKeyPem},{allowClassical:true}), /Mixed issuer/);
});

test('issuer inputs reject oversized material, unsupported keys and invalid pin sets', () => {
  assert.throws(() => readIssuerPrivateKey(' '.repeat(16385)), /size/);
  assert.throws(() => readIssuerPrivateKey('{invalid'));
  assert.throws(() => validateIssuerPublicKeys({}));
  assert.throws(() => validateIssuerPublicKeys({'bad.id':'x'}));
  assert.throws(() => validateIssuerPublicKeys({current:'x'.repeat(4097)}));
  const key = generateKeyPairSync('ec',{namedCurve:'P-384'}).publicKey.export({type:'spki',format:'pem'});
  assert.throws(() => validateIssuerPublicKeys({current:key},{allowClassical:true}));
});
