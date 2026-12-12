import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.VAULTS_PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({headless:true, ...(process.env.VAULTS_BROWSER_EXECUTABLE ? {executablePath:process.env.VAULTS_BROWSER_EXECUTABLE} : {channel:'msedge'})});
const output=fileURLToPath(new URL('../../../.tools/verification/extension-popup-experience', import.meta.url));
await mkdir(output,{recursive:true});
try {
 const page=await browser.newPage({viewport:{width:380,height:600}});
 page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('https://popup.example.test/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  const file=new URL(path==='/'?'../popup.html':'..'+path,import.meta.url);
  await route.fulfill({body:await readFile(file),contentType:path.endsWith('.mjs')?'text/javascript':path.endsWith('.css')?'text/css':path.endsWith('.svg')?'image/svg+xml':'text/html'});
 });
 await page.addInitScript(()=>{
  window.fixtureUnlocked=false;
  window.fixtureSourcesReady=new Promise(done=>{window.releaseFixtureSources=done;});
  window.chrome={storage:{local:{async get(){return {passkeysAllSites:true};}}},permissions:{async contains(){return true;}},tabs:{async query(){return [{id:1,url:window.fixturePageUrl || 'https://example.test/login'}];}},scripting:{async getRegisteredContentScripts(){return [{id:'passkey-bridge-all',world:'ISOLATED',matches:['https://*/*']},{id:'passkey-page-all',world:'MAIN',matches:['https://*/*']}];}},runtime:{async sendMessage(message){
   if(message.kind==='passkey.pending')await window.fixturePasskeyReady;
   if(message.kind==='passkey.pending')return {requests:[]};
   if(message.kind==='connector.request'){
    const request=message.request;window.lastConnectorAction=request.action;
    if(request.action==='sources')await window.fixtureSourcesReady;
    if(request.action==='sources')return {ok:true,value:{sources:[{id:'desktop',configured:true,active:window.fixtureUnlocked,online:true,sync:{lastVerifiedSyncAt:1793090000}}]}};
    if(request.action==='open.desktop')return {ok:true,value:{opened:true}};
    if(request.action==='get') { window.unexpectedFill = true; throw Error('Focus must not fetch credentials'); }
    if(request.action==='lock') { window.fixtureUnlocked=false; return {ok:true,value:{locked:true}}; }
    if(request.action==='list' && window.fixtureUnlocked && window.fixtureAccounts) return {ok:true,value:window.fixtureAccounts};
    if(request.action==='list')return window.fixtureUnlocked?{ok:true,value:window.fixtureNoItems?[]:[{itemId:'fixture',title:'Example login',username:'alice',website:window.fixtureWebsite || 'https://example.test'}]}:{ok:false,error:'locked'};
    if(request.action==='passkey.list')await window.fixturePasskeyReady;
    if(request.action==='passkey.list')return {ok:true,value:window.fixtureKeys || []};
   }
   throw Error('Unexpected popup request');
  }}};
  window.chrome.tabs.get = async id => ({id,url:window.fixturePageUrl});
  window.chrome.scripting.executeScript = async ({target}) => {
    if (!target.allFrames) {
      window.unexpectedFill = true;
      throw Error('A cancelled form choice cannot inject a fill.');
    }
    return [0,1].map(frameId => ({
      frameId, result:{eligible:true,frameOrigin:'https://example.test',focused:frameId===1},
    }));
  };
 });
 await page.goto('https://popup.example.test/');
 await page.locator('#loading-view').waitFor({state:'visible'});
 const loadingSource=await page.locator('#change-source').boundingBox();
 assert.equal(await page.locator('#change-source').getAttribute('title'),'Change source');
 await page.screenshot({path:join(output,'loading.png')});
 await page.evaluate(()=>window.releaseFixtureSources());
 await page.locator('#unlock-desktop').waitFor({state:'visible'});
 assert.equal(await page.locator('#source-select').isVisible(),false);
 assert.equal(await page.locator('#disable-passkeys').isVisible(),false);
 assert.equal(await page.locator('#settings').isVisible(),false);
 const lockedSource=await page.locator('#change-source').boundingBox();
 assert.equal(lockedSource.x,loadingSource.x);
 assert.equal(lockedSource.x,await page.locator('.footer-icons').evaluate(node=>node.getBoundingClientRect().left));
 assert.equal(await page.locator('#lock-vault').isVisible(),false);
 await page.screenshot({path:join(output,'locked.png')});
 await page.locator('#unlock-desktop').click();
 assert.equal(await page.evaluate(()=>window.lastConnectorAction),'open.desktop');
 await page.locator('#change-source').click();
 assert.equal(await page.locator('#source-select').isVisible(),true);
 await page.evaluate(()=>{window.fixtureUnlocked=true;window.fixturePasskeyReady=new Promise(done=>{window.releaseFixturePasskeys=done;});window.fixtureSourcesReady=new Promise(done=>{window.releaseFixtureSources=done;});});
 await page.locator('#refresh-sources').click();
 await page.locator('#loading-view').waitFor({state:'visible'});
 for(const id of ['locked-view','results','status','source-controls','source-badge','lock-vault','extension-settings']) assert.equal(await page.locator('#'+id).isVisible(),false,id+' must disappear while checking');
 await page.screenshot({path:join(output,'refresh-loading.png')});
 await page.evaluate(()=>window.releaseFixtureSources());
 await page.locator('#items .item').waitFor({state:'visible'});
 await page.locator('#change-source').click();
 assert.equal(await page.locator('#source-badge').innerText(),'Desktop');
 assert.equal(await page.locator('#disable-passkeys').isVisible(),false);
 assert.equal(await page.locator('#source-select').isVisible(),false);
 assert.equal(await page.locator('#lock-vault').isVisible(),true);
 const lock=await page.locator('#lock-vault').boundingBox(),source=await page.locator('#change-source').boundingBox();
 assert.equal(lock.y,source.y); assert(source.x>lock.x); assert.equal(lock.x,lockedSource.x); assert.equal(source.x,lock.x+lock.width+6);
 assert.equal(await page.locator('#loading-view').isVisible(),false);
 // Ancillary passkey work is still pending: sign-ins must already be usable.
 await page.evaluate(()=>window.releaseFixturePasskeys());
 await page.screenshot({path:join(output,'unlocked.png')});
 await page.locator('#extension-settings>summary').click();
 assert.equal(await page.locator('#disable-passkeys').isVisible(),true);
 await page.locator('#change-source').click();
 assert.equal(await page.locator('#settings').isVisible(),true);
 await page.evaluate(()=>{window.fixtureNoItems=true;});
 await page.locator('#refresh-sources').click();
 await page.waitForFunction(()=>document.querySelector('#result-count').textContent==='No sign-ins for this site. Check your vault source.');
 assert.equal((await page.locator('#change-source').boundingBox()).x,source.x);
 await page.evaluate(()=>{window.fixtureNoItems=false;window.fixturePageUrl='https://www.twilio.com/login';window.fixtureWebsite='twilio.com';});
 await page.locator('#refresh-sources').click();
 await page.locator('#items .item').waitFor({state:'visible'});
 assert.equal(await page.locator('#site').innerText(),'www.twilio.com');
 assert.equal(await page.locator('#status').innerText(),'');
 // Identical visible accounts must remain distinct after local filtering.
 const accounts = [
  {itemId:'one',vaultId:'v1',vaultCode:'V-0000000001',itemCode:'I-0000000001',title:'Account',username:'Zoe',website:'example.test'},
  {itemId:'two',vaultId:'v2',vaultCode:'V-0000000002',itemCode:'I-0000000002',title:'Account',username:'Zoe',website:'example.test'},
  {itemId:'three',vaultId:'v1',title:'Work',username:'Alice',website:'https://example.test'},
  {itemId:'four',vaultId:'v3',title:'Account',username:'Zoe',website:'https://other.example.test'},
 ];
 const keys = [
  {itemId:'one',vaultId:'v1',title:'Login',vaultName:'Shared',metadata:{displayName:'Alice',username:'alice',rpId:'example.test'},sync:{pending:true}},
  {itemId:'two',vaultId:'v2',title:'Login',vaultName:'Home',metadata:{displayName:'Bob',username:'bob',rpId:'example.test'},sync:{pending:false}},
 ];
 await page.evaluate(({accounts,keys})=>{
   window.fixturePageUrl='https://example.test/login';
   window.fixtureAccounts=accounts;
   window.fixtureKeys=keys;
 },{accounts,keys});
 await page.locator('#refresh-sources').click();
 await page.waitForFunction(()=>document.querySelectorAll('#items .item').length===5);
 await page.locator('#change-source').click();
 const search=page.locator('#search'), entries=page.locator('#items .item');
 assert.equal(await page.locator('#result-count').innerText(),'3 passwords / 2 passkeys');
 assert.equal(await page.locator('.account-reference').count(),2);
 assert.match(await entries.nth(1).innerText(), /V-0000000002/);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
 await page.screenshot({path:join(output,'accounts.png')});
 await search.fill('shared alice');
 assert.equal(await entries.count(),1);
 assert.match(await entries.first().innerText(),/Waiting to sync/);
 await page.locator('#search-field').selectOption('username');
 assert.equal(await entries.count(),0);
 assert.match(await page.locator('#result-count').innerText(),/No matches/);
 await page.locator('#clear-search').click();
 assert.ok(await search.evaluate(input=>input===document.activeElement));
 await page.locator('#credential-kind').selectOption('pending');
 assert.equal(await entries.count(),1);
 await page.locator('#credential-kind').selectOption('login');
 assert.equal(await entries.count(),3);
 await page.locator('#account-order').click();
 assert.match(await entries.first().innerText(),/Alice/);
 await search.focus();
 await search.press('ArrowDown');
 assert.ok(await entries.first().evaluate(node=>node===document.activeElement));
 assert.ok(!await page.evaluate(()=>window.unexpectedFill));
 await entries.first().click();
 const cancel = page.getByRole('button',{name:'Cancel fill'});
 await cancel.waitFor();
 assert.ok(await cancel.evaluate(node => node === document.activeElement));
 await page.keyboard.press('Escape');
 await page.locator('#frames').waitFor({state:'hidden'});
 assert.ok(await entries.first().evaluate(node=>node===document.activeElement));
 assert.ok(!await page.evaluate(()=>window.unexpectedFill));
 await entries.first().click();
 await cancel.click();
 assert.ok(!await page.evaluate(()=>window.unexpectedFill));
 await entries.first().click();
 await cancel.waitFor();
 await page.evaluate(()=>{window.staleFrameChoice=document.querySelector('#frames button');});
 await search.fill('Zoe');
 assert.equal(await page.locator('#frames').isVisible(),false);
 await page.evaluate(()=>window.staleFrameChoice.click());
 assert.ok(!await page.evaluate(()=>window.unexpectedFill));
 await page.locator('#lock-vault').click();
 await page.locator('#results').waitFor({state:'hidden'});
 assert.equal(await search.inputValue(),'');
 assert.equal(await entries.count(),0);
 assert.equal(await page.locator('#credential-kind').inputValue(),'all');
 assert.deepEqual(errors,[]);
 console.log('Popup smoke passed: locked CTA, native open action, source disclosure, unlocked results, secondary passkey settings. Screenshots: '+output);
} finally {await browser.close();}
