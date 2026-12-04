// Fresh first-owner setup through the public protocol, using an operator-local token.
import assert from 'node:assert/strict';
import {request} from 'node:https';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createPublicKey,sign} from 'node:crypto';
import {registrationActivationBytes} from '../../../apps/server/src/opaque-adapter.mjs';
const b64=value=>Buffer.from(value).toString('base64url');
export async function setupOwner({run,serverEnv,dir,origin,tenant,accountId,deviceId,username,secret,master,key,wasm,core}) {
 const ca=await readFile(join(dir,'installation-ca.pem'));let cookie='',csrf='';
 const call=(path,value)=>new Promise((done,reject)=>{
  const body=value===undefined?null:Buffer.from(JSON.stringify(value));
  const req=request(new URL(path,origin),{ca,agent:false,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',ecdhCurve:'X25519MLKEM768',method:body?'POST':'GET',headers:body?{Origin:origin,Cookie:cookie,'x-127v-csrf':csrf,'Content-Type':'application/json','Content-Length':body.length}:{}},res=>{
   let size=0;const chunks=[];res.on('data',chunk=>{size+=chunk.length;if(size>65536){res.destroy(Error('Setup response too large'));return}chunks.push(chunk)});
   res.on('error',reject);res.on('end',()=>{
    try{assert.equal(res.statusCode,200,'Synthetic owner setup '+path);if(res.headers['set-cookie'])cookie=res.headers['set-cookie'].map(row=>row.split(';')[0]).join('; ');const result=JSON.parse(Buffer.concat(chunks));if(result.csrf)csrf=result.csrf;done(result);}catch(error){reject(error)}
   });
  });req.on('error',reject);req.setTimeout(10000,()=>req.destroy(Error('Owner setup timed out')));req.end(body);
 });
 // CA and expected installation are supplied by our local operator setup, never
 // accepted from whichever HTTPS endpoint answers first.
 assert.equal((await call('/api/v1/server-identity')).installationId,tenant);
 const output=join(dir,'owner-bootstrap-token');
 await run(process.execPath,['apps/server/src/entry.mjs','provision','create-bootstrap-token'],{env:{...serverEnv,VAULTS_BOOTSTRAP_OUTPUT:output},windowsHide:true});
 const token=(await readFile(output,'utf8')).trim();
 await call('/api/v1/ceremony');
 const step=wasm.ExperimentalOpaqueBridge.client_registration_start(secret,Buffer.from(master));
 try {
  const prepared=await call('/api/v1/onboarding/register',{accountId,deviceId,email:'tls@example.invalid',request:b64(step.message()),token});
  const record=Buffer.from(wasm.ExperimentalOpaqueBridge.client_registration_finish(step.state(),secret,Buffer.from(master),Buffer.from(prepared.response,'base64url'),Buffer.from(prepared.binding,'base64url')));
  const template=Buffer.alloc(77);template[0]=1;Buffer.from(tenant.replaceAll('-',''),'hex').copy(template,1);Buffer.from(accountId.replaceAll('-',''),'hex').copy(template,17);template.writeUInt32BE(1,65);template.writeBigUInt64BE(1n,69);
  const root=core.create_root(template,Buffer.from(master),secret),directory=Buffer.from(core.create_empty_directory(root));
  const candidate={accountId,deviceId,username,displayName:'Synthetic key-protection owner',email:'tls@example.invalid',signingPublicKey:b64(createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32)),opaqueUpload:b64(record),wrappedRootDescriptor:b64(root.context()),wrappedRootEnvelope:b64(root.envelope()),privateDirectory:b64(directory),registrationArtifact:prepared.registrationArtifact};
  candidate.activationSignature=b64(sign(null,registrationActivationBytes(candidate,record),key));
  await call('/api/v1/onboarding/register',{token,candidate});
  return {root,directory};
 } finally {step.free();}
}
