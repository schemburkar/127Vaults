// Local Worker fixture. All key material and identities arrive through bindings.
import { issuer, signEnvelope } from '../../../../apps/public-intake/cloudflare/crypto.mjs';
import { issuePersonalLicense } from '../../../../apps/public-intake/cloudflare/billing.mjs';
import { signedValidation } from '../../../../apps/public-intake/cloudflare/license-validation.mjs';

export default { async fetch(request, env) {
  try {
    const now = Date.now(), kid = env.TRIAL_ISSUER_KEY_ID;
    const signingKey = await issuer(env.fixturePrivate, env.fixturePublic, 'ML-DSA-65');
    const release = async () => ({ signingKey, catalogue: { issuerPublicKeys: { [kid]: env.fixturePublic } } });
    const record = { installationId: env.installationId, serverMajorVersion: 1, maxUsers: 2,
      billing: { paidThrough: new Date(now + 86400000).toISOString() } };
    const license = await issuePersonalLicense(record, signingKey, kid, now);
    const { validation } = await signedValidation({ license }, env, release, now);
    const { licenseId } = JSON.parse(atob(JSON.parse(license).payload.replaceAll('-', '+').replaceAll('_', '/')));
    const date = new Date(now).toISOString();
    const revocation = await signEnvelope(signingKey, kid, '127Vaults license revocation v1', {
      installationId: env.installationId, licenseId, revocationId: crypto.randomUUID(), issuedAt: date, revokedAt: date });
    return Response.json({ license, validation, revocation });
  } catch (error) { return new Response(error.name + ' ' + error.message, { status: 500 }); }
} };
