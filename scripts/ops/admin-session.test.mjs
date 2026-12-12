import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {adminSessionHeaders,provisionAdminDevice} from './admin-session.mjs';
import {verifyPqcSignature} from '../../packages/sync/src/pqc.mjs';

// Fresh keys are created by the production helper in this disposable directory.
// All HTTP is mocked; no production identity, email or provider is contacted.
async function fixture(t,{offset=300000,alter=value=>value}={}){
 const secretsDirectory=await mkdtemp(join(tmpdir(),'127v-admin-clock-'));
 t.after(()=>rm(secretsDirectory,{recursive:true,force:true}));
 const origin='https://admin.example.invalid',account=randomBytes(32).toString('base64url');
 let binding,registered=false,revoked=false,keyId,completions=0;const calls=[];
 const config={origin,secretsDirectory};
 const response=(value,cookie)=>Response.json(value,{headers:cookie?{'Set-Cookie':cookie}: {}});
 const fetchImpl=async(url,options)=>{
  const path=new URL(url).pathname.split('/').at(-1);
  calls.push(path);
  assert.equal(options.redirect,'error');
  assert.equal(options.headers.Origin,origin);
  if(path==='session'){
   assert.equal(options.headers.Authorization,'Bearer fixture-operator');
   return response({},'primary=fixture-session; Secure; HttpOnly');
  }
  assert.match(options.headers.Cookie,/primary=fixture-session/);
  assert.equal(options.headers.Authorization,undefined);
  if(path==='status')return response({required:true,account,registered,devices:registered&&!revoked?[createHash('sha256').update(account+':'+keyId).digest('hex')]:[]});
  const value=JSON.parse(options.body);
  if(path==='start'){
   keyId=value.keyId;
   assert.equal(value.mode,registered?'login':'enroll');
   binding=alter({version:1,purpose:'admin-pqc-'+value.mode,origin,account,keyId,publicKey:value.publicKey,challengeId:randomBytes(32).toString('base64url'),expiresAt:Date.now()+offset});
   return response(binding,'challenge=fixture-challenge; Secure; HttpOnly');
  }
  assert.equal(path,'complete');
  assert.match(options.headers.Cookie,/challenge=fixture-challenge/);
  assert.equal(value.challengeId,binding.challengeId);
  assert.ok(verifyPqcSignature(Buffer.from(binding.publicKey,'base64url'),registered?1:8,Buffer.from(JSON.stringify(binding,Object.keys(binding).sort())),Buffer.from(value.signature,'base64url')));
  registered=true;completions++;
  return response({authenticated:true},'primary=fixture-authenticated; Secure; HttpOnly');
 };
 return {
  run:()=>adminSessionHeaders(config,'fixture-operator',{fetchImpl}),
  enroll:()=>provisionAdminDevice(config,'fixture-operator','enroll',{fetchImpl}),
  completions:()=>completions,calls,secretsDirectory,revoke:()=>{revoked=true;}
 };
}

test('operator enrollment and repeat ML-DSA login accept small server clock lead',async t=>{
 const f=await fixture(t,{offset:301000});
 assert.match((await f.enroll()).Cookie,/primary=fixture-authenticated/);
 assert.match((await f.run()).Cookie,/primary=fixture-authenticated/);
 assert.equal(f.completions(),2);
});

test('operator challenge still rejects expired and excessively future expiry before signing',async t=>{
 for(const offset of [-60000,360000])await t.test(String(offset),async t=>{
  const f=await fixture(t,{offset});
  await assert.rejects(f.enroll(),/Invalid operator PQ binding/);
  assert.equal(f.completions(),0);
 });
});

test('clock tolerance never relaxes operator identity, purpose or shape binding',async t=>{
 const changes={origin:b=>({...b,origin:'https://other.example.invalid'}),account:b=>({...b,account:randomBytes(32).toString('base64url')}),keyId:b=>({...b,keyId:randomBytes(32).toString('base64url')}),publicKey:b=>({...b,publicKey:''}),purpose:b=>({...b,purpose:'manage-pqc-enroll'}),version:b=>({...b,version:2}),extra:b=>({...b,extra:true}),challenge:b=>({...b,challengeId:'invalid'}),expiry:b=>({...b,expiresAt:'invalid'})};
 for(const [name,alter] of Object.entries(changes))await t.test(name,async t=>{
  const f=await fixture(t,{alter});
  await assert.rejects(f.enroll(),/Invalid operator PQ binding/);
  assert.equal(f.completions(),0);
 });
});

test('sign-in only with a missing record neither connects nor creates a device',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.run(),/record is missing/);
 assert.deepEqual(await readdir(f.secretsDirectory),[]);
 assert.deepEqual(f.calls,[]);
});
test('sign-in only does not attempt a durable enrollment or recovery after revocation',async t=>{
 const f=await fixture(t);
 await f.enroll();
 const path=join(f.secretsDirectory,'admin-pqc-device.json');
 const original=Buffer.concat([await readFile(path),Buffer.from('\n')]);
 await writeFile(path,original);
 assert.match((await f.run()).Cookie,/primary=fixture-authenticated/);
 assert.deepEqual(await readFile(path),original);
 f.revoke();f.calls.length=0;
 await assert.rejects(f.run(),/not active/);
 assert.deepEqual(f.calls,['session','status']);
 assert.deepEqual(await readFile(path),original);
 f.calls.length=0;
 await assert.rejects(f.enroll(),/previously enrolled runner key/);
 assert.deepEqual(f.calls,['session','status']);
 assert.equal(f.completions(),2);
});
