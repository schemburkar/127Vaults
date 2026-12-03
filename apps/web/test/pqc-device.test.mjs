import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createPublicKey, verify } from 'node:crypto';
import { createRequire } from 'node:module';
import { enrollPqcDevice, pqcDeviceProof, restorePqcDevice } from '../src/pqc-device.mjs';
import { verifyPqcSignature } from '../../server/src/pqc-signatures.mjs';

const wasm = createRequire(import.meta.url)('../../server/wasm-auth/vaults_browser_fixture.cjs');
const b64 = bytes => Buffer.from(bytes).toString('base64url');
const un = source => Buffer.from(source,'base64url');
const canonical = value => Buffer.from(JSON.stringify(value,Object.keys(value).sort()));
async function fixture(t) {
  const tenantId=randomUUID(),accountId=randomUUID(),deviceId=randomUUID();
  const core=new wasm.ExperimentalEcf1Core();t.after(()=>{core.lock();core.free()});
  const template=Buffer.alloc(77);template[0]=1;unId(tenantId).copy(template,1);unId(accountId).copy(template,17);template.writeUInt32BE(1,65);template.writeBigUInt64BE(1n,69);
  const root=core.create_root(template,randomBytes(32),randomBytes(32));
  const keys=await crypto.subtle.generateKey('Ed25519',false,['sign','verify']);
  const ed=createPublicKey({key:Buffer.from(await crypto.subtle.exportKey('spki',keys.publicKey)),format:'der',type:'spki'});
  const identity={accountId,deviceId,privateKey:keys.privateKey},events=[];
  let saved,binding,committed;
  const persist=async value=>{events.push('persist');saved=value};
  const send=async(path,options)=>{
    events.push(path.endsWith('/start')?'start':'complete');
    assert.ok(saved?.pqc,'encrypted seed must be durable before any server enrollment request');
    if(path.endsWith('/start'))return binding={protocolVersion:1,purpose:'device-pqc-enrollment',tenantId,accountId,deviceId,credentialEpoch:1,
      generation:1,currentPublicKey:null,publicKey:options.body.publicKey,challengeId:b64(randomBytes(32)),expiresAt:new Date(Date.now()+300000).toISOString()};
    const message=canonical(binding);
    assert.equal(verify(null,message,ed,un(options.body.signature)),true);
    assert.equal(verifyPqcSignature(un(binding.publicKey),8,message,un(options.body.pqSignature)),true);
    committed=true;
    return{suite:'Ed25519+ML-DSA-65',generation:1,requiresReauthentication:true};
  };
  return{core,root,identity,events,persist,send,get saved(){return saved},get committed(){return committed}};
}
const unId=value=>Buffer.from(value.replaceAll('-',''),'hex');

test('browser enrollment persists a wrapped seed before server enforcement and produces independent PQ authentication proofs',async t=>{
  const f=await fixture(t),identity=await enrollPqcDevice(f);
  assert.deepEqual(f.events,['persist','start','complete','persist']);
  assert.equal(identity.pqc.confirmed,true);assert.equal(un(identity.pqc.envelope).length,205);
  const message=randomBytes(64),proof=pqcDeviceProof(f.core,f.root,identity,message);
  assert.equal(verifyPqcSignature(un(identity.pqc.publicKey),1,message,un(proof)),true);
  const signer=restorePqcDevice(f.core,f.root,identity);f.core.release_device_signer(signer);signer.free();
});

test('a lost enrollment reply leaves the exact wrapped key available for the next two-proof login',async t=>{
  const f=await fixture(t);
  await assert.rejects(enrollPqcDevice({...f,send:async(...args)=>{
    const result=await f.send(...args);if(args[0].endsWith('/complete'))throw Error('lost reply');return result;
  }}),/lost reply/);
  assert.equal(f.committed,true);assert.equal(f.saved.pqc.confirmed,undefined);
  const message=randomBytes(64);
  assert.equal(verifyPqcSignature(un(f.saved.pqc.publicKey),1,message,un(pqcDeviceProof(f.core,f.root,f.saved,message))),true);
});

test('browser rejects a changed enrollment binding before signing or completing it',async t=>{
  const f=await fixture(t);
  await assert.rejects(enrollPqcDevice({...f,send:async(...args)=>({...await f.send(...args),accountId:randomUUID()})}),/INVALID_DEVICE_PROTECTION/);
  assert.equal(f.committed,undefined);assert.deepEqual(f.events,['persist','start']);
});
