// Browser-only device storage. IndexedDB stores a nonextractable AES-256 key
// and encrypted unlock material; ML-DSA seeds remain inside the Rust core.
const encoder=new TextEncoder();
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const bytes=value=>Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
let wasmPromise;
async function wasm(){return wasmPromise??=(async()=>{const module=await import('./vaults_browser_fixture.js');await module.default();return module;})();}
async function database(){return new Promise((resolve,reject)=>{const request=indexedDB.open('127vaults-site-pqc',1);request.onupgradeneeded=()=>request.result.createObjectStore('devices');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(Error('Device protection storage is unavailable.'));});}
async function readRecord(id){const db=await database();try{return await new Promise((resolve,reject)=>{const request=db.transaction('devices').objectStore('devices').get(id);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(Error('Device protection storage is unavailable.'));});}finally{db.close();}}
async function persistRecord(id,value){const db=await database();try{return await new Promise((resolve,reject)=>{const tx=db.transaction('devices','readwrite');tx.objectStore('devices').add(value,id);tx.oncomplete=()=>resolve(true);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Device protection storage was interrupted.'));});}finally{db.close();}}
async function replaceRecord(id,record,archive=false){
 const db=await database();try{await new Promise((resolve,reject)=>{const tx=db.transaction('devices','readwrite'),store=tx.objectStore('devices');
  if(archive){const get=store.get(id);get.onsuccess=()=>{if(get.result)store.put(get.result,id+':previous');store.put(record,id);};}else store.put(record,id);
  tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Device protection storage was interrupted.'));
 });}finally{db.close();}
}
async function clearPreviousRecord(id){
 const db=await database();try{await new Promise((resolve,reject)=>{const tx=db.transaction('devices','readwrite');tx.objectStore('devices').delete(id+':previous');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}finally{db.close();}
}
const recordId=async(account,record)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(account+':'+record.keyId)))].map(v=>v.toString(16).padStart(2,'0')).join('');
async function makeRecord(realm,account){
 const id=`${realm}:${location.origin}:${account}`,found=await readRecord(id);if(found)return found;
 const record=await createSitePqcRecord(realm,account);
 try{await persistRecord(id,record);return record;}catch(error){if(error?.name!=='ConstraintError')throw error;return await readRecord(id);}
}
export async function createSitePqcRecord(realm,account){
 const id=`${realm}:${location.origin}:${account}`;
 const module=await wasm(),core=new module.ExperimentalEcf1Core();
 const unlock=new Uint8Array(64),nonce=new Uint8Array(12);
 try{
  crypto.getRandomValues(unlock);crypto.getRandomValues(nonce);
  const wrapKey=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const template=new Uint8Array(77);template[0]=1;
  template.set(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(`${location.origin}:${realm}`))).slice(0,16),1);
  template.set(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(account))).slice(0,16),17);
  for(const offset of [1,17]){template[offset+6]=(template[offset+6]&15)|64;template[offset+8]=(template[offset+8]&63)|128;}
  new DataView(template.buffer).setUint32(65,1);new DataView(template.buffer).setBigUint64(69,1n);
  const root=core.create_root(template,unlock.subarray(0,32),unlock.subarray(32));
  const device=crypto.getRandomValues(new Uint8Array(16));device[6]=(device[6]&15)|64;device[8]=(device[8]&63)|128;
  const signer=core.create_device_signer(root,device);
  const record={version:1,keyId:b64(crypto.getRandomValues(new Uint8Array(32))),device,wrapKey,nonce,
   ciphertext:new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:encoder.encode(id)},wrapKey,unlock)),
   context:root.context(),rootEnvelope:root.envelope(),publicKey:b64(signer.public_key()),signerEnvelope:signer.envelope()};
  return record;
 }finally{unlock.fill(0);core.lock();core.free();}
}
export async function sitePqcSign(realm,account,record,purpose,binding){
 if(record?.wrapKey?.extractable!==false||record.wrapKey.algorithm?.name!=='AES-GCM'||record.wrapKey.algorithm?.length!==256||record?.version!==1||record.device?.length!==16||record.nonce?.length!==12||record.ciphertext?.length!==80||record.context?.length!==93||record.rootEnvelope?.length!==205||record.signerEnvelope?.length!==205||record.publicKey?.length!==2603)throw Error('This browser’s device protection record is invalid.');
 const id=`${realm}:${location.origin}:${account}`,module=await wasm(),core=new module.ExperimentalEcf1Core();
 let unlock;
 try{
  unlock=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:record.nonce,additionalData:encoder.encode(id)},record.wrapKey,record.ciphertext));
  if(unlock.length!==64)throw Error('Invalid device protection');
  const root=core.unwrap_root(record.rootEnvelope,record.context,unlock.subarray(0,32),unlock.subarray(32));
  const signer=core.open_device_signer(root,record.device,record.signerEnvelope,bytes(record.publicKey));
  const message=encoder.encode(JSON.stringify(binding,Object.keys(binding).sort()));
  return b64(core.sign_device(signer,purpose,message));
 }finally{unlock?.fill(0);core.lock();core.free();}
}
async function request(base,path,input){
 const response=await fetch(base+path,{method:input===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:input===undefined?{}:{'Content-Type':'application/json'},...(input===undefined?{}:{body:JSON.stringify(input)})});
 const reader=response.body?.getReader();if(!reader)throw Error('Device protection is unavailable.');
 const chunks=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16384){await reader.cancel();throw Error('Invalid device protection response.');}chunks.push(value);}}finally{reader.releaseLock();}
 const all=new Uint8Array(size);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.length;}
 const result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(all));
 if(!response.ok){const error=Error(result.error==='recent_sign_in_required'?'Sign in again to finish device protection.':result.error==='invalid_recovery_code'?'The recovery code is invalid or has already been used.':'Device protection could not be completed.');error.code=result.error;error.status=response.status;throw error;}
 return result;
}
function nameRecoveryDialog(dialog,title,help,manage){
 title.id='site-recovery-title';help.id='site-recovery-help';
 dialog.setAttribute('aria-labelledby',title.id);dialog.setAttribute('aria-describedby',help.id);
 if(manage)dialog.className='manage-confirm manage-recovery-dialog';
}
function recoveryPrompt(realm,label){return new Promise((resolve,reject)=>{
 const dialog=document.createElement('dialog'),form=document.createElement('form'),title=document.createElement('h2'),help=document.createElement('p'),input=document.createElement('input'),submit=document.createElement('button'),cancel=document.createElement('button'),actions=document.createElement('div');
 const manage=realm==='manage';nameRecoveryDialog(dialog,title,help,manage);
 title.textContent=manage?'Recover access to Manage':'Recover device access';
 help.textContent=manage?'Enter your Manage recovery code to register this browser after signing in. It replaces your previously registered browsers. It does not recover your vault or replace your server.':label+' requires a registered browser. Enter its recovery code to replace lost devices. Your operator sign-in is also required.';
 input.type='password';input.setAttribute('aria-label',manage?'Manage recovery code':'Recovery code');input.autocomplete='off';input.placeholder='127V-R1-...';input.required=true;input.maxLength=51;
 submit.textContent='Recover access';submit.type='submit';submit.className='button primary';cancel.textContent='Cancel';cancel.type='button';cancel.className='button secondary';actions.className='portal-table-actions';actions.append(cancel,submit);form.append(title,help,input,actions);dialog.append(form);document.body.append(dialog);
 const close=()=>{dialog.close();dialog.remove();};cancel.onclick=()=>{close();reject(Error('Use a registered browser or your recovery code to continue.'));};dialog.oncancel=event=>{event.preventDefault();cancel.click();};form.onsubmit=event=>{event.preventDefault();const value=input.value.trim();input.value='';close();resolve(value);};dialog.showModal();
});}
function adminEnrollmentPrompt(record){return new Promise((resolve,reject)=>{
 const dialog=document.createElement('dialog'),title=document.createElement('h2'),help=document.createElement('p'),requestValue=document.createElement('textarea'),input=document.createElement('input'),submit=document.createElement('button'),recover=document.createElement('button'),cancel=document.createElement('button');
 title.textContent='Approve this Admin browser';help.textContent='On an existing trusted Admin device or release runner, approve this public device request. Compare the complete request before approving. Paste its one-use approval token below. This preserves existing devices and requires their PQ proof.';
 requestValue.readOnly=true;requestValue.value=JSON.stringify({keyId:record.keyId,publicKey:record.publicKey});requestValue.setAttribute('aria-label','Public browser enrollment request');
 input.type='password';input.maxLength=43;input.setAttribute('aria-label','Trusted-device approval token');
 submit.textContent='Enroll approved browser';submit.onclick=()=>{if(!/^[-A-Za-z0-9_]{43}$/.test(input.value.trim()))return;const approvalToken=input.value.trim();close();resolve({approvalToken});};
 const close=()=>{input.value='';dialog.close();dialog.remove();};
 recover.textContent='Use recovery code instead';recover.onclick=()=>{close();resolve(null);};cancel.textContent='Cancel';cancel.onclick=()=>{close();reject(Error('Browser enrollment cancelled.'));};dialog.oncancel=e=>{e.preventDefault();cancel.click();};dialog.append(title,help,requestValue,input,submit,recover,cancel);document.body.append(dialog);dialog.showModal();
});}
function showRecoveryCode(code,label,realm){
 const dialog=document.createElement('dialog'),title=document.createElement('h2'),help=document.createElement('p'),value=document.createElement('textarea'),save=document.createElement('button'),done=document.createElement('button'),actions=document.createElement('div');
 const manage=realm==='manage';nameRecoveryDialog(dialog,title,help,manage);
 title.textContent=manage?'Save your Manage recovery code':'Save your recovery code';
 help.textContent=manage?'Optional: save this code somewhere safe outside this browser. After signing in to Manage, use it to register a new browser if you lose access to this one. It does not recover your vault or replace your server.':label+': Optionally keep this code somewhere safe outside this browser. It lets you replace lost registered devices after signing in. A recovery replaces the previous code.';
 value.value=code;value.readOnly=true;value.rows=2;value.spellcheck=false;value.setAttribute('aria-label',manage?'Manage recovery code':'Recovery code');dialog.oncancel=()=>{value.value='';dialog.remove();};
 save.type='button';save.className='button secondary';save.textContent='Download recovery code';save.onclick=()=>{const blob=new Blob([`127Vaults device recovery\n${label}\n${location.origin}\n${code}\n`],{type:'text/plain'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='127vaults-'+label.toLowerCase().replaceAll(' ','-')+'-recovery.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 done.type='button';done.className='button primary';done.textContent='Continue without saving';done.onclick=()=>{value.value='';dialog.close();dialog.remove();};actions.className='portal-table-actions';actions.append(save,done);dialog.append(title,help,value,actions);document.body.append(dialog);dialog.showModal();
}
const pending=new Map();
export function ensureSitePqc(realm='manage',options={}){
 const pendingId=realm+':'+(options.base||'');
 if(pending.has(pendingId))return pending.get(pendingId);
 const work=(async()=>{
  const base=options.base||(realm==='manage'?'/api/customer/pqc':'/api/access-admin/pqc'),state=await request(base,'/status');
  if(!state.required)return;
  if(state.authenticated){
    if(typeof state.account==='string'&&Array.isArray(state.devices)){
      const id=`${realm}:${location.origin}:${state.account}`,record=await readRecord(id);
      if(record&&state.devices.includes(await recordId(state.account,record)))await clearPreviousRecord(id);
    }
    return;
  }
  if(typeof state.account!=='string'||state.account.length!==43||!Array.isArray(state.devices)||state.devices.length>10)throw Error('Invalid device protection response.');
  const storageId=`${realm}:${location.origin}:${state.account}`;
  let record=await makeRecord(realm,state.account);
  const previous=await readRecord(storageId+':previous');
  if(previous&&state.devices.includes(await recordId(state.account,previous))&&!state.devices.includes(await recordId(state.account,record))){record=previous;await replaceRecord(storageId,record);}
  let mode=state.devices.includes(await recordId(state.account,record))?'login':state.recoveryRequired&&(state.registered||state.devices.length)?'recover':'enroll';
  const label=realm==='manage'?'Manage account':options.base?'Cloud tenant administration':'Admin workspace';
  let approvalToken;
  if(mode==='recover'&&realm==='admin'){
   const approved=await adminEnrollmentPrompt(record);
   if(approved){approvalToken=approved.approvalToken;mode='enroll';}
  }
  const recoveryCode=mode==='recover'?await recoveryPrompt(realm,label):undefined;
  if(mode==='recover')record=await createSitePqcRecord(realm,state.account);
  const binding=await request(base,'/start',{mode,keyId:record.keyId,publicKey:record.publicKey,...(recoveryCode?{recoveryCode}:{}),...(approvalToken?{approvalToken}:{})});
  if(binding.version!==1||binding.origin!==location.origin||binding.account!==state.account||binding.keyId!==record.keyId||binding.publicKey!==record.publicKey||binding.purpose!==`${realm}-pqc-${mode}`||!Number.isSafeInteger(binding.expiresAt)||binding.expiresAt<=Date.now()||binding.expiresAt>Date.now()+300000||!/^[-A-Za-z0-9_]{43}$/.test(binding.challengeId||'')||Object.keys(binding).length!==8)throw Error('Invalid device protection binding.');
  if(mode==='recover')await replaceRecord(storageId,record,true);
  const signature=await sitePqcSign(realm,state.account,record,mode==='login'?1:8,binding);
  const result=await request(base,'/complete',{challengeId:binding.challengeId,signature});
  if(result.authenticated!==true)throw Error('Device protection was not confirmed.');
  if(result.recoveryCode!==undefined&&!/^127V-R1-[A-Za-z0-9_-]{43}$/.test(result.recoveryCode))throw Error('Invalid recovery response.');
  await clearPreviousRecord(storageId);
  // Regular sign-in has no recovery dialog. Explicit strict policy can offer a skippable backup.
  if(result.recoveryCode&&state.recoveryRequired)showRecoveryCode(result.recoveryCode,label,realm);
 })().finally(()=>pending.delete(pendingId));pending.set(pendingId,work);return work;
}

async function siteDeviceAction(realm,mode,options={}){
 const base=options.base||(realm==='manage'?'/api/customer/pqc':'/api/access-admin/pqc'),state=await request(base,'/status');
 if(!state.required||!state.authenticated||typeof state.account!=='string')throw Error('Sign in with your registered browser first.');
 const record=await readRecord(`${realm}:${location.origin}:${state.account}`);
 if(!record)throw Error('Use the registered browser that holds this device key.');
 const binding=await request(base,'/start',{mode,keyId:record.keyId,publicKey:record.publicKey});
 if(binding.version!==1||binding.origin!==location.origin||binding.account!==state.account||binding.keyId!==record.keyId||binding.publicKey!==record.publicKey||binding.purpose!==`${realm}-pqc-${mode}`||!Number.isSafeInteger(binding.expiresAt)||binding.expiresAt<=Date.now()||binding.expiresAt>Date.now()+300000||!/^[-A-Za-z0-9_]{43}$/.test(binding.challengeId||'')||Object.keys(binding).length!==8)throw Error('Invalid recovery binding.');
 const signature=await sitePqcSign(realm,state.account,record,8,binding),result=await request(base,'/complete',{challengeId:binding.challengeId,signature});
 if(mode==='revoke'){
  if(result.authenticated!==false||result.revoked!==true)throw Error('Browser revocation was not confirmed.');
  return;
 }
 if(!result.authenticated||!/^127V-R1-[A-Za-z0-9_-]{43}$/.test(result.recoveryCode||''))throw Error('Recovery code replacement was not confirmed.');
 showRecoveryCode(result.recoveryCode,realm==='manage'?'Manage account':options.base?'Cloud tenant administration':'Admin workspace',realm);
}

export const renewSiteRecovery=(realm='manage',options={})=>siteDeviceAction(realm,'renew-recovery',options);
export const revokeSiteDevice=(realm='manage',options={})=>siteDeviceAction(realm,'revoke',options);
