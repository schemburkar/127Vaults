import {receivePrivileged} from '../../server/src/privileged-channel.mjs';
import {pqcPublicKey,signPqcSignature} from '../../../packages/sync/src/pqc.mjs';
import {LocalD1} from './fixtures/local-d1.mjs';
import {readFile} from 'node:fs/promises';
import {encryptionKey,limiterKey,seal,hash} from '../cloudflare/crypto.mjs';
import {createOperatorSession} from '../src/operator-session.mjs';
import {TrialStore} from '../cloudflare/store.mjs';
import {sitePqcAccount} from '../cloudflare/site-pqc.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { handleCloudAdmin } from '../cloudflare/cloud-admin.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const db=new LocalD1();
for(const file of ['0001_trials.sql','0008_operator_sessions.sql','0009_site_pqc.sql'])db.database.exec(await readFile(new URL('../cloudflare/migrations/'+file,import.meta.url),'utf8'));
const env = { DB:db,INTAKE_KEY:randomBytes(32).toString('hex'),OPERATOR_TOKEN:randomBytes(32).toString('base64url'),
  ADMIN_ORIGIN: 'https://admin.example.test', CLOUD_ADMIN_ACCESS_ISSUER: 'https://test.cloudflareaccess.com',
  CLOUD_ADMIN_ACCESS_AUDIENCE: 'a'.repeat(64), CLOUD_ADMIN_OPERATORS: 'owner@example.test',
  CLOUD_MANAGEMENT_ORIGIN: 'https://internal.example.test', CLOUD_MANAGEMENT_TOKEN: 'b'.repeat(64),
  CLOUD_MANAGEMENT_ACCESS_ID: 'test.access', CLOUD_MANAGEMENT_ACCESS_SECRET: 'fixture'
};
const store=new TrialStore(db,null,null,()=>Date.now(),await limiterKey(env.INTAKE_KEY));
const operator=(await createOperatorSession(env.OPERATOR_TOKEN,Date.now(),store.operatorSessions())).split(';')[0];
const sessionKey=await encryptionKey(env.INTAKE_KEY,'admin-site-pqc-session');
const workspaceId=randomBytes(32).toString('hex'),workspaceAccount=await sitePqcAccount(store,'admin',env.ADMIN_ORIGIN,'operator');
await db.prepare('INSERT INTO site_pqc_keys (id,account,payload,created_at) VALUES (?,?,?,?)').bind(workspaceId,workspaceAccount,'dedicated-authenticated-cookie-fixture',Date.now()).run();
const workspaceCookie='__Host-127v-admin-pqc='+encodeURIComponent(await seal({subject:'operator',pqcId:workspaceId,session:await hash(operator.split('=').slice(1).join('=')),expiresAt:Date.now()+60000},sessionKey,'admin-workspace-pqc-session:'+env.ADMIN_ORIGIN));
const pqcId=randomBytes(32).toString('hex'),account=await sitePqcAccount(store,'admin',env.ADMIN_ORIGIN,'named-operator');
await db.prepare('INSERT INTO site_pqc_keys (id,account,payload,created_at) VALUES (?,?,?,?)').bind(pqcId,account,'fixture-public-pin',Date.now()).run();
const pqCookie='__Host-127v-cloud-pqc='+encodeURIComponent(await seal({subject:'named-operator',pqcId,session:await hash(operator.split('=').slice(1).join('=')),expiresAt:Date.now()+60000},sessionKey,'admin-pqc-session:'+env.ADMIN_ORIGIN));
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function assertion(claims = {}) {
  const header = encode({ alg: 'RS256', kid: 'test' });
  const payload = encode({ aud: [env.CLOUD_ADMIN_ACCESS_AUDIENCE], iss: env.CLOUD_ADMIN_ACCESS_ISSUER,
    email: 'owner@example.test', sub: 'named-operator', type: 'app', custom: { amr: ['mfa'] },
    exp: Math.floor(Date.now() / 1000) + 60, ...claims });
  const message = `${header}.${payload}`;
  return `${message}.${sign('sha256', Buffer.from(message), privateKey).toString('base64url')}`;
}
function request(token, origin = env.ADMIN_ORIGIN) {
  return new Request(`${env.ADMIN_ORIGIN}/cloud-tenants/api/list`, {
    method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', Origin: origin,
      Cookie:operator+'; '+workspaceCookie+'; '+pqCookie, Authorization: 'Bearer legacy-operator-key', 'X-127V-Operator': 'spoofed',
      ...(token ? { 'Cf-Access-Jwt-Assertion': token } : {}) }
  });
}

