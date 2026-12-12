import {base64url,from64,hash,token,seal,unseal,limitIdentity} from './crypto.mjs';
import {rawBody,reject} from './dodo.mjs';
const encoder=new TextEncoder();
const canonical=value=>encoder.encode(JSON.stringify(value,Object.keys(value).sort()));
const cookieName=realm=>`__Host-127v-${realm}-pqc-challenge`;
const cookie=(realm,value)=>`${cookieName(realm)}=${value}; Path=/; Max-Age=300; Secure; HttpOnly; SameSite=Strict`;
const readCookie=(request,name)=>(request.headers.get('cookie')||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='))?.slice(name.length+1);
export function pqcBytes(value,size){
 if(typeof value!=='string'||value.length!==Math.ceil(size*4/3)||!/^[A-Za-z0-9_-]+$/.test(value))reject(400,'invalid_pqc');
 const bytes=from64(value);if(bytes.length!==size||base64url(bytes)!==value)reject(400,'invalid_pqc');return bytes;
}
export async function verifySitePqc(publicKey,purpose,message,signature){
 try{
  const publicBytes=pqcBytes(publicKey,1952),proof=pqcBytes(signature,3309);
  const prefix=Uint8Array.from([0x30,0x82,0x07,0xb2,0x30,0x0b,0x06,0x09,0x60,0x86,0x48,0x01,0x65,0x03,0x04,0x03,0x12,0x03,0x82,0x07,0xa1,0x00]);
  const spki=new Uint8Array(prefix.length+publicBytes.length);spki.set(prefix);spki.set(publicBytes,prefix.length);
  const label=encoder.encode('127Vaults/ML-DSA-65/signature/1\0'),frame=new Uint8Array(label.length+5+message.length);
  if(!message.length||message.length>65536||![1,8].includes(purpose))return false;
  frame.set(label);frame[label.length]=purpose;new DataView(frame.buffer).setUint32(label.length+1,message.length);frame.set(message,label.length+5);
  const key=await crypto.subtle.importKey('spki',spki,'ML-DSA-65',false,['verify']);
  return await crypto.subtle.verify('ML-DSA-65',key,proof,frame);
 }catch{return false;}
}
export const sitePqcAccount=(store,realm,origin,identity)=>limitIdentity(store.limiterKey,`site-pqc-account:${realm}:${origin}:${identity}`);
export async function sitePqcState(env,store,realm,origin,principal,key){
 if(!principal||realm==='manage'&&principal.kind!=='email')return{required:false,authenticated:false,devices:[]};
 const account=await sitePqcAccount(store,realm,origin,realm==='manage'?principal.email:principal.subject);
 const {results}=await store.db.prepare('SELECT id FROM site_pqc_keys WHERE account = ? AND revoked_at IS NULL ORDER BY created_at,id').bind(account).all();
 const enrolled=await store.db.prepare('SELECT 1 FROM site_pqc_recovery WHERE account = ?').bind(account).first();
 const registered=Boolean(enrolled)||results.length>0||Boolean(await store.db.prepare('SELECT 1 FROM site_pqc_keys WHERE account = ? LIMIT 1').bind(account).first());
 const required=registered||env.SITE_CLASSICAL_DEVICE_AUTH!=='1';
 return{account,required,registered,recoveryRequired:env.SITE_REQUIRE_TRUSTED_DEVICE==='1',authenticated:results.some(row=>row.id===principal.pqcId),devices:results.map(row=>row.id)};
}
async function input(request,allowed){
 let value;try{value=JSON.parse(await rawBody(request,12288));}catch{reject(400,'invalid_pqc');}
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))reject(400,'invalid_pqc');return value;
}
export async function handleSitePqc(request,env,store,now,{realm,origin,principal,key,createSession,json,sessionToken,base:customBase}){
 const path=new URL(request.url).pathname,base=customBase||(realm==='manage'?'/api/customer/pqc':'/cloud-tenants/api/pqc');
 if(!path.startsWith(base))return null;
 if(!principal)reject(401,'access_required');
 const state=await sitePqcState(env,store,realm,origin,principal,key),account=state.account;
 if(path===base+'/status'&&request.method==='GET')return json(200,state);
 if(realm==='manage'&&principal.kind!=='email')reject(403,'access_required');
 if(request.method!=='POST'||request.headers.get('origin')!==origin)reject(403,'forbidden');
 if(!state.required)return json(200,{required:false});
 if(path===base+'/start'){
  const value=await input(request,['mode','keyId','publicKey','recoveryCode','approvalToken','targetKeyId','targetPublicKey']);
  if(!['login','enroll','recover','renew-recovery','revoke','approve-device'].includes(value.mode))reject(400,'invalid_pqc');
  pqcBytes(value.keyId,32);pqcBytes(value.publicKey,1952);
  if(!Number.isSafeInteger(principal.authenticatedAt)||principal.authenticatedAt>now||now-principal.authenticatedAt>600000)reject(403,'recent_sign_in_required');
  if(!await store.allow('site-pqc-start',account,20,3600000))reject(429,'rate_limited');
  const id=await hash(`${account}:${value.keyId}`);
  let approvalId=null,approver=state.authenticated?principal.pqcId:null;
  if(value.mode==='approve-device'){
   if(realm!=='admin'||!state.authenticated)reject(403,'pqc_device_required');
   pqcBytes(value.targetKeyId,32);pqcBytes(value.targetPublicKey,1952);
  }
  if(value.mode==='enroll'&&value.approvalToken!==undefined){
   if(realm!=='admin')reject(403,'invalid_pqc');pqcBytes(value.approvalToken,32);
   const row=await store.db.prepare('SELECT payload FROM site_pqc_challenges WHERE id = ? AND account = ? AND expires_at > ?').bind(value.approvalToken,account,now).first();
   if(!row)reject(403,'invalid_pqc');
   const grant=await unseal(row.payload,key,`site-pqc-challenge:${value.approvalToken}`);
   if(grant.kind!=='enrollment-approval'||grant.origin!==origin||grant.keyId!==value.keyId||grant.publicKey!==value.publicKey||!state.devices.includes(grant.approver))reject(403,'invalid_pqc');
   approvalId=value.approvalToken;approver=grant.approver;
  }
  if(value.mode==='login'||value.mode==='renew-recovery'||value.mode==='revoke'||value.mode==='approve-device'){
   if(['renew-recovery','revoke'].includes(value.mode)&&!state.authenticated)reject(403,'pqc_device_required');
   const row=await store.db.prepare('SELECT payload FROM site_pqc_keys WHERE id = ? AND account = ? AND revoked_at IS NULL').bind(id,account).first();
   if(!row)reject(403,'pqc_device_required');
   const saved=await unseal(row.payload,key,`site-pqc-key:${id}`);
   if(saved.publicKey!==value.publicKey||saved.origin!==origin||saved.realm!==realm)reject(403,'invalid_pqc');
  }else if(value.mode==='enroll'){
   if(state.recoveryRequired&&state.registered&&!state.authenticated&&!approvalId)reject(403,'pqc_device_required');
   if(state.devices.length>=10)reject(409,'pqc_device_limit');
  }
  let recoveryDigest=null,recoveryVersion=null;
  if(value.mode==='renew-recovery'){const row=await store.db.prepare('SELECT version FROM site_pqc_recovery WHERE account = ?').bind(account).first();if(!row)reject(409,'pqc_state_changed');recoveryVersion=row.version;}
  if(value.mode==='recover'){
   if(typeof value.recoveryCode!=='string'||!/^127V-R1-[A-Za-z0-9_-]{43}$/.test(value.recoveryCode))reject(403,'invalid_recovery_code');
   recoveryDigest=await limitIdentity(store.limiterKey,`site-pqc-recovery:${account}:${value.recoveryCode}`);
   const row=await store.db.prepare('SELECT version FROM site_pqc_recovery WHERE account = ? AND digest = ?').bind(account,recoveryDigest).first();
   if(!row)reject(403,'invalid_recovery_code');recoveryVersion=row.version;
  }
  const challengeId=token(),browser=token();
  const binding={version:1,purpose:`${realm}-pqc-${value.mode}`,origin,account,keyId:value.keyId,publicKey:value.publicKey,challengeId,expiresAt:now+300000,...(value.mode==='approve-device'?{targetKeyId:value.targetKeyId,targetPublicKey:value.targetPublicKey}:{})};
  const saved={binding,mode:value.mode,id,browser:await hash(browser),session:await hash(sessionToken||''),initial:!state.registered,approver,approvalId,recoveryDigest,recoveryVersion};
  await store.db.prepare('INSERT INTO site_pqc_challenges (id,account,session,browser,payload,expires_at) VALUES (?,?,?,?,?,?)').bind(challengeId,account,saved.session,saved.browser,await seal(saved,key,`site-pqc-challenge:${challengeId}`),binding.expiresAt).run();
  return json(200,binding,{'Set-Cookie':cookie(realm,browser)});
 }
 if(path===base+'/complete'){
  const value=await input(request,['challengeId','signature']);pqcBytes(value.challengeId,32);pqcBytes(value.signature,3309);
  const row=await store.db.prepare('DELETE FROM site_pqc_challenges WHERE id = ? AND account = ? AND session = ? AND browser = ? AND expires_at > ? RETURNING payload').bind(value.challengeId,account,await hash(sessionToken||''),await hash(readCookie(request,cookieName(realm))||''),now).first();
  if(!row)reject(403,'invalid_pqc');
  const saved=await unseal(row.payload,key,`site-pqc-challenge:${value.challengeId}`),b=saved.binding;
  if(b.origin!==origin||b.account!==account||b.purpose!==`${realm}-pqc-${saved.mode}`||b.challengeId!==value.challengeId||b.expiresAt<=now
   ||saved.session!==await hash(sessionToken||'')||saved.browser!==await hash(readCookie(request,cookieName(realm))||''))reject(403,'invalid_pqc');
  if(!await verifySitePqc(b.publicKey,saved.mode==='login'?1:8,canonical(b),value.signature))reject(403,'invalid_pqc');
  let recoveryCode;
  if(saved.mode==='approve-device'){
   if(!state.authenticated||principal.pqcId!==saved.id||!state.devices.includes(saved.id))reject(403,'pqc_device_required');
   const approvalToken=token(),expiresAt=now+300000;
   const grant={kind:'enrollment-approval',origin,keyId:b.targetKeyId,publicKey:b.targetPublicKey,approver:saved.id};
   await store.db.prepare('INSERT INTO site_pqc_challenges (id,account,session,browser,payload,expires_at) VALUES (?,?,?,?,?,?)').bind(approvalToken,account,'approval','approval',await seal(grant,key,`site-pqc-challenge:${approvalToken}`),expiresAt).run();
   return json(200,{authenticated:true,approvalToken,expiresAt});
  }else if(saved.mode==='revoke'){
   if(!state.authenticated||principal.pqcId!==saved.id||!state.devices.includes(saved.id))reject(403,'pqc_device_required');
   const changed=await store.db.prepare('UPDATE site_pqc_keys SET revoked_at = ? WHERE id = ? AND account = ? AND revoked_at IS NULL RETURNING id').bind(now,saved.id,account).first();
   if(!changed)reject(409,'pqc_state_changed');
   return json(200,{authenticated:false,revoked:true});
  }else if(saved.mode==='renew-recovery'){
   if(!state.authenticated||principal.pqcId!==saved.id||!state.devices.includes(saved.id))reject(403,'pqc_device_required');
   recoveryCode='127V-R1-'+token();const digest=await limitIdentity(store.limiterKey,`site-pqc-recovery:${account}:${recoveryCode}`);
   const updated=await store.db.prepare('UPDATE site_pqc_recovery SET digest = ?,version = version + 1 WHERE account = ? AND version = ? AND EXISTS (SELECT 1 FROM site_pqc_keys WHERE id = ? AND account = ? AND revoked_at IS NULL) RETURNING account').bind(digest,account,saved.recoveryVersion,saved.id,account).first();
   if(!updated)reject(409,'pqc_state_changed');
  }else if(saved.mode==='login'){
   if(!state.devices.includes(saved.id))reject(403,'pqc_device_required');
  }else{
   const payload=await seal({publicKey:b.publicKey,keyId:b.keyId,origin,realm},key,`site-pqc-key:${saved.id}`);
   const statements=[];
   if(saved.mode==='enroll'&&!saved.initial&&!saved.approver&&!saved.approvalId){
    if(state.recoveryRequired)reject(403,'pqc_device_required');
    // Ordinary enrollment only needs one atomic write. Keep the device limit
    // in that statement so concurrent enrollments cannot exceed it.
    const inserted=await store.db.prepare('INSERT INTO site_pqc_keys (id,account,payload,created_at) SELECT ?,?,?,? WHERE (SELECT count(*) FROM site_pqc_keys WHERE account = ? AND revoked_at IS NULL) < 10 RETURNING id')
     .bind(saved.id,account,payload,now,account).first();
    if(!inserted)reject(409,'pqc_state_changed');
   }else if(saved.mode==='recover'){
    recoveryCode='127V-R1-'+token();
    const next=await limitIdentity(store.limiterKey,`site-pqc-recovery:${account}:${recoveryCode}`);
    statements.push(store.db.prepare('INSERT INTO site_pqc_keys (id,account,payload,created_at) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM site_pqc_recovery WHERE account = ? AND digest = ? AND version = ?)').bind(saved.id,account,payload,now,account,saved.recoveryDigest,saved.recoveryVersion));
    statements.push(store.db.prepare('UPDATE site_pqc_keys SET revoked_at = ? WHERE account = ? AND id != ? AND EXISTS (SELECT 1 FROM site_pqc_recovery WHERE account = ? AND digest = ? AND version = ?)').bind(now,account,saved.id,account,saved.recoveryDigest,saved.recoveryVersion));
    statements.push(store.db.prepare('UPDATE site_pqc_recovery SET digest = ?,version = version + 1 WHERE account = ? AND digest = ? AND version = ?').bind(next,account,saved.recoveryDigest,saved.recoveryVersion));
   }else{
    let guard=saved.initial?'NOT EXISTS (SELECT 1 FROM site_pqc_keys WHERE account = ?) AND NOT EXISTS (SELECT 1 FROM site_pqc_recovery WHERE account = ?)':'EXISTS (SELECT 1 FROM site_pqc_keys WHERE account = ? AND id = ? AND revoked_at IS NULL)';
    const args=saved.initial?[account,account]:[account,saved.approver];
    if(saved.approvalId){guard+=' AND EXISTS (SELECT 1 FROM site_pqc_challenges WHERE id = ? AND account = ? AND expires_at > ?)';args.push(saved.approvalId,account,now);}
    statements.push(store.db.prepare(`INSERT INTO site_pqc_keys (id,account,payload,created_at) SELECT ?,?,?,? WHERE ${guard} AND (SELECT count(*) FROM site_pqc_keys WHERE account = ? AND revoked_at IS NULL) < 10`).bind(saved.id,account,payload,now,...args,account));
    if(saved.approvalId)statements.push(store.db.prepare('DELETE FROM site_pqc_challenges WHERE id = ? AND account = ?').bind(saved.approvalId,account));
    if(saved.initial){
     recoveryCode='127V-R1-'+token();const digest=await limitIdentity(store.limiterKey,`site-pqc-recovery:${account}:${recoveryCode}`);
     statements.push(store.db.prepare('INSERT INTO site_pqc_recovery (account,digest) SELECT ?,? WHERE EXISTS (SELECT 1 FROM site_pqc_keys WHERE id = ? AND account = ?) ON CONFLICT(account) DO NOTHING').bind(account,digest,saved.id,account));
    }
   }
   if(statements.length){
    const result=await store.db.batch(statements);
    if(result[0].meta.changes!==1)reject(409,'pqc_state_changed');
   }
  }
  return json(200,{authenticated:true,...(recoveryCode?{recoveryCode}:{})},{'Set-Cookie':await createSession({...principal,pqcId:saved.id})});
 }
 reject(404,'not_found');
}
