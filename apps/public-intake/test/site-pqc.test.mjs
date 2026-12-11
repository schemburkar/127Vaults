import {customerPrincipal,handleCustomerPortal} from '../cloudflare/customer-portal.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,generateKeyPairSync} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {LocalD1} from './fixtures/local-d1.mjs';
import {TrialStore} from '../cloudflare/store.mjs';
import {encryptionKey,limiterKey,hash,seal} from '../cloudflare/crypto.mjs';
import {handleSitePqc,sitePqcState,verifySitePqc} from '../cloudflare/site-pqc.mjs';
import {pqcPublicKey,signPqcSignature} from '../../../packages/sync/src/pqc.mjs';
const origin='https://manage.example.test',canonical=v=>Buffer.from(JSON.stringify(v,Object.keys(v).sort()));
const makeKey=()=>{const key=generateKeyPairSync('ml-dsa-65');return{key,keyId:randomBytes(32).toString('base64url'),publicKey:pqcPublicKey(key.privateKey).toString('base64url')}};

test('fresh accounts require PQ by default even without enable flags; only explicit compatibility can opt out', async t => {
  const f = await fixture(t);
  delete f.env.CUSTOMER_PQC_AUTH;
  delete f.env.CLOUD_ADMIN_PQC_AUTH;
  assert.equal((await f.call('/status')).value.required, true);
  f.env.SITE_CLASSICAL_DEVICE_AUTH = '1';
  assert.equal((await f.call('/status')).value.required, false);
  delete f.env.SITE_CLASSICAL_DEVICE_AUTH;
  const key = makeKey(), started = await f.start(key);
  assert.equal((await f.complete(key, started)).status, 200);
  f.env.SITE_CLASSICAL_DEVICE_AUTH = '1';
  assert.equal((await f.call('/status')).value.required, true);
});
async function fixture(t,realm='manage'){
 const db=new LocalD1();t.after(()=>db.close());
 for(const file of ['0001_trials.sql','0009_site_pqc.sql'])db.database.exec(await readFile(new URL('../cloudflare/migrations/'+file,import.meta.url),'utf8'));
 const env={INTAKE_KEY:randomBytes(32).toString('hex'),CUSTOMER_PQC_AUTH:'1',CLOUD_ADMIN_PQC_AUTH:'1',SITE_REQUIRE_TRUSTED_DEVICE:'1'};
 const now=Date.now(),key=await encryptionKey(env.INTAKE_KEY,'fixture-pqc'),store=new TrialStore(db,null,null,()=>now,await limiterKey(env.INTAKE_KEY));
 let principal=realm==='manage'?{kind:'email',email:randomBytes(8).toString('hex')+'@example.invalid',authenticatedAt:now}:{kind:'admin',subject:randomBytes(8).toString('hex'),authenticatedAt:now};
 let token=randomBytes(32).toString('base64url'),challengeCookie='';
 const call=async(path,input,{session=token,cookie=challengeCookie}={})=>{
  const request=new Request(origin+(realm==='manage'?'/api/customer/pqc':'/cloud-tenants/api/pqc')+path,{method:input===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie},...(input===undefined?{}:{body:JSON.stringify(input)})});
  let response;try{response=await handleSitePqc(request,env,store,now,{realm,origin,principal,key,sessionToken:session,json:(status,value,headers)=>Response.json(value,{status,headers}),createSession:async value=>{principal=value;return'fixture=session; Secure; HttpOnly'}});}catch(error){response=Response.json({error:error.code},{status:error.status||500})}
  if(response.headers.has('set-cookie')&&path==='/start')challengeCookie=response.headers.get('set-cookie').split(';')[0];
  return{status:response.status,value:await response.json()};
 };
 const start=async(device,mode='enroll',extra={})=>{const result=await call('/start',{mode,keyId:device.keyId,publicKey:device.publicKey,...extra});assert.equal(result.status,200,JSON.stringify(result));return result.value};
 const complete=async(device,binding,extra={})=>call('/complete',{challengeId:binding.challengeId,signature:signPqcSignature(device.key.privateKey,binding.purpose.endsWith('-login')?1:8,canonical(binding)).toString('base64url')},extra);
 return{db,env,store,key,now,call,start,complete,get challengeCookie(){return challengeCookie},get principal(){return principal},set primary(value){principal={...value,authenticatedAt:now}},get session(){return token},set session(value){token=value},realm};
}
for(const realm of ['manage','admin'])test(`${realm}: enrollment, fresh primary sign-in, PQ login and one-use recovery protect the same principal`,async t=>{
 const f=await fixture(t,realm),first=makeKey();
 const initial=await f.call('/status');assert.equal(initial.value.required,true);assert.equal(initial.value.authenticated,false);
 const b=await f.start(first),result=await f.complete(first,b);assert.equal(result.status,200,JSON.stringify(result));assert.match(result.value.recoveryCode,/^127V-R1-[A-Za-z0-9_-]{43}$/);
 assert.equal((await f.call('/status')).value.authenticated,true);
 assert.equal((await f.complete(first,b)).status,403);
 const primary={...f.principal};delete primary.pqcId;f.primary=primary;
 assert.equal((await f.call('/status')).value.authenticated,false);
 const attacker=makeKey();assert.equal((await f.call('/start',{mode:'enroll',keyId:attacker.keyId,publicKey:attacker.publicKey})).status,403);
 const login=await f.start(first,'login');assert.equal((await f.complete(first,login)).status,200);
 f.primary=primary;
 const recovery=await f.start(attacker,'recover',{recoveryCode:result.value.recoveryCode});
 const recovered=await f.complete(attacker,recovery);assert.equal(recovered.status,200,JSON.stringify(recovered));assert.notEqual(recovered.value.recoveryCode,result.value.recoveryCode);
 f.primary=primary;
 assert.equal((await f.call('/start',{mode:'login',keyId:first.keyId,publicKey:first.publicKey})).status,403);
 assert.equal((await f.call('/start',{mode:'recover',keyId:first.keyId,publicKey:first.publicKey,recoveryCode:result.value.recoveryCode})).status,403);
 const current=await f.start(attacker,'login');assert.equal((await f.complete(attacker,current)).status,200);
});
test('PQ challenges bind session, browser, account, purpose and fresh primary authentication',async t=>{
 const f=await fixture(t),device=makeKey();
 let b=await f.start(device);assert.equal((await f.complete(device,b,{session:randomBytes(32).toString('base64url')})).status,403);
 b=await f.start(device);assert.equal((await f.complete(device,b,{cookie:''})).status,403);
 b=await f.start(device);const wrong=signPqcSignature(device.key.privateKey,1,canonical(b)).toString('base64url');assert.equal((await f.call('/complete',{challengeId:b.challengeId,signature:wrong})).status,403);
 b=await f.start(device);assert.equal((await f.complete(makeKey(),b)).status,403);
 b=await f.start(device);const changed={...f.principal,email:'different@example.invalid'};f.primary=changed;assert.equal((await f.complete(device,b)).status,403);
 f.primary={...f.principal,authenticatedAt:f.now-600001};
 // Explicit stale principal uses a separate call so the fixture cannot refresh it.
 const request=new Request(origin+'/api/customer/pqc/start',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({mode:'enroll',keyId:device.keyId,publicKey:device.publicKey})});
 await assert.rejects(handleSitePqc(request,f.env,f.store,f.now,{realm:'manage',origin,principal:{...f.principal,authenticatedAt:f.now-600001},key:f.key,json:Response.json,sessionToken:f.session}),e=>e.status===403);
});
test('bounded input, initial-enrollment races and removal of the enable flag fail closed',async t=>{
 const f=await fixture(t),a=makeKey(),b=makeKey(),first=await f.start(a),firstCookie=f.challengeCookie,second=await f.start(b),secondCookie=f.challengeCookie;
 const result=await f.complete(a,first,{cookie:firstCookie});assert.equal(result.status,200);
 assert.equal((await f.complete(b,second,{cookie:secondCookie})).status,409);
 delete f.env.CUSTOMER_PQC_AUTH;
 const principal={...f.principal};delete principal.pqcId;f.primary=principal;
 assert.equal((await f.call('/status')).value.required,true);
 assert.equal((await f.call('/status')).value.authenticated,false);
 assert.equal((await f.call('/start',{mode:'login',keyId:a.keyId,publicKey:'A'.repeat(12289)})).status,400);
 assert.equal(await verifySitePqc(a.publicKey,1,Buffer.from('bounded invalid proof'),randomBytes(3309).toString('base64url')),false);
});

