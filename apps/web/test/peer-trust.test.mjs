import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {importPeerAnchor,peerPins,peerFingerprint} from '../src/peer-trust.mjs';
import {verifyPqcTrustChain} from '../src/pqc-trust.mjs';
import {verifySyncHistory} from '../src/signed-sync.mjs';
import {pqcPublicKey,signPqcSignature,verifyPqcSignature} from '../../../packages/sync/src/pqc.mjs';
function fixture(){
 const ed=generateKeyPairSync('ed25519'),pq=generateKeyPairSync('ml-dsa-65');
 const anchor={version:1,purpose:'127Vaults-peer-anchor',origin:'https://vault.example.invalid',tenantId:randomUUID(),deviceId:randomUUID(),publicKey:ed.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64url'),pqPublicKey:pqcPublicKey(pq.privateKey).toString('base64url'),generation:1};
 const binding={protocolVersion:1,purpose:'device-pqc-enrollment',tenantId:anchor.tenantId,deviceId:anchor.deviceId,accountId:randomUUID(),credentialEpoch:1,generation:1,currentPublicKey:null,publicKey:anchor.pqPublicKey,challengeId:randomBytes(32).toString('base64url'),expiresAt:new Date().toISOString()};
 const message=Buffer.from(JSON.stringify(binding,Object.keys(binding).sort()));
 const entries=[{generation:1,publicKey:anchor.pqPublicKey,certificate:{binding,signature:sign(null,message,ed.privateKey).toString('base64url'),pqSignature:signPqcSignature(pq.privateKey,8,message).toString('base64url')}}];
 const scope={origin:anchor.origin,tenantId:anchor.tenantId};return{anchor,entries,scope};
}
test('an independently fingerprinted peer anchor admits first contact; self-signed introduction alone never does',async()=>{
 const{anchor,entries,scope}=fixture();
 const verifier={tenantId:anchor.tenantId,deviceId:anchor.deviceId,publicKey:anchor.publicKey,verifyPq:(key,purpose,message,proof)=>verifyPqcSignature(Buffer.from(key),purpose,Buffer.from(message),Buffer.from(proof))};
 await assert.rejects(verifyPqcTrustChain(entries,verifier),/ANCHOR_REQUIRED/);
 const anchors=await importPeerAnchor(JSON.stringify(anchor),await peerFingerprint(anchor),scope),pins=peerPins(anchors,scope);
 assert.equal((await verifyPqcTrustChain(entries,{...verifier,knownKeys:pins.pq}))[anchor.deviceId+':1'],anchor.pqPublicKey);
 const other=fixture().anchor;
 await assert.rejects(importPeerAnchor(JSON.stringify({...anchor,pqPublicKey:other.pqPublicKey}),await peerFingerprint(anchor),scope),/MISMATCH/);
 const changed={...anchor,pqPublicKey:other.pqPublicKey};await assert.rejects(importPeerAnchor(JSON.stringify(changed),await peerFingerprint(changed),scope,anchors),/CHANGED/);
});
test('wrong installation, device, origin, noncanonical keys and oversized peer files fail before persistence',async()=>{
 const{anchor,scope}=fixture();
 for(const changed of [{...anchor,tenantId:randomUUID()},{...anchor,origin:'https://other.invalid'},{...anchor,deviceId:'invalid'},{...anchor,publicKey:anchor.publicKey+'='},{...anchor,generation:2},{...anchor,extra:true}])await assert.rejects(importPeerAnchor(JSON.stringify(changed),await peerFingerprint(changed),scope));
 await assert.rejects(importPeerAnchor(' '.repeat(6001),'a'.repeat(64),scope));
 await assert.rejects(importPeerAnchor(JSON.stringify(anchor),'',scope));
 const id=anchor.deviceId;assert.throws(()=>peerPins({[randomUUID()]:anchor},scope));assert.equal(anchor.deviceId,id);
});
test('strict PQ history refuses a classical first operation instead of treating it as an introduction',async()=>{
 await assert.rejects(verifySyncHistory({cursor:1,operations:[{cursor:1,operation:{protocolVersion:1}}]}, {requirePq:true}),/PQ_OPERATION_REQUIRED/);
});
test('public cross-language fingerprint vector uses sorted canonical fields, not file formatting',async()=>{
 // Dedicated non-secret exact-byte vector, shared with the native anchor tests.
 const anchor={version:1,purpose:'127Vaults-peer-anchor',origin:'https://vault.example.invalid',tenantId:'01010101-0101-4101-8101-010101010101',deviceId:'03030303-0303-4303-8303-030303030303',publicKey:Buffer.alloc(32,3).toString('base64url'),pqPublicKey:Buffer.alloc(1952,4).toString('base64url'),generation:1};
 assert.equal(await peerFingerprint(anchor),'ee22639374aa6cb7583a2491bd18ac11048288fc09e7b04a129893a887b4c1a4');
});
