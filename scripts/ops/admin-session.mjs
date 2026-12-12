// Operational callers use the same primary + ML-DSA session gate as the UI.
// The device record lives in the existing restricted secrets directory. Existing
// registrations cannot be bypassed: an unapproved record needs explicit recovery.
import {lstat,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomBytes,createPrivateKey} from 'node:crypto';
import {generateIssuerMaterial} from './issuer-key.mjs';
import {pqcPublicKey,signPqcSignature} from '../../packages/sync/src/pqc.mjs';
import {rawBody} from '../../apps/public-intake/cloudflare/dodo.mjs';
import {protectedDirectory,saveJson} from '../cloudflare/config.mjs';
// The server owns the five-minute, one-use expiry. Allow a small clock lead in
// the client's maximum-lifetime sanity check without accepting expired bindings.
const challengeLifetimeMs=300000,serverClockLeadMs=30000;
export function adminSessionHeaders(config,token,options={}){
 return openAdminSession(config,token,options,'login');
}
export function provisionAdminDevice(config,token,mode,options={}){
 if(!['enroll','recover'].includes(mode))throw Error('Choose explicit enroll or recover.');
 return openAdminSession(config,token,options,mode);
}
async function openAdminSession(config,token,{fetchImpl=fetch,headers={},approveDevice},intent){
 const signInOnly=intent==='login';
 const origin=config.sites?.adminOrigin??config.origin;
 if(!config.secretsDirectory)throw Error('A protected operator device directory is required');
 if(!signInOnly)await protectedDirectory(config.secretsDirectory);
 const file=join(config.secretsDirectory,'admin-pqc-device.json');let device;
 try{const info=await lstat(file);if(!info.isFile()||info.isSymbolicLink()||info.size>20000)throw Error('Invalid operator device record');const source=await readFile(file);if(source.length>20000)throw Error('Invalid operator device record');device=JSON.parse(source.toString('utf8'));}
 catch(error){if(error.code!=='ENOENT')throw error;if(intent!=='enroll')throw Error('Operator device record is missing; enroll the runner explicitly before verification.');const material=generateIssuerMaterial();device={version:1,keyId:randomBytes(32).toString('base64url'),privateKeyPem:material.privateKeyPem,publicKey:pqcPublicKey(createPrivateKey(material.privateKeyPem)).toString('base64url')};await writeFile(file,JSON.stringify(device)+'\n',{flag:'wx',mode:0o600});}
 if(device.version!==1||!/^[A-Za-z0-9_-]{43}$/.test(device.keyId??'')||pqcPublicKey(createPrivateKey(device.privateKeyPem)).toString('base64url')!==device.publicKey)throw Error('Invalid operator device record');
 let cookie='';
 const call=async(path,value,primary=false)=>{
  let response;
  for(let attempt=0;;attempt++){try{response=await fetchImpl(origin+'/api/access-admin/'+path,{method:value===undefined?'GET':'POST',headers:{...headers,Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...(primary?{Authorization:'Bearer '+token}:{})},...(value===undefined?{}:{body:JSON.stringify(value)}),redirect:'error',signal:AbortSignal.timeout(20000)});break;}catch(error){if(attempt>=2||!(primary||value===undefined)||!(error instanceof TypeError||['AbortError','TimeoutError'].includes(error.name)))throw error;}}
  const text=await rawBody(response,16384);let result;try{result=JSON.parse(text);}catch{throw Error('Invalid operator device response');}
  if(!response.ok)throw Error(`Operator PQ sign-in failed at ${path} (HTTP ${response.status}): ${/^[a-z_]{1,64}$/.test(result.error??'')?result.error:'unexpected_response'}`);
  const next=response.headers.get('set-cookie')?.split(';')[0];if(next){const name=next.split('=')[0];cookie=cookie.split('; ').filter(v=>v&&!v.startsWith(name+'=')).concat(next).join('; ');}
  return result;
 };
 await call('session',{},true);const state=await call('pqc/status');
 if(state.required!==true||typeof state.account!=='string'||!/^[-A-Za-z0-9_]{43}$/.test(state.account)||!Array.isArray(state.devices)||state.devices.length>10||state.devices.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))||(device.account&&device.account!==state.account))throw Error('Invalid operator PQ account binding');
 const id=(await import('node:crypto')).createHash('sha256').update(state.account+':'+device.keyId).digest('hex');
 const active=state.devices.includes(id);
 if(!active&&signInOnly)throw Error('Operator device is not active (unregistered or revoked); enroll a fresh runner credential explicitly. Verification never enrolls or recovers a device.');
 if(!active&&intent==='enroll'&&device.account)throw Error('This previously enrolled runner key is no longer active; securely archive its local record before enrolling a fresh key.');
 if(!active&&intent==='enroll'&&state.recoveryRequired&&state.registered)throw Error('This workspace requires approved device recovery or approval from an enrolled device.');
 const mode=active?'login':intent;
 if(mode==='recover'&&!device.recoveryCode)throw Error('Operator device needs approved recovery; provide its recovery code in the protected device record. No primary-only fallback is allowed.');
 const binding=await call('pqc/start',{mode,keyId:device.keyId,publicKey:device.publicKey,...(mode==='recover'?{recoveryCode:device.recoveryCode}:{})});
 const receivedAt=Date.now();
 if(binding.version!==1||Object.keys(binding).length!==8||!/^[-A-Za-z0-9_]{43}$/.test(binding.challengeId||'')||binding.origin!==origin||binding.account!==state.account||binding.keyId!==device.keyId||binding.publicKey!==device.publicKey||binding.purpose!=='admin-pqc-'+mode||!Number.isSafeInteger(binding.expiresAt)||binding.expiresAt<=receivedAt||binding.expiresAt>receivedAt+challengeLifetimeMs+serverClockLeadMs)throw Error('Invalid operator PQ binding');
 const signature=signPqcSignature(createPrivateKey(device.privateKeyPem),mode==='login'?1:8,Buffer.from(JSON.stringify(binding,Object.keys(binding).sort()))).toString('base64url');
 const completed=await call('pqc/complete',{challengeId:binding.challengeId,signature});if(completed.authenticated!==true)throw Error('Operator PQ sign-in not confirmed');
 if(signInOnly&&completed.recoveryCode)throw Error('Unexpected recovery code during operator sign-in.');
 if(!signInOnly){
  device.account=state.account;
  if(completed.recoveryCode){if(!/^127V-R1-[A-Za-z0-9_-]{43}$/.test(completed.recoveryCode))throw Error('Invalid recovery code');device.recoveryCode=completed.recoveryCode;}
  await saveJson(file,device);
 }
 if(approveDevice){
  if(Object.keys(approveDevice).sort().join(',')!=='keyId,publicKey'||!/^[-A-Za-z0-9_]{43}$/.test(approveDevice.keyId)||!/^[-A-Za-z0-9_]{2603}$/.test(approveDevice.publicKey))throw Error('Invalid public browser request');
  const binding=await call('pqc/start',{mode:'approve-device',keyId:device.keyId,publicKey:device.publicKey,targetKeyId:approveDevice.keyId,targetPublicKey:approveDevice.publicKey});
  const at=Date.now();
  if(Object.keys(binding).length!==10||binding.version!==1||binding.origin!==origin||binding.account!==state.account||binding.keyId!==device.keyId||binding.publicKey!==device.publicKey||binding.purpose!=='admin-pqc-approve-device'||binding.targetKeyId!==approveDevice.keyId||binding.targetPublicKey!==approveDevice.publicKey||!/^[-A-Za-z0-9_]{43}$/.test(binding.challengeId||'')||!Number.isSafeInteger(binding.expiresAt)||binding.expiresAt<=at||binding.expiresAt>at+challengeLifetimeMs+serverClockLeadMs)throw Error('Invalid browser approval binding');
  const signature=signPqcSignature(createPrivateKey(device.privateKeyPem),8,Buffer.from(JSON.stringify(binding,Object.keys(binding).sort()))).toString('base64url');
  const result=await call('pqc/complete',{challengeId:binding.challengeId,signature});
  if(result.authenticated!==true||!/^[-A-Za-z0-9_]{43}$/.test(result.approvalToken||''))throw Error('Browser approval not confirmed');
  return {approvalToken:result.approvalToken,expiresAt:result.expiresAt};
 }
 return {...headers,Cookie:cookie};
}
