import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { createSignedOperation, createSignedCheckpoint, verifySignedOperation, verifyCheckpoint, checkpointHash, nextOperationHead, GENESIS_HASH } from '../../../packages/sync/src/index.mjs';
import { serverPqcKey, pqcPublicKey, verifyPqcSignature, signPqcSignature } from '../../../packages/sync/src/pqc.mjs';
import { verifySyncHistory, verifyCheckpoints } from '../../web/src/signed-sync.mjs';

test('hybrid sync and checkpoints interoperate with Rust/WASM and reject key, purpose and downgrade attacks',async()=>{
  const tenantId=randomUUID(),vaultId=randomUUID(),deviceId=randomUUID();
  const ed=generateKeyPairSync('ed25519'),pq=generateKeyPairSync('ml-dsa-65');
  const publicKey=ed.publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64url');
  const operation=createSignedOperation({tenantId,vaultId,deviceId,epoch:1,causalBase:0,kind:'item.create',itemId:randomUUID(),payloadHash:randomBytes(32).toString('hex')},ed.privateKey,pq.privateKey);
  const expected={tenantId,vaultId,deviceId,epoch:1,publicKey:ed.publicKey,pqPublicKey:pqcPublicKey(pq.privateKey),pqGeneration:1};
  verifySignedOperation(operation,expected);
  assert.throws(()=>verifySignedOperation({...operation,pqSignature:randomBytes(3309).toString('base64url')},expected));
  const legacy=createSignedOperation({...operation,protocolVersion:1},ed.privateKey);
  assert.throws(()=>verifySignedOperation(legacy,expected),/pq_signature_required/);
  const wasm=createRequire(import.meta.url)('../wasm-auth/vaults_browser_fixture.cjs'),core=new wasm.ExperimentalEcf1Core();
  const verifyPq=(key,purpose,message,signature)=>{core.verify_device(key,purpose,message,signature);return true};
  const binding={protocolVersion:1,purpose:'device-pqc-enrollment',tenantId,accountId:randomUUID(),deviceId,credentialEpoch:1,generation:1,currentPublicKey:null,publicKey:operation.pqPublicKey,challengeId:randomBytes(32).toString('base64url'),expiresAt:new Date().toISOString()};
  const message=Buffer.from(JSON.stringify(binding,Object.keys(binding).sort()));
  const certificate={binding,signature:sign(null,message,ed.privateKey).toString('base64url'),pqSignature:signPqcSignature(pq.privateKey,8,message).toString('base64url')};
  const history={devicePqcCertificates:{[deviceId]:[{generation:1,publicKey:operation.pqPublicKey,certificate}]},cursor:1,hasMore:false,devicePublicKeys:{[deviceId]:publicKey},operations:[{cursor:1,operation}]};
  try{
    await assert.rejects(verifySyncHistory(history,{tenantId,vaultId,verifyPq}),/ANCHOR_REQUIRED/);
    await verifySyncHistory(history,{tenantId,vaultId,verifyPq,knownPqKeys:{[`${deviceId}:1`]:operation.pqPublicKey},requirePq:true});
    await assert.rejects(verifySyncHistory(history,{tenantId,vaultId,verifyPq,knownPqKeys:{[`${deviceId}:1`]:pqcPublicKey(generateKeyPairSync('ml-dsa-65').privateKey).toString('base64url')}}));
    const cp=createSignedCheckpoint({tenantId,vaultId,epoch:1,cursor:1,previousCheckpointHash:GENESIS_HASH,operationHeadHash:nextOperationHead(GENESIS_HASH,operation)},ed.privateKey,pq.privateKey);
    verifyCheckpoint(cp,{...expected,previousCheckpoint:null});
    await verifyCheckpoints([cp],history,{tenantId,vaultId,publicKey,verifyPq});
    assert.equal(verifyPqcSignature(pqcPublicKey(pq.privateKey),5,Buffer.from('wrong message'),Buffer.from(cp.pqSignature,'base64url')),false);
    const downgrade=createSignedCheckpoint({...cp,protocolVersion:1,previousCheckpointHash:checkpointHash(cp)},ed.privateKey);
    assert.throws(()=>verifyCheckpoint(downgrade,{...expected,previousCheckpoint:cp}));
    await assert.rejects(verifyCheckpoints([cp,downgrade],history,{tenantId,vaultId,publicKey,verifyPq}));
    const seed=randomBytes(32),other=randomUUID();
    assert.deepEqual(pqcPublicKey(serverPqcKey(seed,tenantId)),pqcPublicKey(serverPqcKey(seed,tenantId)));
    assert.notDeepEqual(pqcPublicKey(serverPqcKey(seed,tenantId)),pqcPublicKey(serverPqcKey(seed,other)));
    seed.fill(0);
  }finally{core.lock();core.free()}
});
