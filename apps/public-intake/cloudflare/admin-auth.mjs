import {operatorSessionIssuedAt} from '../src/operator-session.mjs';
import {encryptionKey,seal,unseal,hash} from './crypto.mjs';
import {rawBody,reject} from './dodo.mjs';
import {handleSitePqc,sitePqcState} from './site-pqc.mjs';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const tokenPart = /^[A-Za-z0-9_-]+$/;
const decode = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));

export async function verifyOperator(request, env, fetchImpl) {
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token || token.length > 8192) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every(part => tokenPart.test(part))) return null;
  const [headerPart, claimsPart, signaturePart] = parts;
  const header = JSON.parse(decoder.decode(decode(headerPart)));
  const claims = JSON.parse(decoder.decode(decode(claimsPart)));
  const now = Math.floor(Date.now() / 1000);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || claims.iss !== env.CLOUD_ADMIN_ACCESS_ISSUER ||
      !Array.isArray(claims.aud) || !claims.aud.includes(env.CLOUD_ADMIN_ACCESS_AUDIENCE) || claims.type !== 'app' ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= now ||
      (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now)) ||
      !Array.isArray(claims.custom?.amr) || !claims.custom.amr.includes('mfa') || typeof claims.email !== 'string' ||
      !env.CLOUD_ADMIN_OPERATORS.split(',').includes(claims.email.toLowerCase()) ||
      !/^[A-Za-z0-9][A-Za-z0-9_:@.-]{0,127}$/.test(claims.sub ?? '') || typeof claims.sub !== 'string') return null;

  const response = await fetchImpl(`${env.CLOUD_ADMIN_ACCESS_ISSUER}/cdn-cgi/access/certs`, {
    redirect: 'manual', signal: AbortSignal.timeout(5000), cf: { cacheEverything: true, cacheTtl: 60 }
  });
  if (!response.ok) return null;
  const { keys } = JSON.parse(await rawBody(response,65536));
  if(!Array.isArray(keys)||keys.length>32)return null;
  const jwk = keys.find(key => key.kid === header.kid && key.kty === 'RSA');
  if (!jwk) return null;
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
  return await crypto.subtle.verify(algorithm, key, decode(signaturePart), encoder.encode(`${headerPart}.${claimsPart}`)) ? claims : null;
}


export const adminCookie=(request,name)=>(request.headers.get('cookie')||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='))?.slice(name.length+1);
export async function adminPqcContext(request,env,store,now,{requireAccess=false,fetchImpl=fetch}={}){
 const origin=new URL(request.url).origin;
 const cookieName=requireAccess?'__Host-127v-cloud-pqc':'__Host-127v-admin-pqc';
 const aad=(requireAccess?'admin-pqc-session:':'admin-workspace-pqc-session:')+origin;
 let subject='operator';
 if(requireAccess){
  if(!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.CLOUD_ADMIN_ACCESS_ISSUER||'')||!/^[a-f0-9]{64}$/.test(env.CLOUD_ADMIN_ACCESS_AUDIENCE||'')||!env.CLOUD_ADMIN_OPERATORS)reject(503,'cloud_unavailable');
  const claims=await verifyOperator(request,env,fetchImpl).catch(()=>null);if(!claims)reject(403,'cloud_operator_required');subject=claims.sub;
 }
 const sessionToken=adminCookie(request,'__Host-127v-operator');
 const authenticatedAt=await operatorSessionIssuedAt(request.headers.get('cookie'),env.OPERATOR_TOKEN,now,store.operatorSessions());
 if(authenticatedAt===null)reject(401,'operator_sign_in_required');
 const key=await encryptionKey(env.INTAKE_KEY,'admin-site-pqc-session');let principal={kind:'admin',subject,authenticatedAt};
 const value=adminCookie(request,cookieName);
 if(value&&value.length<2048){try{
  const saved=await unseal(decodeURIComponent(value),key,aad);
  if(saved.subject===subject&&saved.session===await hash(sessionToken||'')&&saved.expiresAt>now&&saved.expiresAt<=now+3600000)principal={...principal,pqcId:saved.pqcId};
 }catch{}}
 const createSession=async value=>cookieName+'='+encodeURIComponent(await seal({subject,pqcId:value.pqcId,session:await hash(sessionToken||''),expiresAt:authenticatedAt+3600000},key,aad))+'; Path=/; Max-Age='+Math.max(1,Math.floor((authenticatedAt+3600000-now)/1000))+'; Secure; HttpOnly; SameSite=Strict';
 return {realm:'admin',origin,principal,key,sessionToken,createSession};
}
export async function requireAdminPqc(request,env,store,now,{base='/api/access-admin/pqc',json,...options}={}){
 env={...env,SITE_CLASSICAL_DEVICE_AUTH:'0'};
 const context=await adminPqcContext(request,env,store,now,options);
 if(new URL(request.url).pathname.startsWith(base+'/'))return handleSitePqc(request,env,store,now,{...context,base,json});
 const state=await sitePqcState(env,store,'admin',context.origin,context.principal,context.key);
 // Admin never accepts a primary operator credential alone, even in compatibility mode.
 if(!state.authenticated)reject(403,'pqc_device_required');
 return context;
}
