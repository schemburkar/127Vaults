// Release-tool tests exercise the real operator/PQ ceremonies before supplying
// their deliberately controlled catalogue/download responses.
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {provisionAdminDevice} from '../../../../scripts/ops/admin-session.mjs';
import {LocalD1} from './local-d1.mjs';
import {handleRequest} from '../../cloudflare/worker.mjs';
export async function adminVerificationFixture(t,{origin,secretsDirectory},operatorToken,fallback){
 const db=new LocalD1();t.after(()=>db.close());
 for(const name of ['0001_trials.sql','0008_operator_sessions.sql','0009_site_pqc.sql'])db.database.exec(await readFile(new URL('../../cloudflare/migrations/'+name,import.meta.url),'utf8'));
 const env={PUBLIC_INTAKE_ORIGIN:origin,ADMIN_ORIGIN:origin,OPERATOR_TOKEN:operatorToken,INTAKE_KEY:randomBytes(32).toString('hex'),TRIAL_ISSUER_KEY_ID:'trial',DB:db,ARTIFACTS:{}};
 const fetchImpl=(url,options={})=>/^\/api\/access-admin\/(?:session|pqc\/(?:status|start|complete))$/.test(new URL(url).pathname)?handleRequest(new Request(url,options),env):fallback(url,options);
 await provisionAdminDevice({origin,secretsDirectory},operatorToken,'enroll',{fetchImpl});
 return (url,options={})=>{
  if(new URL(url).pathname==='/api/access-admin/pqc/start'&&JSON.parse(options.body).mode!=='login') throw Error('Release verification attempted to change device enrollment');
  return fetchImpl(url,options);
 };
}
