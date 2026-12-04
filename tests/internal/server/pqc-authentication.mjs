// Called only by the disposable HTTPS/PostgreSQL transport fixture.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { OpaqueAdapter, RegistrationAdapter } from '../../../apps/server/src/opaque-adapter.mjs';

const require=createRequire(import.meta.url),pg=createRequire(new URL('../../../apps/server/package.json',import.meta.url))('pg');
const b64=value=>Buffer.from(value).toString('base64url'),un=value=>Buffer.from(value,'base64url');
const uuid=value=>{const h=Buffer.from(value).toString('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`};
export async function browserAuthentication(page,{dbPort,password,port,browser='Firefox'}) {
  const pool=new pg.Pool({host:'127.0.0.1',port:Number(dbPort),database:'vaults_experimental',user:'vaults',password,max:2});
  const wasm=require('../../../apps/server/wasm-auth/vaults_browser_fixture.cjs'),core=new wasm.ExperimentalEcf1Core();
  try {
    const tenant=(await pool.query('SELECT id FROM vaults.installation')).rows[0].id;
    const setup=(await pool.query('SELECT setup_bytes FROM vaults.opaque_server_setup WHERE tenant_id=$1',[tenant])).rows[0].setup_bytes;
    const accountId=randomUUID(),deviceId=randomUUID(),username='pqc_'+randomBytes(8).toString('hex');
    const master=randomBytes(32).toString('hex'),secret=randomBytes(32),origin='https://127.0.0.1:'+port;
    const publicKey=await page.evaluate(async({username,accountId,deviceId})=>{
      const keys=await crypto.subtle.generateKey('Ed25519',false,['sign','verify']);
      const encode=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
      const publicKey=encode(new Uint8Array(await crypto.subtle.exportKey('raw',keys.publicKey)));
      const database=await new Promise((resolve,reject)=>{const request=indexedDB.open('127vaults-mvp',1);request.onupgradeneeded=()=>request.result.createObjectStore('identity');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
      await new Promise((resolve,reject)=>{const tx=database.transaction('identity','readwrite');tx.objectStore('identity').put({username,accountId,deviceId,privateKey:keys.privateKey,publicKey},'active');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)});
      database.close();return publicKey;
    },{username,accountId,deviceId});
    const opaque=new OpaqueAdapter(wasm.ExperimentalOpaqueBridge);
    const registration=new RegistrationAdapter({opaque,setup,installation:tenant,serverPublicKey:Buffer.from(wasm.ExperimentalOpaqueBridge.server_public_key(setup)),tokenKey:randomBytes(32),origin,authorizeStart:async()=>true});
    const step=wasm.ExperimentalOpaqueBridge.client_registration_start(secret,Buffer.from(master));
    const prepared=await registration.startRotation({accountId,deviceId,request:b64(step.message())},{purpose:'password-rotation',credentialEpoch:1});
    const record=Buffer.from(wasm.ExperimentalOpaqueBridge.client_registration_finish(step.state(),secret,Buffer.from(master),un(prepared.response),un(prepared.binding)));step.free();
    const template=Buffer.alloc(77);template[0]=1;Buffer.from(tenant.replaceAll('-',''),'hex').copy(template,1);Buffer.from(accountId.replaceAll('-',''),'hex').copy(template,17);template.writeUInt32BE(1,65);template.writeBigUInt64BE(1n,69);
    const root=core.create_root(template,Buffer.from(master),secret),directory=Buffer.from(core.create_empty_directory(root));
    await pool.query("INSERT INTO vaults.accounts(tenant_id,id,username,display_name,email,server_role,enrollment_state) VALUES($1,$2,$3,'PQ Browser Fixture','fixture@example.invalid','owner','active')",[tenant,accountId,username]);
    await pool.query('INSERT INTO vaults.authentication_credentials(tenant_id,account_id,opaque_record,wrapped_root_descriptor,wrapped_root_envelope) VALUES($1,$2,$3,$4,$5)',[tenant,accountId,record,Buffer.from(root.context()),Buffer.from(root.envelope())]);
    await pool.query('INSERT INTO vaults.devices(tenant_id,account_id,id,signing_public_key,credential_epoch,credential_epoch_seen) VALUES($1,$2,$3,$4,1,1)',[tenant,accountId,deviceId,un(publicKey)]);
    await pool.query('INSERT INTO vaults.private_directories(tenant_id,account_id,revision,directory) VALUES($1,$2,$3,$4)',[tenant,accountId,uuid(directory.subarray(36,52)),directory]);
    await page.goto(origin+'/');
    let provisionalAccessChecked = false;
    await page.route('**/api/v1/devices/pqc/start', async route => {
      assert.equal(await page.evaluate(async () => (await fetch('/api/v1/vaults')).status), 403);
      provisionalAccessChecked = true;
      await route.continue();
    });
    await page.waitForFunction(username=>document.getElementById('state')?.textContent==='Locked' && document.getElementById('username')?.value===username,username).catch(async error=>{
      console.error('Disposable browser startup:',await page.evaluate(()=>({state:document.getElementById('state')?.textContent,message:document.getElementById('message')?.textContent,hasControls:!!document.getElementById('login-next')?.onclick,secureContext:isSecureContext})));
      throw error;
    });
    if (await page.locator('#username').isVisible()) {
      await page.locator('#username').fill(username);
      await page.locator('#login-next').click();
    }
    await page.locator('#master').waitFor({state:'visible'});
    await page.evaluate(({master,secret})=>{document.getElementById('master').value=master;document.getElementById('secret').value=secret},{master,secret:secret.toString('hex')});
    await page.locator('#login').click();
    await page.waitForFunction(()=>document.getElementById('state')?.textContent==='Unlocked',null,{timeout:30000});
    const state=(await pool.query('SELECT pqc_authenticated,revoked_at FROM vaults.sessions WHERE tenant_id=$1 AND device_id=$2 ORDER BY created_at',[tenant,deviceId])).rows;
    assert.equal(state.filter(row=>row.revoked_at===null).length,1);
    assert.equal(state.at(-1).pqc_authenticated,true);
    assert.equal(provisionalAccessChecked, true);
    assert.ok(state.some(row=>!row.pqc_authenticated&&row.revoked_at));
    assert.equal((await pool.query('SELECT generation FROM vaults.device_pqc_keys WHERE tenant_id=$1 AND device_id=$2',[tenant,deviceId])).rows[0].generation,'1');
    await page.evaluate(()=>document.getElementById('lock').click());
    await page.waitForFunction(()=>document.getElementById('state')?.textContent!=='Unlocked');
    if(await page.locator('#login-next').isVisible())await page.locator('#login-next').click();
    await page.locator('#master').waitFor({state:'visible'});
    await page.evaluate(({master,secret})=>{document.getElementById('master').value=master;document.getElementById('secret').value=secret},{master,secret:secret.toString('hex')});
    await page.locator('#login').click();
    await page.waitForFunction(()=>document.getElementById('state')?.textContent==='Unlocked',null,{timeout:30000});
    assert.equal((await pool.query('SELECT generation FROM vaults.device_pqc_keys WHERE tenant_id=$1 AND device_id=$2',[tenant,deviceId])).rows[0].generation,'1');
    await page.evaluate(()=>document.getElementById('lock').click());secret.fill(0);
    await mkdir(new URL('../../../.tools/verification/pqc-continuation/',import.meta.url),{recursive:true});
    await writeFile(new URL(`../../../.tools/verification/pqc-continuation/actual-${browser.toLowerCase().replaceAll(' ','-')}-authentication.json`,import.meta.url),JSON.stringify({
      checkedAt:new Date().toISOString(),browser,checks:['actual production app over trusted fixture HTTPS',
        'reviewed OPAQUE registration and root fixture against disposable PostgreSQL',
        'automatic encrypted-seed staging and PQ enrollment','classical session revoked',
        'two-proof sign-in reaches unlocked vault','lock and repeated two-proof unlock retain the same generation'],
      activePqSessions:1,signingKeyGeneration:1,liveAccounts:false,productionKeys:false,emailsSent:0},null,2)+'\n');
    console.log(`Actual ${browser} app: automatic PQ enrollment, revoked classical session, two-proof login, lock and repeat unlock passed.`);
  } finally {core.lock();core.free();await pool.end();}
}
