import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,generateKeyPairSync} from 'node:crypto';
import {pqcPublicKey} from '../../../packages/sync/src/pqc.mjs';
import {createLocalSites} from '../../../scripts/sites/local.mjs';
import {adminDeviceDriver} from '../../../scripts/sites/fixtures/admin-device.mjs';

test('all Admin route families require a live session-bound PQ device; operator secrets cannot bypass it',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'127v-admin-gate-'));
 const local=await createLocalSites({directory,portalBindings:{admin:{SITE_CLASSICAL_DEVICE_AUTH:'1',SITE_REQUIRE_TRUSTED_DEVICE:'1'}}});
 t.after(async()=>{await local.close();await rm(directory,{recursive:true,force:true});});
 const origin=local.origins.admin;
 const call=(path,input,cookie='',token)=>local.request('admin','/api/access-admin/'+path,{method:input===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...(token?{Authorization:'Bearer '+token}:{})},...(input===undefined?{}:{body:JSON.stringify(input)})});
 const login=await call('session',{},'',local.operatorToken);assert.equal(login.status,200);const primary=login.headers.get('set-cookie').split(';')[0];
 const routes=[['requests'],['releases'],['readiness'],['customer-mail'],['email-status'],['billing/plans'],['billing/coupons'],['billing/coupons',{}],...['approve','approve-development','extend','rotate','update-release','archive','send-invitation','close','replace','retire-installation','erase'].map(action=>['requests/'+'a'.repeat(64)+'/'+action,{}])];
 for(const[path,input]of routes){
  assert.equal((await call(path,input,'',local.operatorToken)).status,401,path+' bearer');
  const denied=await call(path,input,primary);assert.equal(denied.status,403,path);assert.equal((await denied.json()).error,'pqc_device_required');
 }
 const driver=adminDeviceDriver({origin,operatorToken:local.operatorToken,request:(path,init)=>local.request('admin',path,init)});await driver.authenticate();
 const read=await driver.fetch('/api/access-admin/requests');assert.equal(read.status,200);assert.deepEqual((await read.json()).requests,[]);
 assert.equal((await driver.fetch('/api/access-admin/releases')).status,200);
 // A PQ cookie cannot be transferred to a new primary operator session.
 const proofCookie=driver.cookie.split('; ').find(v=>v.startsWith('__Host-127v-admin-pqc='));
 assert.equal((await call('requests',undefined,primary+'; '+proofCookie)).status,403);
 // Revoking the registered key immediately invalidates the still-unexpired cookie.
 await local.database.prepare('UPDATE site_pqc_keys SET revoked_at = ?').bind(Date.now()).run();
 assert.equal((await call('requests',undefined,driver.cookie)).status,403);
 assert.equal((await call('pqc/start',{mode:'enroll',keyId:randomBytes(32).toString('base64url'),publicKey:pqcPublicKey(generateKeyPairSync('ml-dsa-65').privateKey).toString('base64url')},primary)).status,403);
});
