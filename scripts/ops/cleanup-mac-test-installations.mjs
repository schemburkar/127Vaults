// Explicit Mac test-installation cleanup. Never prunes Docker or resets hosted entitlements.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {homedir} from 'node:os';
import {resolve,join,relative,sep,dirname,basename,posix} from 'node:path';
import {readFile,writeFile,lstat,readdir,rm,rename,mkdir,realpath,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const execute=promisify(execFile);
const approvedProjects=['vaults-test-d32bd6de7001','vaults-test-d645f3877679'];
const roots=['Library/Application Support/127Vaults','Library/WebKit/com.127vaults.desktop.poc','Library/Caches/com.127vaults.desktop.poc','Library/Preferences/com.127vaults.desktop.poc.plist','127Vaults-0.1.28-clean'];
const downloads=['127vaults-installer-0.1.25-macos-x64','127vaults-installer-0.1.28-macos-x64','127vaults-replacement-preview','127vaults-renewal-fixed-00537a4','127vaults-server-0.1.28-linux-amd64','127vaults-replacement-fixed','127vaults-lost-server-replacement','127vaults-owner-ca-3a53f98','127vaults-connection-input-1c19b34','127Vaults','127vaults-public-ca.crt','127vaults-public-ca (1).crt'];
const browserPath=/^Library\/Application Support\/(?:Google\/Chrome|Microsoft Edge)\/(?:Default|Profile [1-9][0-9]*)\/IndexedDB\/https_(?:192\.168\.68\.63|127\.0\.0\.1)_1278[01]\.indexeddb\.leveldb$/;
export function validatePlan(plan,home){
 if(!plan||plan.home!==home||!Array.isArray(plan.projects)||plan.projects.length!==2||approvedProjects.some(v=>!plan.projects.includes(v))||!Array.isArray(plan.paths))throw Error('Cleanup must name the exact two approved Mac test projects');
 if(!Array.isArray(plan.certificateHashes)||plan.certificateHashes.length!==2||plan.certificateHashes.some(v=>!['605DEBE87CCE69004C912D0C2441BCEC60662F54B2FC10B053AB2DC3B837586D','70011CAEC6F15909072A3719AB35E7FC1AB500A57FC1F807C9DC5DF4AA64B7A3'].includes(v)))throw Error('Cleanup must name the reviewed installation certificates');
 const seen=new Set();
 for(const path of plan.paths){const rel=posix.relative(home,posix.resolve(path));
  const allowed=roots.includes(rel)||downloads.some(v=>rel==='Downloads/'+v)||/^Downloads\/127vaults(?: \([1-9][0-9]*\))?\.127vaults-server$/.test(rel)||/^Downloads\/127vaults-installer-0\.1\.(?:25|28)-macos-x64(?: \([1-9][0-9]*\))?\.tar\.gz$/.test(rel)||browserPath.test(rel);
  if(!allowed||posix.resolve(path)!==path||seen.has(path))throw Error('Cleanup path is outside the approved installation allowlist');seen.add(path);
 }
 return plan;
}
async function exists(path){try{await lstat(path);return true}catch(e){if(e.code==='ENOENT')return false;throw e}}
async function safePath(home,path){
 const rel=relative(home,path);if(!rel||rel==='..'||rel.startsWith('..'+sep)||resolve(path)===resolve(home))throw Error('Refusing a home/root target');
 let current=home;for(const part of rel.split(sep)){current=join(current,part);if(!await exists(current))break;if((await lstat(current)).isSymbolicLink())throw Error('Refusing a redirected cleanup target');}
}
async function files(path){const output=[];if(!await exists(path))return output;const info=await lstat(path);if(info.isSymbolicLink())return output;if(info.isFile())return [path];for(const item of await readdir(path)){output.push(...await files(join(path,item)));}return output;}
async function digest(path){return createHash('sha256').update(await readFile(path)).digest('hex')}
export async function cleanup(plan,{confirm=false}={}){
 if(process.platform!=='darwin'||await realpath(homedir())!==plan.home)throw Error('This cleanup runs only on the approved Mac home');validatePlan(plan,homedir());
 if(plan.paths.some(path=>process.execPath===path||process.execPath.startsWith(path+sep)))throw Error('Run cleanup with a Node runtime outside the installation targets');
 for(const path of plan.paths)await safePath(plan.home,path);
 const run=(program,args)=>execute(program,args,{timeout:30000,maxBuffer:4*1024*1024});
 const docker=async args=>(await run('docker',args)).stdout.trim();
 const protectedRoots=[join(plan.home,'.127vaults'),join(plan.home,'127vaults-v028-upgrad-backup')];
 const preserved=new Map();for(const root of protectedRoots)for(const path of await files(root))preserved.set(path,await digest(path));
 const ids=[];const networks=new Set(),volumes=new Set();
 const existingVolumes=new Set((await docker(['volume','ls','--format','{{.Name}}'])).split('\n'));
 for(const project of plan.projects){const found=(await docker(['ps','-aq','--filter','label=com.docker.compose.project='+project])).split(/\s+/).filter(Boolean);
  for(const id of found){const info=JSON.parse(await docker(['inspect',id]))[0];if(info.Config.Labels['com.docker.compose.project']!==project)throw Error('Container identity changed');ids.push(id);for(const name of Object.keys(info.NetworkSettings.Networks||{}))networks.add(name);}
  const volume=project+'_postgres-data';if(existingVolumes.has(volume)){const info=JSON.parse(await docker(['volume','inspect',volume]))[0];if(info.Labels?.['com.docker.compose.project']!==project)throw Error('Unowned database volume');volumes.add(volume);}
 }
 for(const name of networks){const info=JSON.parse(await docker(['network','inspect',name]))[0];if(!plan.projects.includes(info.Labels?.['com.docker.compose.project']))throw Error('Unowned Docker network');}
 const credentialTargets=[];
 for(const root of plan.paths.filter(v=>v.endsWith('/127Vaults'))){for(const trust of (await files(root)).filter(v=>basename(v)==='trust.conf')){
  const profile=dirname(trust),devicePath=join(profile,'device.conf');if(!await exists(devicePath))continue;
  const parse=text=>Object.fromEntries(text.trim().split(/\r?\n/).map(line=>{const at=line.indexOf('=');return [line.slice(0,at),line.slice(at+1)]}));
  const t=parse(await readFile(trust,'utf8')),d=parse(await readFile(devicePath,'utf8'));if(!t.server_id||!d.device_id||!d.username)throw Error('Invalid client credential metadata');
  const id=t.server_id+':'+d.device_id,canonical=await realpath(profile),profileId=createHash('sha256').update(canonical).digest('hex');
  const binding=createHash('sha256').update(JSON.stringify([canonical,t.url,t.server_id,d.device_id,d.username])).digest('hex');
  credentialTargets.push(['127Vaults device identity',id],['127Vaults CLI unlock lease',id],['127Vaults CLI unlock lease',id+':profile-v2:'+profileId],['127Vaults CLI remembered account secret',binding],['127Vaults account secret',id+':'+d.username]);
 }}
 const receipt={version:1,at:new Date().toISOString(),confirmed:confirm,projects:plan.projects,paths:plan.paths,preservedRoots:protectedRoots,preservedFileCount:preserved.size,removedContainers:[],removedVolumes:[],removedPaths:[],preservedNestedBackups:[],credentialsRemoved:0,credentialsAbsent:0,certificatesRemoved:[],certificatesDeferred:[],browserStoresDeferred:[]};
 if(!confirm)return receipt;
 const receiptDir=join(plan.home,'127vaults-cleanup-receipts-20261211');await mkdir(receiptDir,{recursive:true,mode:0o700});
 const previous=await readFile(join(receiptDir,'cleanup.json'),'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return null;throw e});
 if(previous){receipt.credentialsRemoved=previous.credentialsRemoved??0;receipt.credentialsAbsent=previous.credentialsAbsent??0;for(const field of ['removedContainers','removedVolumes','removedPaths','preservedNestedBackups','certificatesRemoved'])receipt[field]=previous[field]??[];}
 const save=()=>writeFile(join(receiptDir,'cleanup.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600});await save();
 const processes=(await run('ps',['-axo','pid=,comm='])).stdout.split('\n');
 for(const line of processes){const match=/^\s*(\d+)\s+(.+)$/.exec(line);if(match&&match[2].startsWith(join(plan.home,'Library/Application Support/127Vaults')+'/')&&/\/(vaults-desktop-poc|127vaults|127vaults-extension-host)$/.test(match[2]))process.kill(Number(match[1]),'SIGTERM');}
 // Stop only the enumerated owned containers, then remove only their exact IDs.
 if(ids.length){await docker(['stop',...ids]);await docker(['rm',...ids]);receipt.removedContainers=ids;await save();}
 for(const volume of volumes){await docker(['volume','rm',volume]);receipt.removedVolumes.push(volume);await save();}
 for(const name of networks)await docker(['network','rm',name]);
 for(const [service,account]of credentialTargets){try{await run('security',['delete-generic-password','-s',service,'-a',account]);receipt.credentialsRemoved++;}catch(e){if(e.code===44)receipt.credentialsAbsent++;else throw Error('Could not confirm removal of an owned Keychain credential');}}
 // Search only the login and System keychains; remove only reviewed exact CA fingerprints.
 for(const keychain of [join(plan.home,'Library/Keychains/login.keychain-db'),'/Library/Keychains/System.keychain']){
  let certificates;try{certificates=(await run('security',['find-certificate','-a','-c','127Vaults','-Z',keychain])).stdout;}catch(e){if([1,44].includes(e.code))continue;receipt.certificatesDeferred.push({keychain,reason:'Keychain enumeration unavailable'});continue;}
  for(const hash of plan.certificateHashes){if(!certificates.includes('SHA-256 hash: '+hash))continue;
   try{if(keychain.startsWith('/Library/'))await run('sudo',['-n','security','delete-certificate','-t','-Z',hash,keychain]);else await run('security',['delete-certificate','-t','-Z',hash,keychain]);receipt.certificatesRemoved.push(hash);}
   catch{receipt.certificatesDeferred.push({hash,keychain,reason:'Administrator authentication required on the Mac'});}await save();
  }
 }
 for(const path of plan.paths){if(!await exists(path))continue;
  if(browserPath.test(relative(plan.home,path).split(sep).join('/'))){try{const result=await run('lsof',['-t','+D',path]);if(result.stdout.trim()){receipt.browserStoresDeferred.push(path);continue;}}catch(e){if(e.code!==1)throw e;}}
  // Preserve any backup/recovery artifacts nested in an installation before removal.
  for(const file of await files(path)){const rel=relative(path,file);if(/(?:^|\/)[^/]*(?:backup|recovery)[^/]*\//i.test(rel)||/\.vaultbak$|(?:backup-key|recovery)\.(?:key|json)$/i.test(basename(file))){
   const target=join(receiptDir,'preserved-backups',createHash('sha256').update(path).digest('hex').slice(0,12),rel);await mkdir(dirname(target),{recursive:true,mode:0o700});await rename(file,target);receipt.preservedNestedBackups.push(target);}}
  await safePath(plan.home,path);await rm(path,{recursive:true,force:true});receipt.removedPaths.push(path);await save();
 }
 for(const [path,hash]of preserved)if(!await exists(path)||await digest(path)!==hash)throw Error('Preserved backup changed');
 for(const project of plan.projects){if(await docker(['ps','-aq','--filter','label=com.docker.compose.project='+project]))throw Error('Owned containers remain');if((await docker(['volume','ls','--format','{{.Name}}'])).split('\n').includes(project+'_postgres-data'))throw Error('Owned database remains');}
 if(receipt.certificatesDeferred.length){
  const command=['#!/bin/bash','set -euo pipefail','/usr/bin/sudo -v',...plan.certificateHashes.map(hash=>`if /usr/bin/security find-certificate -a -c 127Vaults -Z /Library/Keychains/System.keychain 2>/dev/null | /usr/bin/grep -Fq 'SHA-256 hash: ${hash}'; then /usr/bin/sudo /usr/bin/security delete-certificate -t -Z ${hash} /Library/Keychains/System.keychain; fi`),'echo "Old 127Vaults test CA certificates removed."','read -r -p "Press Enter to close."',''].join('\n');
  await writeFile(join(receiptDir,'Remove old 127Vaults test certificates.command'),command,{mode:0o700});
 }
 receipt.verified=true;await save();return receipt;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2);if(args.length<1||args.some((v,i)=>i>0&&v!=='--confirm'))throw Error('Use cleanup-mac-test-installations.mjs PLAN.json [--confirm]');
 const source=await readFile(args[0]);if(source.length>16384)throw Error('Cleanup plan too large');console.log(JSON.stringify(await cleanup(JSON.parse(source),{confirm:args.includes('--confirm')}),null,2));
}
