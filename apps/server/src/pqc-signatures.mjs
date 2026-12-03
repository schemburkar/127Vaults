// Same public framing as crates/crypto/src/pqc.rs. No private key material here.
import { createPublicKey, verify } from 'node:crypto';

export const PQC_PUBLIC_KEY_BYTES = 1952;
export const PQC_SIGNATURE_BYTES = 3309;
export const PQC_MESSAGE_LIMIT = 65536;
export const PQC_PURPOSE = Object.freeze({ deviceAuthentication: 1, enrollmentRequest: 2,
  enrollmentApproval: 3, devicePossession: 4, syncOperation: 5, syncCheckpoint: 6,
  credentialRotation: 7, trustTransition: 8 });
const label = Buffer.from('127Vaults/ML-DSA-65/signature/1\0');
// FIPS 204 ML-DSA-65 OID 2.16.840.1.101.3.4.3.18, raw public key SPKI.
const spki = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');

export function pqcSignatureBytes(purpose, message) {
  if (!Number.isInteger(purpose) || purpose < 1 || purpose > 8
    || !Buffer.isBuffer(message) || !message.length || message.length > PQC_MESSAGE_LIMIT) throw Error('invalid_pqc_message');
  const frame = Buffer.alloc(5); frame[0] = purpose; frame.writeUInt32BE(message.length, 1);
  return Buffer.concat([label, frame, message]);
}

export function verifyPqcSignature(publicKey, purpose, message, signature) {
  try {
    if (!Buffer.isBuffer(publicKey) || publicKey.length !== PQC_PUBLIC_KEY_BYTES
      || !Buffer.isBuffer(signature) || signature.length !== PQC_SIGNATURE_BYTES) return false;
    const framed = pqcSignatureBytes(purpose, message);
    const key = createPublicKey({ key: Buffer.concat([spki, publicKey]), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ml-dsa-65' && verify(null, framed, key, signature);
  } catch { return false; }
}

export function decodePqcField(source, size) {
  if (typeof source !== 'string' || source.length !== Math.ceil(size * 4 / 3)
    || !/^[A-Za-z0-9_-]+$/.test(source)) throw Error('invalid_pqc_encoding');
  const bytes = Buffer.from(source, 'base64url');
  if (bytes.length !== size || bytes.toString('base64url') !== source) throw Error('invalid_pqc_encoding');
  return bytes;
}
