import {privilegedFetch} from '../../server/src/privileged-channel.mjs';
import {limiterKey} from './crypto.mjs';
import {TrialStore} from './store.mjs';
import {rawBody} from './dodo.mjs';
import {requireAdminPqc} from './admin-auth.mjs';
const commands = new Set(['list','provision','issue-setup','activate','suspend','resume','set-seats']);
const reply=(status,value,extra={})=>Response.json(value,{status,headers:{...extra,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});
export async function handleCloudAdmin(request,env,fetchImpl=fetch){
 const url=new URL(request.url),command=/^\/cloud-tenants\/api\/([a-z-]+)$/.exec(url.pathname)?.[1],pqcRoute=/^\/cloud-tenants\/api\/pqc\/(status|start|complete)$/.test(url.pathname);
 if((!commands.has(command)&&!pqcRoute)||url.origin!==env.ADMIN_ORIGIN)return reply(404,{error:'not_found'});
 if(request.method!=='POST'&&!(pqcRoute&&url.pathname.endsWith('/status')&&request.method==='GET'))return reply(405,{error:'method_not_allowed'});
 if(request.method==='POST'&&(request.headers.get('origin')!==url.origin||request.headers.get('content-type')!=='application/json'))return reply(403,{error:'forbidden'});
 if(!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.CLOUD_ADMIN_ACCESS_ISSUER||'')||!/^[a-f0-9]{64}$/.test(env.CLOUD_ADMIN_ACCESS_AUDIENCE||'')||!env.CLOUD_ADMIN_OPERATORS||!/^https:\/\/[a-z0-9.-]+$/.test(env.CLOUD_MANAGEMENT_ORIGIN||'')||!/^[a-f0-9]{64}$/.test(env.CLOUD_MANAGEMENT_TOKEN||'')||!env.CLOUD_MANAGEMENT_ACCESS_ID||!env.CLOUD_MANAGEMENT_ACCESS_SECRET||!env.DB||!/^[a-f0-9]{64}$/.test(env.INTAKE_KEY||'')||!/^[A-Za-z0-9_-]{43,128}$/.test(env.OPERATOR_TOKEN||''))return reply(503,{error:'cloud_unavailable'});
 try{
  const now=Date.now(),store=new TrialStore(env.DB,null,null,()=>now,await limiterKey(env.INTAKE_KEY));
  await requireAdminPqc(request,env,store,now,{json:reply});
  const protectedContext=await requireAdminPqc(request,env,store,now,{base:'/cloud-tenants/api/pqc',json:reply,requireAccess:true,fetchImpl});
  if(protectedContext instanceof Response)return protectedContext;
  const claims={sub:protectedContext.principal.subject};
  if(!await store.allow('cloud-admin-request',claims.sub,120,3600000))return reply(429,{error:'rate_limited'});
  const body=await rawBody(request,16384);
  const result=await privilegedFetch({origin:env.CLOUD_MANAGEMENT_ORIGIN,path:'/internal/cloud/v1/'+command,secret:env.CLOUD_MANAGEMENT_TOKEN,service:'management',actor:claims.sub,value:JSON.parse(body),fetchImpl,
   headers:{'CF-Access-Client-Id':env.CLOUD_MANAGEMENT_ACCESS_ID,'CF-Access-Client-Secret':env.CLOUD_MANAGEMENT_ACCESS_SECRET}});
  if(![200,400,409,413,415].includes(result.status))return reply(503,{error:'cloud_unavailable'});
  return reply(result.status,result.value);
 }catch(error){return reply([400,401,403,409,413,429].includes(error.status)?error.status:503,{error:error.status?error.code||(/^[a-z][a-z0-9_]{0,63}$/.test(error.message||'')?error.message:'invalid_request'):'cloud_unavailable'});}
}
