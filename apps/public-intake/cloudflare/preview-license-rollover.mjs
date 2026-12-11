// Only the Admin preview rollover route uses this retired public key.
import { bytes, from64, base64url } from './crypto.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const keys = (value, fields) => value && typeof value === 'object' && Object.keys(value).sort().join(',') === fields;
const invalid = () => { throw Error('invalid_preview_license'); };
function decode(value, max) {
  if (typeof value !== 'string' || value.length > max || !/^[A-Za-z0-9_-]+$/.test(value)) return invalid();
  const data = from64(value);
  if (base64url(data) !== value) return invalid();
  return data;
}
export function previewIssuerPin(env) {
  if (env.SITE_SURFACE !== 'admin' || env.ALLOW_CLASSICAL_ISSUER === '1' ||
    typeof env.PREVIEW_ROLLOVER_PUBLIC_KEY !== 'string' || env.PREVIEW_ROLLOVER_PUBLIC_KEY.length > 200 ||
    !/^[A-Za-z0-9_-]{1,40}$/.test(env.PREVIEW_ROLLOVER_KEY_ID ?? '')) return null;
  return { keyId: env.PREVIEW_ROLLOVER_KEY_ID, publicKey: env.PREVIEW_ROLLOVER_PUBLIC_KEY };
}
async function signed(source, pin, domain) {
  if (typeof source !== 'string' || source.length > 2048) return invalid();
  const envelope = JSON.parse(source);
  if (!keys(envelope, 'keyId,payload,schemaVersion,signature') || envelope.schemaVersion !== 1 || envelope.keyId !== pin.keyId) return invalid();
  const payload = decode(envelope.payload, 1536), signature = decode(envelope.signature, 86);
  const pem = /^-----BEGIN PUBLIC KEY-----\r?\n([A-Za-z0-9+/=]+)\r?\n-----END PUBLIC KEY-----\r?\n?$/.exec(pin.publicKey);
  if (!pem || signature.length !== 64) return invalid();
  const publicKey = await crypto.subtle.importKey('spki', from64(pem[1]), 'Ed25519', false, ['verify']);
  const prefix = bytes(domain + '\0'), message = new Uint8Array(prefix.length + payload.length);
  message.set(prefix); message.set(payload, prefix.length);
  if (!await crypto.subtle.verify('Ed25519', publicKey, signature, message)) return invalid();
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
}
export async function verifiedPreviewLicense(record, pin, now) {
  const old = await signed(record.license, pin, '127Vaults license v1');
  if (!keys(old, 'expiresAt,installationId,issuedAt,licenseId,majorVersion,maxActiveUsers,notBefore,plan,sequence') ||
    !uuid.test(old.licenseId) || !uuid.test(old.installationId) || old.installationId !== record.installationId ||
    !Number.isSafeInteger(old.sequence) || old.sequence < 1 || old.sequence >= Number.MAX_SAFE_INTEGER ||
    !Number.isSafeInteger(old.maxActiveUsers) || old.maxActiveUsers < 1 || old.maxActiveUsers > 100000 || old.maxActiveUsers !== record.maxUsers ||
    ![old.issuedAt, old.notBefore, old.expiresAt].every(iso) || old.issuedAt > old.notBefore || Date.parse(old.notBefore) > now ||
    Date.parse(old.expiresAt) <= now || old.expiresAt !== record.expiresAt) return invalid();
  const expectedPlan = record.kind === 'personal-purchase' ? 'personal' : record.kind === 'development' ? 'development' : 'commercial';
  if (old.plan !== expectedPlan || old.majorVersion !== (expectedPlan === 'personal' ? record.serverMajorVersion : null)) return invalid();
  return old;
}
export async function verifiedPreviewRevocation(source, pin, old, now) {
  const value = await signed(source, pin, '127Vaults license revocation v1');
  if (!keys(value, 'installationId,issuedAt,licenseId,revocationId,revokedAt') || !uuid.test(value.revocationId) ||
    value.installationId !== old.installationId || value.licenseId !== old.licenseId ||
    ![value.issuedAt, value.revokedAt].every(iso) || value.issuedAt < old.issuedAt ||
    value.revokedAt < value.issuedAt || Date.parse(value.revokedAt) > now) return invalid();
  return value;
}
