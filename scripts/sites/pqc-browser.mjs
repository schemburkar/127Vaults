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
const engines = { '--edge': 'Edge', '--chromium': 'Chromium', '--firefox': 'Firefox' };
const selections = args.filter(arg => Object.hasOwn(engines, arg));
if (args.some(arg => !Object.hasOwn(engines, arg) && arg !== '--no-receipt') || new Set(args).size !== args.length || selections.length > 1) {
  throw Error('Usage: node scripts/sites/pqc-browser.mjs [--edge|--chromium|--firefox] [--no-receipt]');
}
const engine = engines[selections[0]] ?? 'Firefox';
const executablePath = process.env.VAULTS_BROWSER_EXECUTABLE;
const directory=await mkdtemp(join(tmpdir(),'127v-pqc-browser-'));
let local,browser;
async function port(){const server=createServer();await new Promise(done=>server.listen(0,'127.0.0.1',done));const port=server.address().port;await new Promise(done=>server.close(done));return port;}
try{
 const origins={public:`http://localhost:${await port()}`,admin:`http://admin.localhost:${await port()}`,customer:`http://manage.localhost:${await port()}`};
 local=await createLocalSites({directory,origins});await local.listen();
 const post=(surface,path,value,headers={})=>local.request(surface,path,{method:'POST',headers:{Origin:origins[surface],'Content-Type':'application/json',...headers},body:JSON.stringify(value)});
 const email='pqc_'+randomBytes(8).toString('hex')+'@example.invalid';
 assert.equal((await post('public','/api/waitlist',{email,plan:'personal',requestedSeats:3,consent:true,organization:'',website:''})).status,202);
 browser = engine === 'Firefox' ? await playwright.firefox.launch({ headless: true })
   : await playwright.chromium.launch({ headless: true, ...(engine === 'Edge' ? { channel: 'msedge' } : { executablePath }) });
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
 async function savedCode(page){const dialog=page.getByRole('dialog',{name:'Save your Manage recovery code'});await dialog.waitFor({state:'visible'});assert.equal(await dialog.evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(22, 34, 58)');const code=await dialog.getByLabel('Manage recovery code').inputValue();assert.match(code,/^127V-R1-[A-Za-z0-9_-]{43}$/);await dialog.getByRole('button',{name:'Continue without saving'}).click();return code;}
 async function account(page,count=1){await page.locator('#portal-account').waitFor({state:'visible'});const state=await page.evaluate(async()=>{const response=await fetch('/api/customer/pqc/status');return response.json()});assert.equal(state.authenticated,true);assert.equal(state.devices.length,count);return state;}
 await signIn(first.page);const initial=await account(first.page);
 assert.equal(await first.page.getByRole('dialog').count(),0,'sign-in does not force recovery-code acknowledgement');
 await first.page.reload();assert.equal((await account(first.page)).devices[0],initial.devices[0]);
 await first.page.locator('#portal-logout').click();await first.page.locator('#manage-auth').waitFor({state:'visible'});
 await signIn(first.page);await account(first.page);
 await first.page.getByRole('button',{name:'Sign-in & security',exact:true}).click();
 await first.page.locator('#pqc-recovery-rotate').click();await savedCode(first.page);
 if(engine!=='Firefox'){
  const cdp=await first.context.newCDPSession(first.page);await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  await first.page.locator('#passkey-compatibility').selectOption('legacy');await first.page.locator('#passkey-name').fill('Disposable legacy passkey');await first.page.locator('#passkey-add button[type=submit]').click();
  await first.page.getByText('Passkey added. You can use it next time you sign in.',{exact:true}).waitFor();
  await first.page.locator('#portal-logout').click();await first.page.locator('#passkey-login').click();await account(first.page);
 }
 const second=await context();await signIn(second.page);await account(second.page,2);
 assert.equal(await second.page.getByRole('dialog').count(),0,'new browser can sign in without a recovery code');
 assert.equal(await first.page.evaluate(async()=>(await fetch('/api/customer/me')).status),200,'existing browser remains trusted');
 assert.equal((await local.database.prepare('SELECT count(*) n FROM site_pqc_keys WHERE revoked_at IS NULL').first()).n,2);
 assert.equal((await local.database.prepare('SELECT count(*) n FROM site_pqc_keys WHERE revoked_at IS NOT NULL').first()).n,0);
 const lostEmail='pqc_lost_'+randomBytes(8).toString('hex')+'@example.invalid';
 assert.equal((await post('public','/api/waitlist',{email:lostEmail,plan:'personal',requestedSeats:3,consent:true,organization:'',website:''})).status,202);
 const lost=await context();let discard=true;
 await lost.page.route('**/api/customer/pqc/complete',async route=>{if(discard){discard=false;const target=new URL(route.request().url()),host=target.host;target.hostname='127.0.0.1';await route.fetch({url:target.href,headers:{...route.request().headers(),host}});await route.abort('failed');}else await route.continue();});
 await signIn(lost.page,lostEmail);await lost.page.waitForFunction(()=>document.getElementById('portal-status').textContent.length>0);
 await lost.page.reload();await account(lost.page);
 await lost.page.getByRole('button',{name:'Sign-in & security',exact:true}).click();await lost.page.locator('#pqc-recovery-rotate').click();await savedCode(lost.page);
 assert.deepEqual(errors,[]);
 const digest=createHash('sha256');for(const path of ['packages/browser-auth/site-pqc-client.mjs','apps/public-intake/cloudflare/site-pqc.mjs','apps/public-intake/cloudflare/customer-portal.mjs','scripts/sites/local.mjs','customer-website/portal-client.mjs','customer-website/passkeys.mjs','customer-website/portal.css','apps/public-intake/cloudflare/customer-passkeys.mjs','apps/web/wasm/vaults_browser_fixture_bg.wasm','scripts/sites/pqc-browser.mjs'])digest.update(path).update(await readFile(path));
 const receipt={checkedAt:new Date().toISOString(),sourceDigest:digest.digest('hex'),browser:engine,checks:['actual Manage UI email sign-in with local mail capture','automatic ML-DSA enrollment without recovery acknowledgement','reload and repeat sign-in retain the device','optional PQ-authorized recovery-code replacement','new browser signs in without recovery and preserves prior devices','lost enrollment response resumes',...(engine!=='Firefox'?['actual WebAuthn legacy registration and passkey sign-in using a disposable virtual authenticator']:[])],productionAccounts:false,productionKeys:false,emailsSent:0,externalRequestsAllowed:false};
 receipt.browser=engine; receipt.version=browser.version();
 receipt.sourceDigestAlgorithm='SHA-256';
 if(!args.includes('--no-receipt'))await writeFile(`docs/security/pqc-browser${engine==='Firefox'?'':'-'+engine.toLowerCase()}-verification.json`,JSON.stringify(receipt,null,2)+'\n');
 console.log(`Actual ${engine} Manage enrollment, regular sign-in and optional browser recovery passed.`);
}finally{
 await browser?.close();await local?.close();
 const target=resolve(directory);if(!target.startsWith(resolve(tmpdir())+sep)||!basename(target).startsWith('127v-pqc-browser-'))throw Error('Unsafe fixture cleanup target');
 await rm(target,{recursive:true,force:true});
}