test('Cloud admin uses the signed named identity and keeps its service credentials upstream', async () => {
  const response = await handleCloudAdmin(request(assertion()), env, async (url, options) => {
    if (url.endsWith('/certs')) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] });
    assert.equal(url, `${env.CLOUD_MANAGEMENT_ORIGIN}/internal/cloud/v1/list`);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers['X-127V-Operator'], undefined);
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.headers['CF-Access-Client-Id'], env.CLOUD_MANAGEMENT_ACCESS_ID);
    assert.equal(options.headers.Origin, undefined);
    const channel=await receivePrivileged({source:options.body,secret:env.CLOUD_MANAGEMENT_TOKEN,service:'management',path:'/internal/cloud/v1/list',reserve:async()=>true});
    assert.equal(channel.actor,'named-operator');assert.deepEqual(channel.value,{});
    return channel.respond(200,[]);
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), []);
});

test('Cloud admin rejects legacy credentials, missing MFA, other audiences, expired sessions and forged signatures', async () => {
  const valid = assertion();
  const forged = valid.slice(0, valid.lastIndexOf('.') + 1) + 'abcd';
  for (const token of [null, assertion({ custom: { amr: ['pwd'] } }), assertion({ aud: ['other'] }),
    assertion({ exp: 0 }), assertion({ email: 'other@example.test' }), forged]) {
    const response = await handleCloudAdmin(request(token), env, async url => {
      assert.equal(url, `${env.CLOUD_ADMIN_ACCESS_ISSUER}/cdn-cgi/access/certs`);
      return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] });
    });
    assert.equal(response.status, 403);
  }
  assert.equal((await handleCloudAdmin(request(valid, 'https://foreign.example.test'), env)).status, 403);
});

test('Cloud admin rejects an upstream redirect without forwarding credentials', async () => {
  const response = await handleCloudAdmin(request(assertion()), env, async (url, options) => {
    assert.equal(options.redirect, 'manual');
    if (url.endsWith('/certs')) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] });
    return Response.redirect('https://unexpected.example.test/', 307);
  });
  assert.equal(response.status, 503);
});

test('Cloud admin refuses Access-only authority, missing PQ proof and replay under a new operator session',async()=>{
 const fetchImpl=async()=>Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'test'}]});
 const signed=assertion();
 for(const cookie of ['',operator]){
  const original=request(signed),headers=new Headers(original.headers);headers.set('cookie',cookie);
  const response=await handleCloudAdmin(new Request(original.url,{method:'POST',headers,body:'{}'}),env,fetchImpl);
  assert.equal(response.status,cookie?403:401);
 }
 const other=(await createOperatorSession(env.OPERATOR_TOKEN,Date.now(),store.operatorSessions())).split(';')[0];
 const original=request(signed),headers=new Headers(original.headers);headers.set('cookie',other+'; '+pqCookie);
 assert.equal((await handleCloudAdmin(new Request(original.url,{method:'POST',headers,body:'{}'}),env,fetchImpl)).status,403);
});

test('actual Cloud Admin PQ endpoints issue an operator-session-bound credential before command forwarding',async()=>{
 const publicKeyObject=publicKey;
 const token=assertion({sub:'fresh-fixture-operator'}),device=generateKeyPairSync('ml-dsa-65');
 const devicePublicKey=pqcPublicKey(device.privateKey).toString('base64url'),keyId=randomBytes(32).toString('base64url');
 let cookie=operator+'; '+workspaceCookie;const calls=[];
 const fetchImpl=async(url,options)=>{if(url.endsWith('/certs'))return Response.json({keys:[{...publicKeyFixture(),kid:'test'}]});calls.push(url);const channel=await receivePrivileged({source:options.body,secret:env.CLOUD_MANAGEMENT_TOKEN,service:'management',path:'/internal/cloud/v1/list',reserve:async()=>true});return channel.respond(200,[])};
 function publicKeyFixture(){return publicKeyObject.export({format:'jwk'});}
 const invoke=(path,input)=>handleCloudAdmin(new Request(env.ADMIN_ORIGIN+'/cloud-tenants/api/'+path,{method:input===undefined?'GET':'POST',headers:{Origin:env.ADMIN_ORIGIN,'Content-Type':'application/json',Cookie:cookie,'Cf-Access-Jwt-Assertion':token},...(input===undefined?{}:{body:JSON.stringify(input)})}),env,fetchImpl);
 const status=await invoke('pqc/status');assert.equal((await status.json()).authenticated,false);
 assert.equal((await invoke('list',{})).status,403);assert.equal(calls.length,0);
 const start=await invoke('pqc/start',{mode:'enroll',keyId,publicKey:devicePublicKey}),binding=await start.json();assert.equal(start.status,200);
 cookie+='; '+start.headers.get('set-cookie').split(';')[0];
 const message=Buffer.from(JSON.stringify(binding,Object.keys(binding).sort()));
 const complete=await invoke('pqc/complete',{challengeId:binding.challengeId,signature:signPqcSignature(device.privateKey,8,message).toString('base64url')});
 assert.equal(complete.status,200,await complete.clone().text());cookie=operator+'; '+workspaceCookie+'; '+complete.headers.get('set-cookie').split(';')[0];
 assert.equal((await invoke('list',{})).status,200);assert.equal(calls.length,1);
});