test('production Manage principal gates every account request and revokes sessions when their PQ key is removed',async t=>{
 const f=await fixture(t),device=makeKey(),portalKey=await encryptionKey(f.env.INTAKE_KEY,'customer-portal');
 f.db.database.exec(await readFile(new URL('../cloudflare/migrations/0003_customer_portal.sql',import.meta.url),'utf8'));
 f.db.database.exec(await readFile(new URL('../cloudflare/migrations/0007_customer_passkeys.sql',import.meta.url),'utf8'));
 const token=randomBytes(32).toString('base64url'),id=await hash(origin+'\0'+token);
 const request=new Request(origin+'/api/customer/me',{headers:{Cookie:'__Host-127v-portal='+token}});
 const env={...f.env,CUSTOMER_PORTAL_ENABLED:'1'};
 const save=async principal=>f.db.prepare('INSERT OR REPLACE INTO customer_sessions (id,principal,expires_at) VALUES (?,?,?)').bind(id,await seal(principal,portalKey,'customer-session:'+id),f.now+3600000).run();
 await save(f.principal);
 assert.equal(await customerPrincipal(request,env,f.store,f.now),null);
 assert.equal((await customerPrincipal(request,env,f.store,f.now,{allowPending:true})).email,f.principal.email);
 const b=await f.start(device);assert.equal((await f.complete(device,b)).status,200);
 await save(f.principal);assert.equal((await customerPrincipal(request,env,f.store,f.now)).pqcId,f.principal.pqcId);
 await f.db.prepare('UPDATE site_pqc_keys SET revoked_at = ?').bind(f.now).run();
 delete env.CUSTOMER_PQC_AUTH;assert.equal(await customerPrincipal(request,env,f.store,f.now),null);
});

