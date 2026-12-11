import { readIssuerJws } from './issuer-jws.mjs';
import { createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { subscriptionLicense } from './subscription-refresh.mjs';
import { LICENSE_CHECK_INTERVAL_MS, LICENSE_OFFLINE_GRACE_MS, LICENSE_VALIDATION_DOMAIN } from './license-validation-policy.mjs';
import { SERVER_MAJOR_VERSION, compatiblePersonalMajor } from './license-version.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const b64 = /^[A-Za-z0-9_-]+$/;
const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === expected.slice().sort().join(',');
const iso = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const fail = () => { throw new Error('invalid_license'); };

export function verifyLicenseFile(file, publicKeys, installationId, serverMajorVersion = SERVER_MAJOR_VERSION) {
  if (!uuid.test(installationId)) fail();
  const {payload,keyId} = verifiedEnvelope(file, publicKeys, '127Vaults license v1', 8192);
  if (!keys(payload, ['licenseId', 'installationId', 'plan', 'majorVersion', 'maxActiveUsers', 'issuedAt', 'notBefore', 'expiresAt', 'sequence'])
    || !uuid.test(payload.licenseId) || payload.installationId !== installationId
    || !['personal', 'commercial', 'trial', 'development'].includes(payload.plan)
    || (payload.plan === 'personal' && (!Number.isSafeInteger(payload.majorVersion) || payload.majorVersion < 0))
    || (payload.plan !== 'personal' && payload.majorVersion !== null)
    || !Number.isSafeInteger(payload.maxActiveUsers) || payload.maxActiveUsers < 1 || payload.maxActiveUsers > 100000
    || !Number.isSafeInteger(payload.sequence) || payload.sequence < 1
    || !iso(payload.issuedAt) || !iso(payload.notBefore) || !iso(payload.expiresAt)
    || payload.issuedAt > payload.notBefore || payload.notBefore >= payload.expiresAt) fail();
  if (payload.plan === 'personal' && !compatiblePersonalMajor(payload.majorVersion, serverMajorVersion)) fail();
  return { ...payload, keyId };
}

export function licenseStatus(license, now = new Date()) {
  if (!license) return { mode: 'missing', plan: null, maxActiveUsers: null, expiresAt: null, readOnlyUntil: null };
  const at = now.getTime();
  if (!Number.isFinite(at)) fail();
  const start = Date.parse(license.notBefore);
  const expiry = Date.parse(license.expiresAt);
  const grace = expiry + 30 * 24 * 60 * 60 * 1000;
  const mode = at < start ? 'locked' : at < expiry ? 'active' : at < grace ? 'read-only' : 'locked';
  return { mode, plan: license.plan, maxActiveUsers: license.maxActiveUsers,
    expiresAt: license.expiresAt, readOnlyUntil: new Date(grace).toISOString() };
}

export function verifyLicenseRevocationFile(file, publicKeys, installationId, licenseId = null) {
  if (!uuid.test(installationId) || (licenseId !== null && !uuid.test(licenseId))) fail();
  const payload = verifySignedRecord(file, publicKeys, '127Vaults license revocation v1', 4096);
  if (!keys(payload, ['revocationId', 'installationId', 'licenseId', 'issuedAt', 'revokedAt'])
    || !uuid.test(payload.revocationId) || payload.installationId !== installationId
    || !uuid.test(payload.licenseId) || (licenseId !== null && payload.licenseId !== licenseId)
    || !iso(payload.issuedAt) || !iso(payload.revokedAt)
    || payload.issuedAt > payload.revokedAt) fail();
  return payload;
}

function verifySignedRecord(file, publicKeys, domain, maximum) {
  return verifiedEnvelope(file,publicKeys,domain,maximum).payload;
}
function verifiedEnvelope(file, publicKeys, domain, maximum) {
  if (typeof file !== 'string' || Buffer.byteLength(file) > 8192) fail();
  // Each installation selects one signing suite through its locally provisioned pins.
  // Multiple pins support same-suite rotation without admitting a classical fallback.
  if (!publicKeys || typeof publicKeys !== 'object' || Array.isArray(publicKeys)) fail();
  const entries = Object.entries(publicKeys);
  if (!entries.length || entries.length > 8) fail();
  let suite;
  try {
    for (const [id,pem] of entries) {
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || typeof pem !== 'string' || pem.length > 4096
        || !pem.startsWith('-----BEGIN PUBLIC KEY-----')) fail();
      const type = createPublicKey(pem).asymmetricKeyType;
      if (!['ml-dsa-65','ed25519'].includes(type) || suite && type !== suite) fail();
      suite = type;
    }
  } catch { fail(); }
  let envelope;
  try { envelope = JSON.parse(file); } catch { fail(); }
  if (envelope && Object.hasOwn(envelope,'protected')) {
    try {
      const record = readIssuerJws(envelope,domain);
      if (!Object.hasOwn(publicKeys,record.keyId)) fail();
      const key = createPublicKey(publicKeys[record.keyId]);
      if (key.asymmetricKeyType !== 'ml-dsa-65' || !verify(null,record.message,key,record.signature)) fail();
      return {payload:JSON.parse(Buffer.from(record.bytes).toString('utf8')),keyId:record.keyId};
    } catch { fail(); }
  }
  if (Buffer.byteLength(file) > maximum) fail();
  if (!keys(envelope, ['schemaVersion', 'keyId', 'payload', 'signature']) || envelope.schemaVersion !== 1
    || !/^[A-Za-z0-9_-]{1,40}$/.test(envelope.keyId) || !b64.test(envelope.payload)
    || !b64.test(envelope.signature) || !Object.hasOwn(publicKeys, envelope.keyId)) fail();
  const bytes = Buffer.from(envelope.payload, 'base64url');
  const signature = Buffer.from(envelope.signature, 'base64url');
  if (bytes.toString('base64url') !== envelope.payload || signature.length !== 64
    || signature.toString('base64url') !== envelope.signature) fail();
  let payload;
  try { payload = JSON.parse(bytes.toString('utf8')); } catch { fail(); }
  let key;
  try { key = createPublicKey(publicKeys[envelope.keyId]); } catch { fail(); }
  if (key.asymmetricKeyType !== 'ed25519'
    || !verify(null, Buffer.concat([Buffer.from(domain + '\0'), bytes]), key, signature)) fail();
  return {payload,keyId:envelope.keyId};
}

