// Authenticated application encryption for the two owned portal/backend legs.
// Each leg has an independently provisioned random 256-bit secret. No secret is
// transmitted, no classical key delivery is negotiated, and no plaintext retry
// is permitted. HTTPS/Access remain additional controls.
import {encryptionKey,seal,unseal,base64url,from64} from './shared-aead.mjs';
const type='application/vnd.127vaults.privileged+json';
const services=new Set(['management','customer-directory']);
const pathPattern=/^\/internal\/cloud\/v1\/[a-z-]{1,32}$/;
const maximum=524288;
const shape=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.slice().sort().join(',');
function context(service,path,direction){
 if(!services.has(service)||!pathPattern.test(path))throw Error('Invalid privileged channel');
 return `127Vaults/privileged-channel/v1/${service}/${direction}:${path}`;
}
async function open(source,key,aad){
 if(typeof source!=='string'||source.length>maximum)throw Error('Invalid protected envelope size');
 const value=JSON.parse(source);
 if(!shape(value,['version','nonce','ciphertext'])||value.version!==1||typeof value.nonce!=='string'||!/^[-A-Za-z0-9_]{16}$/.test(value.nonce)||typeof value.ciphertext!=='string'||!/^[-A-Za-z0-9_]+$/.test(value.ciphertext)||value.ciphertext.length<22)throw Error('Invalid protected envelope');
 if(base64url(from64(value.ciphertext))!==value.ciphertext)throw Error('Invalid protected ciphertext encoding');
 if(from64(value.nonce).length!==12)throw Error('Invalid protected nonce');
 return unseal(source,key,aad);
}
export async function readProtectedBody(response){
 if(response.headers.get('content-type')!==type)throw Error('Protected backend required');
 const reader=response.body?.getReader();if(!reader)throw Error('Protected backend body required');
 const chunks=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>maximum){await reader.cancel();throw Error('Protected backend response too large');}chunks.push(value);}}finally{reader.releaseLock();}
 const all=new Uint8Array(size);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.length;}
 return new TextDecoder('utf-8',{fatal:true}).decode(all);
}
export async function privilegedFetch({origin,path,secret,service,actor='',value,headers={},fetchImpl=fetch,now=Date.now()}){
 const url=new URL(origin);if(url.protocol!=='https:'||url.origin!==origin)throw Error('Invalid protected backend origin');
 if(typeof actor!=='string'||actor.length>128||JSON.stringify(value).length>16384)throw Error('Invalid protected backend request');
 const requestId=base64url(crypto.getRandomValues(new Uint8Array(32))),expiresAt=now+30000;
 const aad=context(service,path,'request'),key=await encryptionKey(secret,aad);
 const body=await seal({version:1,requestId,issuedAt:now,expiresAt,service,path,actor,value},key,aad);
 const response=await fetchImpl(origin+path,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(12000),headers:{...headers,'Content-Type':type},body});
 if(response.status!==200)throw Error('Protected backend unavailable');
 const replyAad=context(service,path,'response');
 const result=await open(await readProtectedBody(response),await encryptionKey(secret,replyAad),replyAad);
 if(!shape(result,['version','requestId','service','path','status','value'])||result.version!==1||result.requestId!==requestId||result.service!==service||result.path!==path||!Number.isSafeInteger(result.status)||result.status<200||result.status>599||Date.now()>expiresAt)throw Error('Invalid protected backend response');
 return {status:result.status,value:result.value};
}
export async function receivePrivileged({source,secret,service,path,reserve,now=Date.now()}){
 const aad=context(service,path,'request'),data=await open(source,await encryptionKey(secret,aad),aad);
 if(!shape(data,['version','requestId','issuedAt','expiresAt','service','path','actor','value'])||data.version!==1||data.service!==service||data.path!==path||!/^[-A-Za-z0-9_]{43}$/.test(data.requestId||'')||!Number.isSafeInteger(data.issuedAt)||!Number.isSafeInteger(data.expiresAt)||data.expiresAt!==data.issuedAt+30000||data.issuedAt>now+5000||data.expiresAt<=now||typeof data.actor!=='string'||data.actor.length>128||JSON.stringify(data.value).length>16384)throw Error('Invalid protected backend request');
 if(!await reserve(service,data.requestId,data.expiresAt,data.issuedAt))throw Error('Protected backend request replayed');
 const respond=async(status,value)=>{
  if(JSON.stringify(value).length>262144)throw Error('Protected backend response too large');
  const replyAad=context(service,path,'response');
  return new Response(await seal({version:1,requestId:data.requestId,service,path,status,value},await encryptionKey(secret,replyAad),replyAad),{status:200,headers:{'Content-Type':type,'Cache-Control':'no-store'}});
 };
 return {actor:data.actor,value:data.value,respond};
}
export const privilegedContentType=type;