test('production Manage endpoints upgrade a restricted primary session only after a bound PQ proof',async t=>{
 const f=await fixture(t),device=makeKey(),key=await encryptionKey(f.env.INTAKE_KEY,'customer-portal');
 for(const file of ['0003_customer_portal.sql','0007_customer_passkeys.sql'])f.db.database.exec(await readFile(new URL('../cloudflare/migrations/'+file,import.meta.url),'utf8'));
 const primary=randomBytes(32).toString('base64url'),id=await hash(origin+'\0'+primary);
 await f.db.prepare('INSERT INTO customer_sessions (id,principal,expires_at) VALUES (?,?,?)').bind(id,await seal(f.principal,key,'customer-session:'+id),f.now+3600000).run();
 const env={...f.env,CUSTOMER_PORTAL_ENABLED:'1'};let cookie='__Host-127v-portal='+primary;
 const call=async(path,input)=>handleCustomerPortal(new Request(origin+'/api/customer/pqc/'+path,{method:input===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie},...(input===undefined?{}:{body:JSON.stringify(input)})}),env,f.store,f.now);
 assert.equal((await(await call('status')).json()).authenticated,false);
 const start=await call('start',{mode:'enroll',keyId:device.keyId,publicKey:device.publicKey}),binding=await start.json();
 cookie+='; '+start.headers.get('set-cookie').split(';')[0];
 const complete=await call('complete',{challengeId:binding.challengeId,signature:signPqcSignature(device.key.privateKey,8,canonical(binding)).toString('base64url')});
 assert.equal(complete.status,200,await complete.clone().text());cookie=complete.headers.get('set-cookie').split(';')[0];
 const status=await(await call('status')).json();assert.equal(status.authenticated,true);
 const request=new Request(origin+'/api/customer/me',{headers:{Cookie:cookie}});
 assert.ok((await customerPrincipal(request,env,f.store,f.now)).pqcId);
});

test('recovery code replacement requires a fresh proof from the already authenticated device and invalidates the previous code',async t=>{
 const f=await fixture(t),device=makeKey(),binding=await f.start(device),enrolled=await f.complete(device,binding);
 const primary={...f.principal};delete primary.pqcId;f.primary=primary;
 assert.equal((await f.call('/start',{mode:'renew-recovery',keyId:device.keyId,publicKey:device.publicKey})).status,403);
 const login=await f.start(device,'login');assert.equal((await f.complete(device,login)).status,200);
 const renewal=await f.start(device,'renew-recovery'),renewed=await f.complete(device,renewal);
 assert.equal(renewed.status,200);assert.notEqual(renewed.value.recoveryCode,enrolled.value.recoveryCode);
 f.primary=primary;const next=makeKey();
 assert.equal((await f.call('/start',{mode:'recover',keyId:next.keyId,publicKey:next.publicKey,recoveryCode:enrolled.value.recoveryCode})).status,403);
 const recovery=await f.start(next,'recover',{recoveryCode:renewed.value.recoveryCode});assert.equal((await f.complete(next,recovery)).status,200);
});

test('concurrent recovery-code replacements use a version guard and revoked keys never permit email-only re-enrollment',async t=>{
 const f=await fixture(t),device=makeKey(),binding=await f.start(device);await f.complete(device,binding);
 const first=await f.start(device,'renew-recovery'),firstCookie=f.challengeCookie,second=await f.start(device,'renew-recovery'),secondCookie=f.challengeCookie;
 const renewed=await f.complete(device,first,{cookie:firstCookie});assert.equal(renewed.status,200);
 assert.equal((await f.complete(device,second,{cookie:secondCookie})).status,409);
 await f.db.prepare('UPDATE site_pqc_keys SET revoked_at = ?').bind(f.now).run();
 const primary={...f.principal};delete primary.pqcId;f.primary=primary;
 const next=makeKey();assert.equal((await f.call('/start',{mode:'enroll',keyId:next.keyId,publicKey:next.publicKey})).status,403);
 const recovery=await f.start(next,'recover',{recoveryCode:renewed.value.recoveryCode});assert.equal((await f.complete(next,recovery)).status,200);
});

