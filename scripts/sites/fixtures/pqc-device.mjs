// Synthetic browser device driver for complete local sign-in round trips.
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,createHash} from 'node:crypto';
import {pqcPublicKey,signPqcSignature} from '../../../packages/sync/src/pqc.mjs';
export async function protectFixtureSession(local,response,devices=new Map()){
 if(!response.ok)return response;
 const primary=response.headers.get('set-cookie')?.split(';')[0];if(!primary)return response;
 const call=(path,value,cookie=primary)=>local.request('customer','/api/customer/pqc/'+path,{method:value===undefined?'GET':'POST',headers:{Origin:local.origins.customer,'Content-Type':'application/json',Cookie:cookie},...(value===undefined?{}:{body:JSON.stringify(value)})});
 const status=await call('status');assert.equal(status.status,200);const state=await status.json();if(!state.required||state.authenticated)return response;
 let device=devices.get(state.account);if(!device){const key=generateKeyPairSync('ml-dsa-65');device={key,keyId:randomBytes(32).toString('base64url'),publicKey:pqcPublicKey(key.privateKey).toString('base64url')};devices.set(state.account,device);}
 const id=createHash('sha256').update(state.account+':'+device.keyId).digest('hex'),mode=state.devices.includes(id)?'login':'enroll';
 const start=await call('start',{mode,keyId:device.keyId,publicKey:device.publicKey});assert.equal(start.status,200,await start.clone().text());const binding=await start.json();
 assert.equal(binding.origin,local.origins.customer);assert.equal(binding.publicKey,device.publicKey);assert.equal(binding.account,state.account);
 const message=Buffer.from(JSON.stringify(binding,Object.keys(binding).sort()));
 const complete=await call('complete',{challengeId:binding.challengeId,signature:signPqcSignature(device.key.privateKey,mode==='login'?1:8,message).toString('base64url')},primary+'; '+start.headers.get('set-cookie').split(';')[0]);
 assert.equal(complete.status,200,await complete.clone().text());
 const headers=new Headers(response.headers);headers.set('set-cookie',complete.headers.get('set-cookie'));
 return new Response(await response.text(),{status:response.status,headers});
}
