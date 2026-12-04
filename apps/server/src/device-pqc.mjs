import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { AuthError } from './auth-policy.mjs';
import { lockWritePrincipal } from './write-principal.mjs';
import { decodePqcField, PQC_PUBLIC_KEY_BYTES, PQC_SIGNATURE_BYTES, PQC_PURPOSE, verifyPqcSignature } from './pqc-signatures.mjs';

const canonical = value => Buffer.from(JSON.stringify(value, Object.keys(value).sort()));
const rawEd = raw => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
const bad = () => { throw new AuthError(400); };
export const devicePqcBindingBytes = canonical;

/** Authenticated trust transition: classical possession AND new PQ possession;
 * replacing a PQ pin additionally requires possession of the current PQ key. */
export class PgDevicePqcStore {
  constructor(pool, { now = () => new Date() } = {}) { this.pool = pool; this.now = now; }
  async tx(body) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN'); await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL lock_timeout='5s'");
      const value = await body(client); await client.query('COMMIT'); return value;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }
  async actor(client, auth) {
    await lockWritePrincipal(client, auth);
    const actor = (await client.query(`SELECT d.signing_public_key,s.created_at FROM vaults.devices d
      JOIN vaults.sessions s ON(s.tenant_id=d.tenant_id AND s.account_id=d.account_id AND s.device_id=d.id)
      WHERE d.tenant_id=$1 AND d.account_id=$2 AND d.id=$3 AND s.session_id=$4 FOR UPDATE OF d`,
    [auth.tenantId, auth.accountId, auth.deviceId, auth.sessionId])).rows[0];
    const age = actor ? this.now().getTime() - new Date(actor.created_at).getTime() : NaN;
    if (!Number.isFinite(age) || age < 0 || age > 10 * 60000) throw new AuthError();
    return actor;
  }
  async status(auth) {
    const key = (await this.pool.query('SELECT public_key,generation FROM vaults.device_pqc_keys WHERE tenant_id=$1 AND device_id=$2', [auth.tenantId, auth.deviceId])).rows[0];
    return key ? { suite: 'Ed25519+ML-DSA-65', publicKey: key.public_key.toString('base64url'), generation: Number(key.generation) }
      : { suite: 'Ed25519', publicKey: null, generation: 0 };
  }
  async start(auth, { publicKey }) {
    let publicBytes;
    try { publicBytes = decodePqcField(publicKey, PQC_PUBLIC_KEY_BYTES); } catch { bad(); }
    return this.tx(async client => {
      await this.actor(client, auth);
      const now = this.now();
      await client.query('DELETE FROM vaults.device_pqc_challenges WHERE expires_at<=$1', [now]);
      const count = (await client.query('SELECT count(*)::int n FROM vaults.device_pqc_challenges WHERE tenant_id=$1 AND device_id=$2 AND consumed_at IS NULL', [auth.tenantId, auth.deviceId])).rows[0].n;
      if (count >= 2) throw new AuthError(429, 300);
      const current = (await client.query('SELECT public_key,generation FROM vaults.device_pqc_keys WHERE tenant_id=$1 AND device_id=$2 FOR UPDATE', [auth.tenantId, auth.deviceId])).rows[0];
      const generation = current ? Number(current.generation) + 1 : 1;
      if (!Number.isSafeInteger(generation) || generation > 64) bad();
      const challenge = randomBytes(32), expiresAt = new Date(now.getTime() + 5 * 60000);
      const binding = { protocolVersion: 1, purpose: 'device-pqc-enrollment', tenantId: auth.tenantId,
        accountId: auth.accountId, deviceId: auth.deviceId, credentialEpoch: auth.credentialEpoch,
        generation, currentPublicKey: current?.public_key.toString('base64url') || null,
        publicKey: publicBytes.toString('base64url'), challengeId: challenge.toString('base64url'), expiresAt: expiresAt.toISOString() };
      await client.query('INSERT INTO vaults.device_pqc_challenges(tenant_id,device_id,challenge,binding,expires_at) VALUES($1,$2,$3,$4,$5)',
        [auth.tenantId, auth.deviceId, challenge, binding, expiresAt]);
      return binding;
    });
  }
  async complete(auth, { challengeId, signature, pqSignature, previousPqSignature }) {
    let challenge, classical, nextProof, previousProof;
    try {
      challenge = decodePqcField(challengeId, 32); classical = decodePqcField(signature, 64);
      nextProof = decodePqcField(pqSignature, PQC_SIGNATURE_BYTES);
      if (previousPqSignature !== undefined) previousProof = decodePqcField(previousPqSignature, PQC_SIGNATURE_BYTES);
    } catch { bad(); }
    return this.tx(async client => {
      const actor = await this.actor(client, auth), now = this.now();
      const pending = (await client.query('SELECT * FROM vaults.device_pqc_challenges WHERE tenant_id=$1 AND device_id=$2 AND challenge=$3 FOR UPDATE', [auth.tenantId, auth.deviceId, challenge])).rows[0];
      if (!pending || pending.consumed_at || pending.expires_at <= now) throw new AuthError();
      const binding = pending.binding;
      if (binding.accountId !== auth.accountId || binding.deviceId !== auth.deviceId || binding.tenantId !== auth.tenantId
        || binding.credentialEpoch !== auth.credentialEpoch || binding.challengeId !== challengeId) throw new AuthError();
      const current = (await client.query('SELECT public_key,generation FROM vaults.device_pqc_keys WHERE tenant_id=$1 AND device_id=$2 FOR UPDATE', [auth.tenantId, auth.deviceId])).rows[0];
      if ((current?.public_key.toString('base64url') || null) !== binding.currentPublicKey
        || binding.generation !== (current ? Number(current.generation) + 1 : 1)) throw new AuthError();
      const message = canonical(binding), key = decodePqcField(binding.publicKey, PQC_PUBLIC_KEY_BYTES);
      if (!verify(null, message, rawEd(actor.signing_public_key), classical)
        || !verifyPqcSignature(key, PQC_PURPOSE.trustTransition, message, nextProof)
        || (current && !verifyPqcSignature(current.public_key, PQC_PURPOSE.trustTransition, message, previousProof))) throw new AuthError();
      await client.query(`INSERT INTO vaults.device_pqc_keys(tenant_id,device_id,public_key,generation,enrolled_at) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(tenant_id,device_id) DO UPDATE SET public_key=excluded.public_key,generation=excluded.generation,enrolled_at=excluded.enrolled_at`,
      [auth.tenantId, auth.deviceId, key, binding.generation, now]);
      await client.query('INSERT INTO vaults.device_pqc_key_history(tenant_id,device_id,generation,public_key,certificate) VALUES($1,$2,$3,$4,$5)',
        [auth.tenantId,auth.deviceId,binding.generation,key,{binding,signature,pqSignature,...(previousPqSignature?{previousPqSignature}:{})}]);
      await client.query('UPDATE vaults.device_pqc_challenges SET consumed_at=$4 WHERE tenant_id=$1 AND device_id=$2 AND challenge=$3', [auth.tenantId, auth.deviceId, challenge, now]);
      // Classical-only sessions must not survive a successful PQ trust transition.
      await client.query('UPDATE vaults.sessions SET revoked_at=$3 WHERE tenant_id=$1 AND device_id=$2 AND revoked_at IS NULL', [auth.tenantId, auth.deviceId, now]);
      return { suite: 'Ed25519+ML-DSA-65', generation: binding.generation, requiresReauthentication: true };
    });
  }
}
