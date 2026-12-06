import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {verifyPqcTrustChain} from '../src/pqc-trust.mjs';
import {pqcPublicKey,signPqcSignature,verifyPqcSignature} from '../../../packages/sync/src/pqc.mjs';
const canonical=b=>Buffer.from(JSON.stringify(b,Object.keys(b).sort()));
function fixture(){
 const tenantId=randomUUID(),deviceId=randomUUID(),accountId=randomUUID(),ed=generateKeyPairSync('ed25519'),keys=[generateKeyPairSync('ml-dsa-65'),generateKeyPairSync('ml-dsa-65')];
 const entries=keys.map((key,index)=>{
  const publicKey=pqcPublicKey(key.privateKey).toString('base64url');
  const binding={protocolVersion:1,purpose:'device-pqc-enrollment',tenantId,accountId,deviceId,credentialEpoch:1,generation:index+1,currentPublicKey:index?pqcPublicKey(keys[index-1].privateKey).toString('base64url'):null,publicKey,challengeId:randomBytes(32).toString('base64url'),expiresAt:new Date().toISOString()};
  const bytes=canonical(binding);return{generation:index+1,publicKey,certificate:{binding,signature:sign(null,bytes,ed.privateKey).toString('base64url'),pqSignature:signPqcSignature(key.privateKey,8,bytes).toString('base64url'),...(index?{previousPqSignature:signPqcSignature(keys[index-1].privateKey,8,bytes).toString('base64url')}:{})}};
 });
 return{entries,scope:{tenantId,deviceId,publicKey:ed.publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64url'),knownKeys:{[deviceId+':1']:entries[0].publicKey},verifyPq:(key,purpose,message,proof)=>verifyPqcSignature(Buffer.from(key),purpose,Buffer.from(message),Buffer.from(proof))}};
}
test('public PQ trust chains verify both new and previous possession and preserve remembered anchors',async()=>{
 const {entries,scope}=fixture(),pins=await verifyPqcTrustChain(entries,scope);
 await assert.rejects(verifyPqcTrustChain(entries,{...scope,knownKeys:{}}),/ANCHOR_REQUIRED/);
 assert.equal(pins[`${scope.deviceId}:2`],entries[1].publicKey);
 const legacy={...entries[0],certificate:null};
 await assert.rejects(verifyPqcTrustChain([legacy,entries[1]],{...scope,knownKeys:{}}),/ANCHOR_REQUIRED/);
 assert.deepEqual(await verifyPqcTrustChain([legacy,entries[1]],{...scope,knownKeys:{[`${scope.deviceId}:1`]:entries[0].publicKey}}),pins);
});
test('forged transitions, gaps, wrong scope, changed anchors, oversized chains and malformed public fields are rejected',async()=>{
 const {entries,scope}=fixture();
 for(const mutate of [v=>delete v[1].certificate.previousPqSignature,v=>v[1].certificate.previousPqSignature=randomBytes(3309).toString('base64url'),v=>v[1].certificate.binding.deviceId=randomUUID(),v=>v[1].certificate.binding.tenantId=randomUUID(),v=>v[1].certificate.binding.publicKey=v[0].publicKey,v=>v[1].certificate.binding.generation=3,v=>v[1].certificate.binding.extra=true,v=>v[1].certificate.pqSignature='A'.repeat(100000)]){
  const value=structuredClone(entries);mutate(value);await assert.rejects(verifyPqcTrustChain(value,scope));
 }
 await assert.rejects(verifyPqcTrustChain([entries[1]],{...scope,knownKeys:{}}));
 await assert.rejects(verifyPqcTrustChain(Array(65).fill(entries[0]),scope));
 await assert.rejects(verifyPqcTrustChain(entries,{...scope,knownKeys:{[`${scope.deviceId}:1`]:'changed'}}));
});
