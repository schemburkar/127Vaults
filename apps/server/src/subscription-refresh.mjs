import { open, rename, writeFile, rm, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { LICENSE_CHECK_INTERVAL_MS } from './license-validation-policy.mjs';

const pending = new Map();
const INITIAL_RETRY_MS = 60000;
// Only fixed diagnostic codes are persisted; never record URLs, credentials or provider bodies.
function refreshFailure(error) {
  if (/^subscription_http_[1-5][0-9]{2}$/.test(error.message)) return error.message;
  if (['EAI_AGAIN','ENOTFOUND'].includes(error.cause?.code)) return 'license_dns_unavailable';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'license_request_timeout';
  return 'license_validation_failed';
}
const validTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
async function boundedFile(path, maximum) {
  const file = await open(path, 'r');
  try {
    if ((await file.stat()).size > maximum) throw Error('license_state_too_large');
    const bytes = Buffer.alloc(maximum + 1); let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > maximum) throw Error('license_state_too_large');
    return JSON.parse(bytes.subarray(0, size).toString('utf8'));
  } finally { await file.close(); }
}
async function boundedResponse(response) {
  if (Number(response.headers.get('content-length')) > 24576) throw Error('invalid_subscription_response');
  const reader = response.body?.getReader(); if (!reader) throw Error('invalid_subscription_response');
  let size = 0; const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.length; if (size > 24576) throw Error('invalid_subscription_response'); chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel(); }
}
async function persist(path, value) {
  const staged = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(staged, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); await rename(staged, path); }
  finally { await rm(staged, { force: true }); }
}