test('another primary session or browser cannot consume a victim challenge before its own proof arrives',async t=>{
 const f=await fixture(t),device=makeKey(),binding=await f.start(device),cookie=f.challengeCookie;
 assert.equal((await f.complete(device,binding,{session:randomBytes(32).toString('base64url')})).status,403);
 assert.equal((await f.complete(device,binding,{cookie:''})).status,403);
 const original={...f.principal};f.primary={...original,email:'different_'+randomBytes(8).toString('hex')+'@example.invalid'};
 assert.equal((await f.complete(device,binding,{cookie})).status,403);
 f.primary=original;assert.equal((await f.complete(device,binding,{cookie})).status,200);
});

for(const realm of ['manage','admin'])test(`${realm}: explicit revocation needs a fresh proof, expires, and cannot be bypassed by primary sign-in`,async t=>{
 const f=await fixture(t,realm),device=makeKey();
 const enrolled=await f.complete(device,await f.start(device));assert.equal(enrolled.status,200);
 const expiry=await f.start(device,'revoke');
 await f.db.prepare('UPDATE site_pqc_challenges SET expires_at = ? WHERE id = ?').bind(f.now,expiry.challengeId).run();
 assert.equal((await f.complete(device,expiry)).status,403);
 assert.equal((await f.call('/status')).value.authenticated,true);
 const revoke=await f.start(device,'revoke'),done=await f.complete(device,revoke);
 assert.equal(done.status,200);assert.equal(done.value.revoked,true);
 assert.equal((await f.call('/status')).value.authenticated,false);
 assert.equal((await f.complete(device,revoke)).status,403);
 const primary={...f.principal};delete primary.pqcId;f.primary=primary;
 const replacement=makeKey();assert.equal((await f.call('/start',{mode:'enroll',keyId:replacement.keyId,publicKey:replacement.publicKey})).status,403);
 const recovered=await f.complete(replacement,await f.start(replacement,'recover',{recoveryCode:enrolled.value.recoveryCode}));
 assert.equal(recovered.status,200);assert.equal((await f.call('/status')).value.authenticated,true);
 assert.equal((await f.call('/start',{mode:'recover',keyId:device.keyId,publicKey:device.publicKey,recoveryCode:enrolled.value.recoveryCode})).status,403);
});


test('regular Admin and Manage sign-in enrolls a new browser without recovery or revoking existing devices',async t=>{
 for(const realm of ['manage','admin'])await t.test(realm,async t=>{
  const f=await fixture(t,realm);delete f.env.SITE_REQUIRE_TRUSTED_DEVICE;
  const runner=makeKey();await f.complete(runner,await f.start(runner));
  const primary={...f.principal};delete primary.pqcId;f.primary=primary;f.session=randomBytes(32).toString('base64url');
  assert.equal((await f.call('/status')).value.recoveryRequired,false);
  const browser=makeKey(),enrolled=await f.complete(browser,await f.start(browser));
  assert.equal(enrolled.status,200);assert.equal(enrolled.value.recoveryCode,undefined);
  assert.equal((await f.call('/status')).value.devices.length,2);
  f.primary=primary;assert.equal((await f.complete(runner,await f.start(runner,'login'))).status,200);
 });
});

test('trusted runner approves one browser with PQ proof without recovery or revoking itself',async t=>{
 const f=await fixture(t,'admin'),runner=makeKey(),browser=makeKey();
 await f.complete(runner,await f.start(runner));
 const binding=await f.start(runner,'approve-device',{targetKeyId:browser.keyId,targetPublicKey:browser.publicKey});
 assert.equal(binding.targetPublicKey,browser.publicKey);
 const approved=await f.complete(runner,binding);assert.equal(approved.status,200);
 const primary={...f.principal};delete primary.pqcId;f.primary=primary;f.session=randomBytes(32).toString('base64url');
 const forged=makeKey();assert.equal((await f.call('/start',{mode:'enroll',keyId:forged.keyId,publicKey:forged.publicKey,approvalToken:approved.value.approvalToken})).status,403);
 const enrollment=await f.start(browser,'enroll',{approvalToken:approved.value.approvalToken});
 assert.equal((await f.complete(browser,enrollment)).status,200);
 assert.equal((await f.call('/status')).value.devices.length,2);
 f.primary=primary;assert.equal((await f.call('/start',{mode:'enroll',keyId:browser.keyId,publicKey:browser.publicKey,approvalToken:approved.value.approvalToken})).status,403);
 assert.equal((await f.complete(runner,await f.start(runner,'login'))).status,200);
});
