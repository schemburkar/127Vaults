// Synthetic account provisioning only; all acceptance traffic uses native Session.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createPrivateKey,createPublicKey,createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {OpaqueAdapter,RegistrationAdapter} from '../../../apps/server/src/opaque-adapter.mjs';
const require=createRequire(import.meta.url),pg=createRequire(new URL('../../../apps/server/package.json',import.meta.url))('pg');
const b64=value=>Buffer.from(value).toString('base64url'),un=value=>Buffer.from(value,'base64url');
const uuid=value=>{const h=Buffer.from(value).toString('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`};
export async function nativeOperation({dir,dbPort,password,port,vaultKeys=false,serverEnv,restartClassical}) {
 const run=promisify(execFile);
 await run('cargo',['build','--locked','--offline','-p','vaults-cli','--bin','127vaults'],{windowsHide:true,timeout:180000});
 const metadata=JSON.parse((await run('cargo',['metadata','--offline','--no-deps','--format-version','1'],{windowsHide:true})).stdout);
 const binary=join(metadata.target_directory,'debug',process.platform==='win32'?'127vaults.exe':'127vaults');
 const pool=new pg.Pool({host:'127.0.0.1',port:Number(dbPort),database:'vaults_experimental',user:'vaults',password,max:2});
 const wasm=require('../../../apps/server/wasm-auth/vaults_browser_fixture.cjs'),core=new wasm.ExperimentalEcf1Core();
 try {
  const tenant=(await pool.query('SELECT id FROM vaults.installation')).rows[0].id;

  const accountId=randomUUID(),deviceId=randomUUID(),username='tls_'+randomBytes(10).toString('hex'),secret=randomBytes(32),master=randomBytes(32).toString('hex'),seed=randomBytes(32),origin=`https://127.0.0.1:${port}`;
  const key=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),seed]),format:'der',type:'pkcs8'});
  if(vaultKeys){
    assert.equal((await pool.query('SELECT count(*)::int n FROM vaults.accounts')).rows[0].n,0);
    const {setupOwner}=await import('./pqc-owner-setup.mjs');
    await setupOwner({run,serverEnv,dir,origin,tenant,accountId,deviceId,username,secret,master,key,wasm,core});
  } else {
    const setup=(await pool.query('SELECT setup_bytes FROM vaults.opaque_server_setup')).rows[0].setup_bytes;
  const registration=new RegistrationAdapter({opaque:new OpaqueAdapter(wasm.ExperimentalOpaqueBridge),setup,installation:tenant,serverPublicKey:Buffer.from(wasm.ExperimentalOpaqueBridge.server_public_key(setup)),tokenKey:randomBytes(32),origin});
  const step=wasm.ExperimentalOpaqueBridge.client_registration_start(secret,Buffer.from(master));
  const prepared=await registration.startRotation({accountId,deviceId,request:b64(step.message())},{purpose:'password-rotation',credentialEpoch:1});
  const record=Buffer.from(wasm.ExperimentalOpaqueBridge.client_registration_finish(step.state(),secret,Buffer.from(master),un(prepared.response),un(prepared.binding)));step.free();
  const template=Buffer.alloc(77);template[0]=1;Buffer.from(tenant.replaceAll('-',''),'hex').copy(template,1);Buffer.from(accountId.replaceAll('-',''),'hex').copy(template,17);template.writeUInt32BE(1,65);template.writeBigUInt64BE(1n,69);
  const root=core.create_root(template,Buffer.from(master),secret),directory=Buffer.from(core.create_empty_directory(root));
  await pool.query("INSERT INTO vaults.accounts(tenant_id,id,username,display_name,email,server_role,enrollment_state) VALUES($1,$2,$3,'Synthetic TLS Account','tls@example.invalid','owner','active')",[tenant,accountId,username]);
  await pool.query('INSERT INTO vaults.authentication_credentials(tenant_id,account_id,opaque_record,wrapped_root_descriptor,wrapped_root_envelope) VALUES($1,$2,$3,$4,$5)',[tenant,accountId,record,Buffer.from(root.context()),Buffer.from(root.envelope())]);
  await pool.query('INSERT INTO vaults.devices(tenant_id,account_id,id,signing_public_key,credential_epoch,credential_epoch_seen) VALUES($1,$2,$3,$4,1,1)',[tenant,accountId,deviceId,createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32)]);
  await pool.query('INSERT INTO vaults.private_directories(tenant_id,account_id,revision,directory) VALUES($1,$2,$3,$4)',[tenant,accountId,uuid(directory.subarray(36,52)),directory]);
  }
  const rootBefore=(await pool.query('SELECT wrapped_root_descriptor,wrapped_root_envelope FROM vaults.authentication_credentials WHERE tenant_id=$1 AND account_id=$2',[tenant,accountId])).rows[0];
  await writeFile(join(dir,'native-account.json'),JSON.stringify({tenant,deviceId,username,secret:secret.toString('hex'),password:master,seed:b64(seed),origin}),{mode:0o600,flag:'wx'});
  const itemSecret=randomBytes(32).toString('hex');
  const credentials=JSON.parse(await readFile(join(dir,'native-account.json'),'utf8'));
  credentials.itemSecret=itemSecret;await writeFile(join(dir,'native-account.json'),JSON.stringify(credentials),{mode:0o600});
  const snapshot=async()=> (await pool.query('SELECT logical_revision,index_envelope,body_envelope FROM vaults.private_items WHERE tenant_id=$1 ORDER BY item_id',[tenant])).rows;
  const testNamespace='tls-'+randomBytes(10).toString('hex');
  let switched=false,transition,before;
  const output=await new Promise((done,reject)=>{
   const child=spawn('cargo',['test','--locked','--offline','-p','vaults-cli','--lib','tls_operation_test::authenticated_operation_and_same_profile_downgrade','--','--exact','--ignored','--nocapture'],{env:{...process.env,PQC_FIXTURE_VAULT_KEYS:vaultKeys?'1':'0',PQC_FIXTURE_PROFILE:dir,PQC_FIXTURE_CLIENT_BIN:binary,VAULTS_NAMESPACE:'test',VAULTS_TEST_INSTANCE:testNamespace},windowsHide:true,stdio:['ignore','pipe','pipe']});
   let output='';const timer=setTimeout(()=>{child.kill();reject(Error('Native operation timed out'))},180000);
   for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{
    output=(output+chunk).slice(-64000);
    if(!switched&&output.includes('PQC_AUTHENTICATED_OPERATION_SUCCEEDED')){
     switched=true;transition=snapshot().then(rows=>{before=rows;assert.equal(rows.length,1);assert.equal(rows[0].body_envelope.includes(Buffer.from(itemSecret)),false);return restartClassical()}).then(()=>writeFile(join(dir,'classical-ready'),'ready',{flag:'wx'}));
     transition.catch(error=>{child.kill();reject(error)});
    }
   });
   child.on('error',error=>{clearTimeout(timer);reject(error)});child.on('exit',code=>{clearTimeout(timer);Promise.resolve(transition).then(()=>code===0?done(output):reject(Error(output)),reject)});
  });
  assert.match(output,/1 passed/);assert.match(output,/PQC_CLASSICAL_REJECTED:.*required hybrid PQ TLS/);
  assert.deepEqual(await snapshot(),before,'Rejected TLS must not mutate a vault item');
  if(vaultKeys) {
    assert.deepEqual((await pool.query('SELECT wrapped_root_descriptor,wrapped_root_envelope FROM vaults.authentication_credentials WHERE tenant_id=$1 AND account_id=$2',[tenant,accountId])).rows[0],rootBefore,'Pairing/recovery must preserve the original wrapped root');
    assert.match(output,/PQC_VAULT_KEYS_PAIR_SYNC_RECOVER_READ_SUCCEEDED/);
    const state=(await pool.query("SELECT lifecycle_status,count(*)::int n FROM vaults.devices WHERE tenant_id=$1 AND account_id=$2 GROUP BY lifecycle_status",[tenant,accountId])).rows;
    assert.equal(state.find(row=>row.lifecycle_status==='active')?.n,2);
    assert.equal(state.find(row=>row.lifecycle_status==='revoked')?.n,1);
  }
  return {vaultKeyPairingAndRecovery:vaultKeys,clientOutput:output,binarySha256:createHash('sha256').update(await readFile(binary)).digest('hex'),build:'cargo build --locked --offline -p vaults-cli --bin 127vaults; default features; Windows x64 debug build',testNamespace:'test-'+testNamespace,checks:['shipping CLI binary and unlock agent authentication/PQ enrollment','encrypted item write and read after deleting local replicas','same profile rejects classical-only server with identical certificate and endpoint',...(vaultKeys?['second clean native profile pairs through registered device approval and reads synced item','lost second device is revoked and profile erased; fresh recipient recovers through surviving device and reads original item','wrong installation and recipient plus reused approval rejected; wrong account secret cannot open local encrypted cache']:[])]};
 } finally {core.lock();core.free();await pool.end();}
}
