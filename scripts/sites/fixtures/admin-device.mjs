// Synthetic operator driver: complete the production primary + PQ ceremonies.
// Never enable a compatibility flag or inject trusted database rows.
import assert from 'node:assert/strict';
import { provisionAdminDevice } from '../../ops/admin-session.mjs';

// Only used with a disposable createLocalSites instance. Its in-process
// request adapter addresses Miniflare, never a live host.
export function enrollLocalAdminFixture(local, secretsDirectory = local.directory) {
 return provisionAdminDevice({ origin: local.origins.admin, secretsDirectory }, local.operatorToken, 'enroll', {
  fetchImpl: (url, options) => local.request('admin', new URL(url).pathname, options),
 });
}
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {pqcPublicKey,signPqcSignature} from '../../../packages/sync/src/pqc.mjs';
export function adminDeviceDriver({request,origin,operatorToken,headers:extra={},devices=new Map(),initialCookie=''} ){
 let cookie=initialCookie,device;
 const merge=response=>{const value=response.headers.get('set-cookie')?.split(';')[0];if(value){const name=value.split('=')[0];cookie=cookie.split('; ').filter(v=>v&&!v.startsWith(name+'=')).concat(value).join('; ');}return response;};
 const call=(path,input)=>request(path,{method:input===undefined?'GET':'POST',headers:{...extra,Origin:origin,'Content-Type':'application/json',Cookie:cookie},...(input===undefined?{}:{body:JSON.stringify(input)})});
 async function authenticate(){
  if(!cookie){const response=await request('/api/access-admin/session',{method:'POST',headers:{...extra,Origin:origin,'Content-Type':'application/json',Authorization:'Bearer '+operatorToken},body:'{}'});assert.equal(response.status,200,await response.clone().text());merge(response);}
  const response=await call('/api/access-admin/pqc/status');assert.equal(response.status,200,await response.clone().text());const state=await response.json();if(state.authenticated)return;
  device=devices.get(state.account);
  device??=(()=>{const key=generateKeyPairSync('ml-dsa-65');return{key,keyId:randomBytes(32).toString('base64url'),publicKey:pqcPublicKey(key.privateKey).toString('base64url')};})();
  devices.set(state.account,device);
  const start=await call('/api/access-admin/pqc/start',{mode:state.registered?'login':'enroll',keyId:device.keyId,publicKey:device.publicKey});assert.equal(start.status,200,await start.clone().text());merge(start);const binding=await start.json();
  const proof=signPqcSignature(device.key.privateKey,state.registered?1:8,Buffer.from(JSON.stringify(binding,Object.keys(binding).sort()))).toString('base64url');
  const complete=await call('/api/access-admin/pqc/complete',{challengeId:binding.challengeId,signature:proof});assert.equal(complete.status,200,await complete.clone().text());merge(complete);
 }
 return {authenticate,get cookie(){return cookie;},async fetch(path,init={}){await authenticate();const headers=new Headers(init.headers);headers.delete('authorization');headers.set('cookie',cookie);for(const [k,v]of Object.entries(extra))headers.set(k,v);return request(path,{...init,headers});}};
}
