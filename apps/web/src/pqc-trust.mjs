// Public certificate verification. Secret keys never enter this module.
const encode = value => new TextEncoder().encode(JSON.stringify(value,Object.keys(value).sort()));
function decode(value,size){
  if(typeof value!=='string'||value.length!==Math.ceil(size*4/3)||!/^[A-Za-z0-9_-]+$/.test(value))throw Error('INVALID_PQ_TRUST_CHAIN');
  const bytes=Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
  if(bytes.length!==size||btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')!==value)throw Error('INVALID_PQ_TRUST_CHAIN');return bytes;
}
export async function verifyPqcTrustChain(entries,{tenantId,deviceId,publicKey,knownKeys={},verifyPq}){
  if(!Array.isArray(entries)||entries.length>64||typeof verifyPq!=='function')throw Error('INVALID_PQ_TRUST_CHAIN');
  const key=await crypto.subtle.importKey('raw',decode(publicKey,32),'Ed25519',false,['verify']),pins={};
  for(const entry of entries){
    const generation=entry.generation,pin=knownKeys[`${deviceId}:${generation}`];
    if(!Number.isSafeInteger(generation)||generation<1||generation>64||pins[generation]||pin&&pin!==entry.publicKey)throw Error('INVALID_PQ_TRUST_CHAIN');
    decode(entry.publicKey,1952);
    // Schema-11 rows may anchor a chain only when their PQ key is remembered.
    if(!entry.certificate){if(!pin)throw Error('PQ_TRUST_ANCHOR_REQUIRED');pins[generation]=pin;continue;}
    const c=entry.certificate,b=c.binding;
    if(!b||Object.keys(b).length!==11||b.protocolVersion!==1||b.purpose!=='device-pqc-enrollment'||b.tenantId!==tenantId||b.deviceId!==deviceId
      ||b.generation!==generation||b.publicKey!==entry.publicKey||typeof b.accountId!=='string'||b.accountId.length!==36
      ||!Number.isSafeInteger(b.credentialEpoch)||b.credentialEpoch<1||typeof b.expiresAt!=='string'||b.expiresAt.length!==24||!Number.isFinite(Date.parse(b.expiresAt)))throw Error('INVALID_PQ_TRUST_CHAIN');
    decode(b.challengeId,32);const message=encode(b);
    if(!await crypto.subtle.verify('Ed25519',key,decode(c.signature,64),message)||await verifyPq(decode(entry.publicKey,1952),8,message,decode(c.pqSignature,3309))!==true)throw Error('INVALID_PQ_TRUST_CHAIN');
    if(generation===1){
      // Possession of a new key, or a classical introduction, is not an anchor.
      if(!pin)throw Error('PQ_TRUST_ANCHOR_REQUIRED');
      if(b.currentPublicKey!==null||c.previousPqSignature!==undefined)throw Error('INVALID_PQ_TRUST_CHAIN');
    }
    else{const prior=pins[generation-1]||knownKeys[`${deviceId}:${generation-1}`];if(!prior||b.currentPublicKey!==prior||await verifyPq(decode(prior,1952),8,message,decode(c.previousPqSignature,3309))!==true)throw Error('INVALID_PQ_TRUST_CHAIN');}
    pins[generation]=entry.publicKey;
  }
  return Object.fromEntries(Object.entries(pins).map(([generation,key])=>[`${deviceId}:${generation}`,key]));
}
