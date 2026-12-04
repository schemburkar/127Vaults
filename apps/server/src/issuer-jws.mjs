// RFC 7515 flattened JSON serialization with RFC 9964 ML-DSA-65.
// Trusted operator/build policy, never a value from a signed envelope or visitor.
export function issuerAlgorithm(algorithm = 'ML-DSA-65', allowClassical = false) {
  if (algorithm === 'ML-DSA-65') return algorithm;
  if (algorithm === 'Ed25519' && allowClassical === true) return algorithm;
  throw Error('Classical issuer compatibility is disabled; ML-DSA-65 is required');
}
const mediaTypes = new Map([
  ['127Vaults license v1', 'application/127vaults-license+jws'],
  ['127Vaults license revocation v1', 'application/127vaults-revocation+jws'],
  ['127Vaults licence validation v1', 'application/127vaults-validation+jws'],
]);
const encode = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
function decode(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) throw Error('invalid_issuer_encoding');
  const bytes = Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
  if (encode(bytes) !== text) throw Error('invalid_issuer_encoding');
  return bytes;
}
export function issuerJwsInput(keyId, domain, payloadBytes) {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(keyId) || !mediaTypes.has(domain)) throw Error('invalid_issuer_header');
  const header = { alg:'ML-DSA-65', kid:keyId, typ:mediaTypes.get(domain) };
  const envelope = { protected:encode(new TextEncoder().encode(JSON.stringify(header))), payload:encode(payloadBytes) };
  return { envelope, message:new TextEncoder().encode(envelope.protected + '.' + envelope.payload) };
}
export function readIssuerJws(envelope, domain) {
  if (!envelope || Object.keys(envelope).sort().join(',') !== 'payload,protected,signature'
    || typeof envelope.protected !== 'string' || envelope.protected.length > 512 || !mediaTypes.has(domain)) throw Error('invalid_issuer_header');
  const header = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decode(envelope.protected)));
  if (!header || Object.keys(header).sort().join(',') !== 'alg,kid,typ' || header.alg !== 'ML-DSA-65'
    || typeof header.kid !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(header.kid) || header.typ !== mediaTypes.get(domain)) throw Error('invalid_issuer_header');
  const signature = decode(envelope.signature);
  if (signature.length !== 3309) throw Error('invalid_issuer_signature');
  return { keyId:header.kid, signature, bytes:decode(envelope.payload),
    message:new TextEncoder().encode(envelope.protected + '.' + envelope.payload) };
}
