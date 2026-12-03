// Persistence contains only public pins and a root-authenticated encrypted seed.
const canonical = value => new TextEncoder().encode(JSON.stringify(value, Object.keys(value).sort()));
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const un = (value, length) => {
  if (typeof value !== 'string' || value.length !== Math.ceil(length * 4 / 3) || !/^[A-Za-z0-9_-]+$/.test(value)) throw Error('INVALID_DEVICE_PROTECTION');
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  if (bytes.length !== length || b64(bytes) !== value) throw Error('INVALID_DEVICE_PROTECTION');
  return bytes;
};
const deviceBytes = id => {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw Error('INVALID_DEVICE_PROTECTION');
  return Uint8Array.from(id.replaceAll('-', '').match(/../g), value => parseInt(value, 16));
};

export function restorePqcDevice(core, root, identity) {
  const record = identity.pqc;
  if (!record || record.version !== 1 || record.algorithm !== 'ML-DSA-65') throw Error('INVALID_DEVICE_PROTECTION');
  return core.open_device_signer(root, deviceBytes(identity.deviceId), un(record.envelope, 205), un(record.publicKey, 1952));
}

export function pqcDeviceProof(core, root, identity, proof) {
  return pqcDeviceSignature(core,root,identity,1,proof);
}
export function pqcDeviceSignature(core, root, identity, purpose, proof) {
  if (!identity.pqc) return undefined;
  const signer = restorePqcDevice(core, root, identity);
  try { return b64(core.sign_device(signer, purpose, proof)); }
  finally { core.release_device_signer(signer); signer.free?.(); }
}

/** Persist before the server can require this key; an interrupted reply is recoverable. */
export async function enrollPqcDevice({ core, root, identity, send, persist, check = () => {} }) {
  check();
  const signer = identity.pqc ? restorePqcDevice(core, root, identity) : core.create_device_signer(root, deviceBytes(identity.deviceId));
  try {
    const pqc = { version: 1, algorithm: 'ML-DSA-65', publicKey: b64(signer.public_key()), envelope: b64(signer.envelope()) };
    const staged = { ...identity, pqc };
    await persist(staged); check();
    const binding = await send('/api/v1/devices/pqc/start', { method: 'POST', responseLimit: 8192, body: { publicKey: pqc.publicKey } });
    check();
    const context = root.context(), hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
    const uuid = bytes => { const h = hex(bytes); return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`; };
    if (!binding || Object.keys(binding).length !== 11 || binding.protocolVersion !== 1 || binding.purpose !== 'device-pqc-enrollment'
      || binding.tenantId !== uuid(context.slice(1,17)) || binding.accountId !== identity.accountId
      || binding.deviceId !== identity.deviceId || binding.publicKey !== pqc.publicKey
      || binding.currentPublicKey !== null || binding.generation !== 1
      || binding.credentialEpoch !== Number(new DataView(context.buffer, context.byteOffset).getBigUint64(85))
      || typeof binding.expiresAt !== 'string' || !Number.isFinite(Date.parse(binding.expiresAt))
      || Date.parse(binding.expiresAt) <= Date.now() || Date.parse(binding.expiresAt) > Date.now() + 5 * 60000) throw Error('INVALID_DEVICE_PROTECTION');
    un(binding.challengeId,32);
    const message = canonical(binding), signature = b64(new Uint8Array(await crypto.subtle.sign('Ed25519', identity.privateKey, message)));
    check();
    const result = await send('/api/v1/devices/pqc/complete', { method: 'POST', responseLimit: 8192, body: { challengeId: binding.challengeId,
      signature, pqSignature: b64(core.sign_device(signer, 8, message)) } });
    check();
    if (result.suite !== 'Ed25519+ML-DSA-65' || result.generation !== 1 || result.requiresReauthentication !== true) throw Error('INVALID_DEVICE_PROTECTION');
    const confirmed = { ...staged, pqc: { ...pqc, confirmed: true } };
    await persist(confirmed); check();
    return confirmed;
  } finally { core.release_device_signer(signer); signer.free?.(); }
}
