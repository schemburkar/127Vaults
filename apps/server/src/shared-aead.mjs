// Shared Web Crypto AEAD helpers, extracted unchanged from the portal crypto module.
const encoder=new TextEncoder(),decoder=new TextDecoder();
export const bytes=value=>encoder.encode(value);
export function base64url(value){let binary='';const data=new Uint8Array(value);for(let i=0;i<data.length;i+=16384)binary+=String.fromCharCode(...data.subarray(i,i+16384));return btoa(binary).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');}
export const from64=value=>Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
async function derive(hex, purpose, algorithm, usages) {
  if (!/^[a-f0-9]{64}$/i.test(hex ?? '')) throw Error('Invalid encryption key');
  const master = Uint8Array.from(hex.match(/../g), b => parseInt(b, 16));
  const material = await crypto.subtle.importKey('raw', master, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: bytes('127Vaults Cloudflare v1'), info: bytes(purpose) },
    material, algorithm, false, usages);
}
export const encryptionKey = (hex, purpose) => derive(hex, purpose, { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']);
export const limiterKey = hex => derive(hex, 'request-limits', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']);
export const limitIdentity = async (key, value) => base64url(await crypto.subtle.sign('HMAC', key, bytes(value)));
export async function seal(value, key, aad) {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: bytes(aad) }, key, bytes(JSON.stringify(value)));
  return JSON.stringify({ version: 1, nonce: base64url(nonce), ciphertext: base64url(ciphertext) });
}
export async function unseal(value, key, aad) {
  const envelope = JSON.parse(value);
  if (envelope.version !== 1) throw Error('Invalid record');
  return JSON.parse(decoder.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: from64(envelope.nonce), additionalData: bytes(aad) }, key, from64(envelope.ciphertext))));
}
