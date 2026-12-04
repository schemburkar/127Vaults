import {operatorSessionIssuedAt} from '../src/operator-session.mjs';
import {encryptionKey,limiterKey,seal,unseal,hash} from './crypto.mjs';
import {TrialStore} from './store.mjs';
import {rawBody} from './dodo.mjs';
import {handleSitePqc,sitePqcState} from './site-pqc.mjs';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const commands = new Set(['list', 'provision', 'issue-setup', 'activate', 'suspend', 'resume', 'set-seats']);
const tokenPart = /^[A-Za-z0-9_-]+$/;
const decode = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
const reply = (status, value, extra={}) => Response.json(value, { status, headers: { ...extra, 'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' } });

async function verifyOperator(request, env, fetchImpl) {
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

const pqCookie='__Host-127v-cloud-pqc';
const cookieValue=(request,name)=>(request.headers.get('cookie')||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='))?.slice(name.length+1);
export async function handleCloudAdmin(request,env,fetchImpl=fetch){
 const url=new URL(request.url),command=/^\/cloud-tenants\/api\/([a-z-]+)$/.exec(url.pathname)?.[1],pqcRoute=/^\/cloud-tenants\/api\/pqc\/(status|start|complete)$/.test(url.pathname);
 if((!commands.has(command)&&!pqcRoute)||url.origin!==env.ADMIN_ORIGIN)return reply(404,{error:'not_found'});
 if(request.method!=='POST'&&!(pqcRoute&&url.pathname.endsWith('/status')&&request.method==='GET'))return reply(405,{error:'method_not_allowed'});
 if(request.method==='POST'&&(request.headers.get('origin')!==url.origin||request.headers.get('content-type')!=='application/json'))return reply(403,{error:'forbidden'});
 if(!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.CLOUD_ADMIN_ACCESS_ISSUER||'')||!/^[a-f0-9]{64}$/.test(env.CLOUD_ADMIN_ACCESS_AUDIENCE||'')||!env.CLOUD_ADMIN_OPERATORS||!/^https:\/\/[a-z0-9.-]+$/.test(env.CLOUD_MANAGEMENT_ORIGIN||'')||!/^[a-f0-9]{64}$/.test(env.CLOUD_MANAGEMENT_TOKEN||'')||!env.CLOUD_MANAGEMENT_ACCESS_ID||!env.CLOUD_MANAGEMENT_ACCESS_SECRET||!env.DB||!/^[a-f0-9]{64}$/.test(env.INTAKE_KEY||'')||!/^[A-Za-z0-9_-]{43,128}$/.test(env.OPERATOR_TOKEN||''))return reply(503,{error:'cloud_unavailable'});
 const claims=await verifyOperator(request,env,fetchImpl).catch(()=>null);
 if(!claims)return reply(403,{error:'cloud_operator_required'});
 try{
  const now=Date.now(),key=await encryptionKey(env.INTAKE_KEY,'admin-site-pqc-session'),store=new TrialStore(env.DB,null,null,()=>now,await limiterKey(env.INTAKE_KEY));
  const operatorCookie=request.headers.get('cookie');
  const authenticatedAt=await operatorSessionIssuedAt(operatorCookie,env.OPERATOR_TOKEN,now,store.operatorSessions());
  if(authenticatedAt===null)return reply(401,{error:'operator_sign_in_required'});
  let principal={kind:'admin',subject:claims.sub,authenticatedAt};
  const value=cookieValue(request,pqCookie);
  if(value&&value.length<2048){
   try{const saved=await unseal(decodeURIComponent(value),key,'admin-pqc-session:'+url.origin);if(saved.subject===claims.sub&&saved.session===await hash(cookieValue(request,'__Host-127v-operator')||'')&&saved.expiresAt>now&&saved.expiresAt<=now+3600000)principal={...principal,pqcId:saved.pqcId};}catch{}
  }
  if(!await store.allow('cloud-admin-request',claims.sub,120,3600000))return reply(429,{error:'rate_limited'});
  const protectionEnv={...env,CLOUD_ADMIN_PQC_AUTH:'1'};
  if(pqcRoute)return await handleSitePqc(request,protectionEnv,store,now,{realm:'admin',origin:url.origin,principal,key,sessionToken:cookieValue(request,'__Host-127v-operator'),json:reply,
   createSession:async value=>pqCookie+'='+encodeURIComponent(await seal({subject:claims.sub,pqcId:value.pqcId,session:await hash(cookieValue(request,'__Host-127v-operator')||''),expiresAt:authenticatedAt+3600000},key,'admin-pqc-session:'+url.origin))+'; Path=/; Max-Age='+Math.max(1,Math.floor((authenticatedAt+3600000-now)/1000))+'; Secure; HttpOnly; SameSite=Strict'});
  const state=await sitePqcState(protectionEnv,store,'admin',url.origin,principal,key);
  if(!state.authenticated)return reply(403,{error:'pqc_device_required'});
  const body=await rawBody(request,16384);
  const upstream=await fetchImpl(env.CLOUD_MANAGEMENT_ORIGIN+'/internal/cloud/v1/'+command,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(12000),body,
   headers:{'Content-Type':'application/json',Authorization:'Bearer '+env.CLOUD_MANAGEMENT_TOKEN,'X-127V-Operator':claims.sub,'CF-Access-Client-Id':env.CLOUD_MANAGEMENT_ACCESS_ID,'CF-Access-Client-Secret':env.CLOUD_MANAGEMENT_ACCESS_SECRET}});
  if(![200,400,409,413,415].includes(upstream.status))return reply(503,{error:'cloud_unavailable'});
  return reply(upstream.status,JSON.parse(await rawBody(upstream,262144)));
 }catch(error){return reply([400,401,403,409,413,429].includes(error.status)?error.status:503,{error:error.status?error.code||'invalid_request':'cloud_unavailable'});}
}
