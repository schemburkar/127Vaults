// Operator-only issuer material. Never call this from a customer request.
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { issuerAlgorithm } from '../../apps/server/src/issuer-jws.mjs';

export function validateIssuerPublicKeys(keys, { allowClassical = false } = {}) {
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw Error('Invalid issuer public keys');
  const entries = Object.entries(keys);
  if (entries.length < 1 || entries.length > 8) throw Error('Invalid issuer public key count');
  const algorithms = new Set();
  for (const [id, pem] of entries) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || typeof pem !== 'string' || !pem.startsWith('-----BEGIN PUBLIC KEY-----') || pem.length > 4096) throw Error('Invalid issuer public key');
    const key = createPublicKey(pem);
    const algorithm = key.asymmetricKeyType === 'ml-dsa-65' ? 'ML-DSA-65'
      : key.asymmetricKeyType === 'ed25519' ? 'Ed25519' : 'unsupported';
    algorithms.add(issuerAlgorithm(algorithm, allowClassical));
  }
  if (algorithms.size !== 1) throw Error('Mixed issuer algorithms are unsupported');
  return algorithms.values().next().value;
}

export function readIssuerPrivateKey(source, { allowClassical = false } = {}) {
  if (typeof source !== 'string' || source.length < 1 || source.length > 16384) throw Error('Invalid issuer key size');
  const text = source.trim();
  const key = text.startsWith('{')
    ? createPrivateKey({ key: JSON.parse(text), format: 'jwk' }) : createPrivateKey(text);
  const algorithm = key.asymmetricKeyType === 'ml-dsa-65' ? 'ML-DSA-65'
    : key.asymmetricKeyType === 'ed25519' ? 'Ed25519' : 'unsupported';
  issuerAlgorithm(algorithm, allowClassical);
  return key;
}

export function generateIssuerMaterial({ algorithm = 'ML-DSA-65', allowClassical = false } = {}) {
  algorithm = issuerAlgorithm(algorithm, allowClassical);
  const { privateKey } = generateKeyPairSync(algorithm === 'ML-DSA-65' ? 'ml-dsa-65' : 'ed25519');
  return { algorithm, privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKeyPem: createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }),
    workerPrivateKey: algorithm === 'ML-DSA-65' ? JSON.stringify(privateKey.export({ format: 'jwk' }))
      : privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}