export function verifyLicenseValidationFile(file, publicKeys, installationId, license) {
  const payload = verifySignedRecord(file, publicKeys, LICENSE_VALIDATION_DOMAIN, 4096);
  if (!keys(payload, ['installationId', 'licenseId', 'sequence', 'checkedAt', 'nextCheckAt', 'validUntil'])
    || payload.installationId !== installationId || payload.licenseId !== license.licenseId || payload.sequence !== license.sequence
    || !iso(payload.checkedAt) || !iso(payload.nextCheckAt) || !iso(payload.validUntil)
    || Date.parse(payload.nextCheckAt) - Date.parse(payload.checkedAt) !== LICENSE_CHECK_INTERVAL_MS
    || Date.parse(payload.validUntil) - Date.parse(payload.checkedAt) !== LICENSE_OFFLINE_GRACE_MS) fail();
  return payload;
}

export async function loadLicenseStatus({ licenseFile, publicKeyFile, revocationFile, installationId, now = new Date(), clock,
  subscriptionFile = process.env.VAULTS_SUBSCRIPTION_FILE, fetcher, force = false }) {
  if (!licenseFile && !publicKeyFile) {
    if (revocationFile) fail();
    return licenseStatus(null, now);
  }
  if (!licenseFile || !publicKeyFile) fail();
  const observed = clock ? await clock.observe() : { now, clockState: 'unmonitored' };
  const [file, keyFile, revocationSource] = await Promise.all([readFile(licenseFile, 'utf8'),
    readFile(publicKeyFile, 'utf8'), revocationFile ? readFile(revocationFile, 'utf8') : null]);
  let keys;
  try { keys = JSON.parse(keyFile); } catch { fail(); }
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) fail();
  const effective = subscriptionFile ? await subscriptionLicense({ configFile: subscriptionFile,
    stateFile: join(dirname(clock?.path ?? licenseFile), 'subscription-license.json'), installationId,
    keys, original: file, verify: verifyLicenseFile, verifyRevocation: verifyLicenseRevocationFile, verifyValidation: verifyLicenseValidationFile, now: observed.now.getTime(), fetcher, force }) : { license: file };
  const license = verifyLicenseFile(effective.license, keys, installationId);
  const status = licenseStatus(license, observed.now);
  const revocation = [effective.revocation, revocationSource].filter(Boolean)
    .map(source => verifyLicenseRevocationFile(source, keys, installationId))
    .find(value => value.licenseId === license.licenseId && observed.now >= new Date(value.revokedAt));
  const revoked = Boolean(revocation);
  return { ...status, mode: observed.clockState === 'rollback_detected' || status.mode === 'locked' ? 'locked' : revoked ? 'revoked'
    : effective.validationState === 'overdue' && status.mode === 'active' ? 'read-only' : status.mode,
    validation: effective.validationState ? { state: effective.validationState, lastError: effective.lastError ?? null, lastCheckedAt: effective.lastCheckedAt, nextCheckAt: effective.nextCheckAt, offlineUntil: effective.offlineUntil } : null,
    revokedAt: revoked ? revocation.revokedAt : null, clockState: observed.clockState };
}