// One network request per seven days, shared across requests and durable restarts.
// Signed leases bound offline use; local retry timestamps never grant validity.
export async function subscriptionLicense({ configFile, stateFile, installationId, keys, original,
  verify, verifyRevocation, verifyValidation, now = Date.now(), fetcher = fetch, force = false }) {
  if (!validTime(now)) throw Error('invalid_license_clock');
  const identity = `${configFile}:${stateFile}:${installationId}:${original}`;
  if (pending.has(identity)) return pending.get(identity);
  const work = guardedRefresh(); pending.set(identity, work);
  try { return await work; } finally { pending.delete(identity); }
  async function guardedRefresh() {
    const lock = `${stateFile}.lock`, owner = randomUUID();
    // A killed process cannot permanently suppress future checks. Network I/O is
    // bounded to five seconds; a lock older than a minute has lost its lease.
    try { if (Date.now() - (await stat(lock)).mtimeMs > 60000) await rm(lock, { force: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { await writeFile(lock, owner, { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (error.code === 'EEXIST') return refresh(false); throw error; }
    try { return await refresh(true); }
    finally {
      const file = await open(lock, 'r').catch(() => null);
      if (file) {
        try {
          const bytes = Buffer.alloc(37), { bytesRead } = await file.read(bytes, 0, 37, 0);
          if (bytesRead === 36 && bytes.subarray(0, bytesRead).toString('utf8') === owner) await rm(lock, { force: true });
        } finally { await file.close(); }
      }
    }
  }
  async function refresh(network) {
    const config = await boundedFile(configFile, 4096);
    if (!config || Array.isArray(config) || typeof config !== 'object'
      || Object.keys(config).sort().join(',') !== 'refreshToken,refreshUrl'
      || typeof config.refreshUrl !== 'string' || typeof config.refreshToken !== 'string') throw Error('invalid_subscription_configuration');
    const url = new URL(config.refreshUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || !/^\/api\/billing\/[a-f0-9]{64}\/refresh$/.test(url.pathname)
      || !/^[A-Za-z0-9_-]{43}$/.test(config.refreshToken)) throw Error('invalid_subscription_configuration');
    // Cache identity only, not a key derivation. Rotation must not inherit an
    // earlier credential's failed-attempt delay after the offline lease ends.
    const credentialHash = createHash('sha256').update('127Vaults licence check credential cache v1\0')
      .update(url.href).update('\0').update(config.refreshToken).digest('hex');
    let saved;
    try { saved = await boundedFile(stateFile, 24576); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (saved !== undefined && (!saved || typeof saved !== 'object' || Array.isArray(saved)
      || Object.keys(saved).some(key => !['license', 'revocation', 'validation', 'attemptedAt', 'checkedAt', 'credentialHash', 'lastError'].includes(key))
      || saved.lastError !== undefined && (typeof saved.lastError !== 'string' || !/^(license_dns_unavailable|license_request_timeout|license_validation_failed|subscription_http_[1-5][0-9]{2})$/.test(saved.lastError))
      || typeof saved.license !== 'string' || saved.attemptedAt !== undefined && !validTime(saved.attemptedAt)
      || saved.revocation != null && typeof saved.revocation !== 'string'
      || saved.validation != null && typeof saved.validation !== 'string'
      || saved.credentialHash !== undefined && !/^[a-f0-9]{64}$/.test(saved.credentialHash))) throw Error('invalid_license_state');
    const base = verify(original, keys, installationId);
    let current = original;
    if (saved?.license) {
      const prior = verify(saved.license, keys, installationId);
      if (prior.sequence > base.sequence) current = saved.license;
      else if (prior.sequence === base.sequence && saved.license !== original) throw Error('subscription_rollback');
    }
    let revocation = saved?.revocation ?? null, validation = saved?.validation ?? null;
    if (revocation) verifyRevocation(revocation, keys, installationId);
    let lease = null;
    if (validation) {
      // A newly installed signed licence supersedes an older cached licence, but
      // must obtain its own installation/sequence-bound validation record.
      const savedLicense = verify(saved.license, keys, installationId);
      const previous = verifyValidation(validation, keys, installationId, savedLicense);
      if (saved.license === current) lease = previous; else validation = null;
    }
    let knownRevocation = revocation && verifyRevocation(revocation, keys, installationId).licenseId === verify(current, keys, installationId).licenseId;
    const retryInterval = () => lease ? LICENSE_CHECK_INTERVAL_MS : INITIAL_RETRY_MS;
    const status = () => ({ license: current, revocation,
      validationState: lease && Date.parse(lease.checkedAt) <= now && now < Date.parse(lease.validUntil) ? 'current' : 'overdue',
      lastError: saved?.lastError ?? null,
      lastCheckedAt: lease?.checkedAt ?? null,
      nextCheckAt: knownRevocation ? null : new Date(Math.max(Date.parse(lease?.nextCheckAt) || 0,
        saved?.license === current && saved?.credentialHash === credentialHash && validTime(saved?.attemptedAt)
          ? saved.attemptedAt + retryInterval() : now)).toISOString(),
      offlineUntil: lease?.validUntil ?? null });
    if (knownRevocation || !network || !force && (lease && now < Date.parse(lease.nextCheckAt)
      || saved?.license === current && saved?.credentialHash === credentialHash && validTime(saved?.attemptedAt)
        && saved.attemptedAt <= now && now - saved.attemptedAt < retryInterval())) return status();
    let next;
    try {
      const response = await fetcher(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { Authorization: `Bearer ${config.refreshToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ installationId }) });
      if (!response.ok) throw Error(`subscription_http_${response.status}`);
      const result = await boundedResponse(response);
      const accepted = verify(result.license, keys, installationId), prior = verify(current, keys, installationId);
      if (accepted.sequence < prior.sequence || accepted.sequence === prior.sequence && result.license !== current) throw Error('subscription_rollback');
      if (result.revocation) verifyRevocation(result.revocation, keys, installationId, accepted.licenseId);
      else {
        const candidate = verifyValidation(result.validation, keys, installationId, accepted);
        if (Date.parse(candidate.checkedAt) > now + 120000 || Date.parse(candidate.validUntil) <= now
          || lease && Date.parse(candidate.checkedAt) < Date.parse(lease.checkedAt)) throw Error('subscription_validation_rollback');
      }
      next = { license: result.license, revocation: result.revocation ?? null, validation: result.validation ?? null, attemptedAt: now, credentialHash };
    } catch (error) {
      // A server without a lease retries after one minute, without granting writes.
      saved = { license: current, revocation, validation, attemptedAt: now, credentialHash, lastError: refreshFailure(error) };
      await persist(stateFile, saved);
      return status();
    }
    await persist(stateFile, next);
    current = next.license; revocation = next.revocation; validation = next.validation;
    saved = next; knownRevocation = Boolean(revocation);
    lease = validation ? verifyValidation(validation, keys, installationId, verify(current, keys, installationId)) : null;
    return status();
  }
}
