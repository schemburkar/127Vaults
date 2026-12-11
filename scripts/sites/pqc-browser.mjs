// Actual browser + local workerd + disposable D1. All mail is local capture.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep,basename} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {createLocalSites} from './local.mjs';
import {readLocalMail} from './mail.mjs';
const require=createRequire(import.meta.url),playwright=require(process.env.VAULTS_PLAYWRIGHT_MODULE||'playwright');
const args=process.argv.slice(2);
if(args.some(arg=>!['--edge','--firefox','--no-receipt'].includes(arg))||new Set(args).size!==args.length||(args.includes('--edge')&&args.includes('--firefox')))throw Error('Usage: node scripts/sites/pqc-browser.mjs [--edge|--firefox] [--no-receipt]');
const engine=args.includes('--edge')?'Edge':'Firefox';
const directory=await mkdtemp(join(tmpdir(),'127v-pqc-browser-'));
let local,browser;
async function port(){const server=createServer();await new Promise(done=>server.listen(0,'127.0.0.1',done));const port=server.address().port;await new Promise(done=>server.close(done));return port;}
try{
 const origins={public:`http://localhost:${await port()}`,admin:`http://admin.localhost:${await port()}`,customer:`http://manage.localhost:${await port()}`};
 local=await createLocalSites({directory,origins});await local.listen();
 const post=(surface,path,value,headers={})=>local.request(surface,path,{method:'POST',headers:{Origin:origins[surface],'Content-Type':'application/json',...headers},body:JSON.stringify(value)});
 const email='pqc_'+randomBytes(8).toString('hex')+'@example.invalid';
 assert.equal((await post('public','/api/waitlist',{email,plan:'personal',requestedSeats:3,consent:true,organization:'',website:''})).status,202);
 browser=engine==='Edge'?await playwright.chromium.launch({channel:'msedge',headless:true}):await playwright.firefox.launch({headless:true});
 const errors=[];
 async function context(){const context=await browser.newContext();await context.route('**/*',route=>{const url=new URL(route.request().url());return ['localhost','admin.localhost','manage.localhost','127.0.0.1'].includes(url.hostname)?route.continue():route.abort();});const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));return{context,page};}
 const first=await context();
 async function signIn(page,identity=email){
  await page.goto(origins.customer+'/portal');await page.locator('#email').fill(identity);
  await page.locator('#email-start button[type=submit]').click();
  await page.locator('#email-complete').waitFor({state:'visible'});
  const mail=(await readLocalMail(directory)).filter(row=>row.to===identity).at(-1),code=/code is (\d{6})/.exec(mail?.text||'')?.[1];assert.ok(code,'fixture code was captured locally');
  await page.locator('#code').fill(code);await page.locator('#email-complete button[type=submit]').click();
 }
 async function savedCode(page){const dialog=page.getByRole('dialog',{name:'Save your Manage recovery code'});await dialog.waitFor({state:'visible'});assert.match(await dialog.getByText('It does not recover your vault or replace your server.',{exact:false}).innerText(),/After signing in to Manage/);assert.equal(await dialog.evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(22, 34, 58)');const code=await dialog.getByLabel('Manage recovery code').inputValue();assert.match(code,/^127V-R1-[A-Za-z0-9_-]{43}$/);await dialog.getByRole('button',{name:'I have saved it'}).click();return code;}
 async function account(page){await page.locator('#portal-account').waitFor({state:'visible'});const state=await page.evaluate(async()=>{const response=await fetch('/api/customer/pqc/status');return response.json()});assert.equal(state.authenticated,true);assert.equal(state.devices.length,1);return state;}
 await signIn(first.page);let recovery=await savedCode(first.page),initial=await account(first.page);
 const storage=await first.page.evaluate(async()=>{const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('127vaults-site-pqc',1);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});const rows=await new Promise((resolve,reject)=>{const request=db.transaction('devices').objectStore('devices').getAll();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});db.close();return rows.map(row=>({version:row.version,extractable:row.wrapKey.extractable,encryptedUnlockBytes:row.ciphertext.length,rootBytes:row.rootEnvelope.length,signerBytes:row.signerEnvelope.length}))});
 assert.deepEqual(storage,[{version:1,extractable:false,encryptedUnlockBytes:80,rootBytes:205,signerBytes:205}]);
 await first.page.reload();assert.equal((await account(first.page)).devices[0],initial.devices[0]);
 await first.page.locator('#portal-logout').click();await first.page.locator('#manage-auth').waitFor({state:'visible'});
 await signIn(first.page);assert.equal((await account(first.page)).devices[0],initial.devices[0]);
 await first.page.getByRole('button',{name:'Sign-in & security',exact:true}).click();
 await first.page.getByRole('heading',{name:'Manage browser recovery'}).waitFor({state:'visible'});await first.page.getByRole('button',{name:'Replace Manage recovery code'}).click();const priorRecovery=recovery;recovery=await savedCode(first.page);assert.notEqual(recovery,priorRecovery);
 const second=await context();await signIn(second.page);
 const recover=second.page.getByRole('dialog',{name:'Recover access to Manage'});await recover.waitFor({state:'visible'});await recover.getByLabel('Manage recovery code').fill(recovery);await recover.getByRole('button',{name:'Recover access',exact:true}).click();
 const nextRecovery=await savedCode(second.page);assert.notEqual(nextRecovery,recovery);const current=await account(second.page);assert.notEqual(current.devices[0],initial.devices[0]);
 assert.equal(await first.page.evaluate(async()=>{return(await fetch('/api/customer/me')).status}),401);
 await first.page.reload();
 const returned=first.page.getByRole('dialog',{name:'Recover access to Manage'});await returned.waitFor({state:'visible'});await returned.getByLabel('Manage recovery code').fill(nextRecovery);await returned.getByRole('button',{name:'Recover access',exact:true}).click();
 await savedCode(first.page);const returnedState=await account(first.page);assert.notEqual(returnedState.devices[0],initial.devices[0]);assert.notEqual(returnedState.devices[0],current.devices[0]);
 assert.equal(await second.page.evaluate(async()=>{return(await fetch('/api/customer/me')).status}),401);
 assert.equal((await local.database.prepare('SELECT count(*) n FROM site_pqc_keys WHERE revoked_at IS NULL').first()).n,1);
 assert.equal((await local.database.prepare('SELECT count(*) n FROM site_pqc_keys WHERE revoked_at IS NOT NULL').first()).n,2);
 const localRecords=await first.page.evaluate(async()=>{const db=await new Promise(resolve=>{const request=indexedDB.open('127vaults-site-pqc',1);request.onsuccess=()=>resolve(request.result)});const count=await new Promise(resolve=>{const request=db.transaction('devices').objectStore('devices').count();request.onsuccess=()=>resolve(request.result)});db.close();return count;});assert.equal(localRecords,1);
 const lostEmail='pqc_lost_'+randomBytes(8).toString('hex')+'@example.invalid';
 assert.equal((await post('public','/api/waitlist',{email:lostEmail,plan:'personal',requestedSeats:3,consent:true,organization:'',website:''})).status,202);
 const lost=await context();let discard=true;
 await lost.page.route('**/api/customer/pqc/complete',async route=>{if(discard){discard=false;const target=new URL(route.request().url()),host=target.host;target.hostname='127.0.0.1';await route.fetch({url:target.href,headers:{...route.request().headers(),host}});await route.abort('failed');}else await route.continue();});
 await signIn(lost.page,lostEmail);await lost.page.waitForFunction(()=>document.getElementById('portal-status').textContent.length>0);
 await lost.page.reload();await account(lost.page);
 await lost.page.getByRole('button',{name:'Sign-in & security',exact:true}).click();await lost.page.locator('#pqc-recovery-rotate').click();await savedCode(lost.page);
 assert.deepEqual(errors,[]);
 const digest=createHash('sha256');for(const path of ['packages/browser-auth/site-pqc-client.mjs','apps/public-intake/cloudflare/site-pqc.mjs','apps/public-intake/cloudflare/customer-portal.mjs','scripts/sites/local.mjs','customer-website/portal-client.mjs','customer-website/passkeys.mjs','customer-website/portal.css','apps/public-intake/cloudflare/customer-passkeys.mjs','apps/web/wasm/vaults_browser_fixture_bg.wasm','scripts/sites/pqc-browser.mjs'])digest.update(path).update(await readFile(path));
 const receipt={checkedAt:new Date().toISOString(),sourceDigest:digest.digest('hex'),browser:'Firefox',checks:['actual production Manage UI email sign-in with local mail capture','automatic ML-DSA enrollment','nonextractable AES key and encrypted unlock storage','page reload retains protected session','logout and fresh primary/PQ sign-in retain the same device','fresh PQ proof replaces recovery code','fresh browser requires recovery','recovery rotates device and recovery code','old browser session revoked','revoked browser recovery creates a fresh signing identity','confirmed recovery clears the prior encrypted record','lost enrollment response resumes and permits PQ-authorized recovery-code replacement'],productionAccounts:false,productionKeys:false,emailsSent:0,externalRequestsAllowed:false};
 receipt.browser=engine; receipt.version=browser.version();
 receipt.sourceDigestAlgorithm='SHA-256';
 if(!args.includes('--no-receipt'))await writeFile(`docs/security/pqc-browser${engine==='Edge'?'-edge':''}-verification.json`,JSON.stringify(receipt,null,2)+'\n');
 console.log(`Actual ${engine} Manage enrollment, repeat sign-in and browser recovery passed.`);
}finally{
 await browser?.close();await local?.close();
 const target=resolve(directory);if(!target.startsWith(resolve(tmpdir())+sep)||!basename(target).startsWith('127v-pqc-browser-'))throw Error('Unsafe fixture cleanup target');
 await rm(target,{recursive:true,force:true});
}
