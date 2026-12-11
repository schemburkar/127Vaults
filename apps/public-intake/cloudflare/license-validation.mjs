import { equal, hash, from64, signEnvelope, verifyLicenseIssuer } from './crypto.mjs';
import { issueClientLink } from './client-downloads.mjs';
import { LICENSE_CHECK_INTERVAL_MS, LICENSE_OFFLINE_GRACE_MS, LICENSE_VALIDATION_DOMAIN } from '../../server/src/license-validation-policy.mjs';

export async function signedValidation(result, env, release, now) {
  if (!result?.license || result.revocation) return result;
  const { catalogue, signingKey } = await release();
  if (!await verifyLicenseIssuer(result.license, catalogue.issuerPublicKeys, {allowClassical:env.ALLOW_CLASSICAL_ISSUER === '1'})) throw Error('invalid_license_issuer');
  const license = JSON.parse(new TextDecoder().decode(from64(JSON.parse(result.license).payload)));
  return { ...result, validation: await signEnvelope(signingKey, env.TRIAL_ISSUER_KEY_ID, LICENSE_VALIDATION_DOMAIN, {
    installationId: license.installationId, licenseId: license.licenseId, sequence: license.sequence,
    checkedAt: new Date(now).toISOString(), nextCheckAt: new Date(now + LICENSE_CHECK_INTERVAL_MS).toISOString(),
    validUntil: new Date(now + LICENSE_OFFLINE_GRACE_MS).toISOString(),
  }) };
}

// A retired credential can retrieve only its own signed retirement, never the
// replacement licence, client downloads, billing, or a new validity lease.
export async function handleLicenseValidation(request, env, store, release, now, { body, fail }) {
  const match = /^\/api\/billing\/([a-f0-9]{64})\/(refresh|client-link)$/.exec(new URL(request.url).pathname);
  if (!match || request.method !== 'POST') return null;
  const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!bearer) return null;
  const row = await store.get(match[1]), record = row?.trial;
  if (!record) return null;
  const digest = await hash(bearer);
  const active = record.state === 'approved' && record.installationId && record.licenseMonitor?.installationId === record.installationId
    && record.licenseMonitor?.refreshHash && await equal(digest, record.licenseMonitor.refreshHash);
  const retired = record.replacementHistory?.find(item => item.refreshHashes?.includes(digest));
  if (!active && !retired) return null;
  // Existing billing handles active subscriptions and verifies payment renewal.
  if (active && record.billing) return null;
  if (!await store.allow('licence-validation', `${match[1]}:${digest}`, 24, 86400000)) fail(429, 'rate_limited');
  const input = await body(request);
  if (retired) {
    if (!retired.revocation) fail(403, 'retired_installation');
    if (match[2] !== 'refresh' || Object.keys(input).join(',') !== 'installationId' || input.installationId !== retired.installationId) fail(403, 'retired_installation');
    return { status: 'replaced', license: retired.license, revocation: retired.revocation };
  }
  if (match[2] === 'client-link') {
    if (Object.keys(input).some(key => key !== 'revoke') || input.revoke !== undefined && typeof input.revoke !== 'boolean') fail(400, 'invalid_request');
    return issueClientLink(store, row, env, now, { revoke: input.revoke === true });
  }
  if (Object.keys(input).join(',') !== 'installationId' || input.installationId !== record.installationId) fail(409, 'installation_mismatch');
  return signedValidation({ license: record.license, revocation: record.revocation ?? null }, env, () => release(env, record), now);
}
