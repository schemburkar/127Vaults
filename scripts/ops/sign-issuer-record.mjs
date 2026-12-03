import { sign } from 'node:crypto';
import { issuerJwsInput } from '../../apps/server/src/issuer-jws.mjs';

export function signIssuerRecord(key, keyId, domain, bytes) {
  if (key.asymmetricKeyType === 'ml-dsa-65') {
    const {envelope,message} = issuerJwsInput(keyId,domain,bytes);
    return JSON.stringify({...envelope,signature:sign(null,message,key).toString('base64url')}) + '\n';
  }
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Unsupported issuer key type');
  return JSON.stringify({schemaVersion:1,keyId,payload:bytes.toString('base64url'),
    signature:sign(null,Buffer.concat([Buffer.from(domain+'\0'),bytes]),key).toString('base64url')}) + '\n';
}
