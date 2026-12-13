import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { get, request } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const vaultKeys=process.argv.includes('--vault-keys');
const operation = process.argv.includes('--operation') || vaultKeys;
if(operation && process.argv.slice(2).some(arg=>!['--operation','--vault-keys'].includes(arg))) throw Error('--operation is a standalone direct-route acceptance');
const classicalOnly = process.argv.includes('--classical-server');
const nativeCompatibility = process.argv.includes('--native-compatibility');
const classicalCertificate = process.argv.includes('--classical-certificate') || process.argv.includes('--firefox') || process.argv.includes('--edge') || nativeCompatibility;
const expectNativeReject = !nativeCompatibility && classicalOnly;
const dir = await mkdtemp(join(tmpdir(), '127vaults-pqc-'));
const file = name => join(dir, name);
const db = 'pqc-' + randomBytes(12).toString('hex');
const ssl = args => run(process.env.OPENSSL_BIN || 'openssl', args, { cwd: dir, windowsHide: true });
let child, created = false;
try {
  const password = randomBytes(32).toString('hex');
  for (const [name, bytes] of Object.entries({ password, readiness: randomBytes(32).toString('hex'),
    token: randomBytes(32), checkpoint: randomBytes(32) })) {
    await writeFile(file(name), bytes, {mode:0o600});
  }
  const ec = classicalCertificate ? ['-newkey','ec','-pkeyopt','ec_paramgen_curve:P-384','-nodes'] : ['-newkey','ML-DSA-65','-nodes'];
  await ssl(['req','-x509',...ec,'-subj','/CN=Fixture CA','-days','1','-addext','basicConstraints=critical,CA:TRUE','-keyout','ca.key','-out','installation-ca.pem']);
  await ssl(['req','-new',...ec,'-subj','/CN=loopback','-keyout','leaf.key','-out','leaf.csr']);
  await writeFile(file('extensions'),'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n');
  await ssl(['x509','-req','-in','leaf.csr','-CA','installation-ca.pem','-CAkey','ca.key','-CAcreateserial','-days','1','-extfile','extensions','-out','leaf.pem']);
  await run('podman',['run','--detach','--pull=never','--name',db,'--tmpfs','/var/lib/postgresql/data','-p','127.0.0.1::5432',
    '-e','POSTGRES_PASSWORD','-e','POSTGRES_DB=vaults_experimental','-e','POSTGRES_USER=vaults','docker.io/library/postgres:17-bookworm'],
    { env:{...process.env, POSTGRES_PASSWORD:password} });
  created = true;
  const binding = (await run('podman',['port',db,'5432/tcp'])).stdout.trim();
  const dbPort = /^127\.0\.0\.1:(\d+)$/.exec(binding)[1];
  for (let attempt=0; ; attempt++) {
    try { await run('podman',['exec',db,'pg_isready','-h','127.0.0.1','-U','vaults']); break; }
    catch (error) { if (attempt === 30) throw error; await delay(500); }
  }
  const listener = createServer();
  await new Promise(done => listener.listen(0,'127.0.0.1',done));
  const port = listener.address().port;
  await new Promise(done => listener.close(done));
  const env = { PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, PORT:String(port), VAULTS_EXPERIMENTAL:'1',
    VAULTS_TLS_CERT:file('leaf.pem'), VAULTS_TLS_KEY:file('leaf.key'), VAULTS_DATABASE_PORT:dbPort,
    VAULTS_DATABASE_HOST:'127.0.0.1', VAULTS_DATABASE_PASSWORD_FILE:file('password'), VAULTS_READINESS_TOKEN_FILE:file('readiness'),
    VAULTS_TOKEN_KEY_FILE:file('token'), VAULTS_CHECKPOINT_KEY_FILE:file('checkpoint'),
    VAULTS_OPAQUE_NODE_MODULE:resolve('apps/server/wasm-auth/vaults_browser_fixture.cjs') };
  if (process.argv.includes('--authenticate') || operation) {
    if (!operation && !process.argv.includes('--firefox') && !process.argv.includes('--edge')) throw Error('--authenticate requires --firefox or --edge');
    const provisioned = await run(process.execPath,['apps/server/src/entry.mjs','provision','initialize'],{env,windowsHide:true});
    const {installationId} = JSON.parse(provisioned.stdout.trim());
    const {issueSelfHostedLicense} = await import('../../../scripts/ops/issue-self-hosted-license.mjs');
    const license = issueSelfHostedLicense({installationId,keyId:'disposable-fixture',
      privateKeyPem:generateKeyPairSync('ml-dsa-65').privateKey.export({type:'pkcs8',format:'pem'}),
      plan:'commercial',majorVersion:null,maxActiveUsers:2,sequence:1,expiresAt:new Date(Date.now()+86400000).toISOString()});
    await writeFile(file('fixture-license.json'),license.license,{mode:0o600});
    await writeFile(file('fixture-license-keys.json'),license.publicKeys,{mode:0o600});
    env.VAULTS_LICENSE_FILE = file('fixture-license.json');
    env.VAULTS_LICENSE_PUBLIC_KEYS_FILE = file('fixture-license-keys.json');
    env.VAULTS_LICENSE_CLOCK_FILE = file('fixture-license-clock.json');
  }
  if (classicalOnly) { env.VAULTS_CLASSICAL_TLS = '1'; env.VAULTS_TLS_GROUPS = 'X25519'; }
  // Exercise hybrid-only key exchange independently of the certificate type.
  else env.VAULTS_CLASSICAL_TLS = '0';
  let log = '', partial = '', inHello = false, groups = [];
  async function launch(serverEnv) {
  log='';partial='';inHello=false;
  child = spawn(process.execPath,['--trace-tls','apps/server/src/entry.mjs','serve'],{env:serverEnv,windowsHide:true,stdio:['ignore','pipe','pipe']});
  child.stdout.on('data', chunk => { log = (log + chunk).slice(-4096); });
  // Discard all TLS trace data except the server's selected key share.
  child.stderr.on('data', chunk => {
    const lines = (partial + chunk).split('\n'); partial = lines.pop();
    for (const line of lines) {
      if (!log.includes('server_started') && /Error:|invalid|required|failed|denied|permission|file/i.test(line)) log = (log + '\n' + line).slice(-4096);
      if (line.includes('"event":"server_started"')) log += 'server_started';
      if (/^(Sent|Received) (?:TLS )?Record/.test(line)) inHello = false;
      if (/^\s+ServerHello,/.test(line)) inHello = true;
      const match = inHello && /NamedGroup:\s*.*?\((\d+)\)/i.exec(line);
      if (match) groups.push(Number(match[1]));
    }
  });
  for (let attempt=0; !log.includes('server_started'); attempt++) {
    if (child.exitCode !== null || attempt === 150) throw Error('Disposable Vault startup failed: ' + log);
    await delay(100);
  }
  }
  await launch(env);
  const ca = await readFile(file('installation-ca.pem'));
  await assert.rejects(new Promise((done,reject) => {
    const req = get({hostname:'127.0.0.1',port,path:'/api/v1/vaults',ca:[],agent:false,rejectUnauthorized:true}, done);
    req.on('error',reject);
  }), error => ['UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(error.code));
  if (!classicalOnly) {
    await assert.rejects(new Promise((done, reject) => {
      const req = get({ hostname:'127.0.0.1', port, path:'/api/v1/vaults', ca, agent:false,
        ecdhCurve:'X25519', minVersion:'TLSv1.3', maxVersion:'TLSv1.3', rejectUnauthorized:true }, done);
      req.on('error', reject);
    }), error => /handshake|SSL|TLS/.test(error.message));
    console.log('Strict Vault TLS rejects a classical-only key-exchange offer.');
  }
  for (const [group,id] of (classicalOnly ? [['X25519',29]] : [['X25519MLKEM768',4588]])) {
    groups = [];
    const result = await new Promise((done,reject) => {
      const req = request({hostname:'127.0.0.1',port,path:'/api/v1/vaults',ca,agent:false,timeout:5000,
        ecdhCurve:group,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',rejectUnauthorized:true},res => {
        const { authorized } = res.socket, protocol = res.socket.getProtocol(), cipher = res.socket.getCipher().standardName;
        let body = ''; res.on('data', b => { body += b; });
        res.on('end', () => done({authorized,protocol,cipher,status:res.statusCode,body}));
      });
      req.on('timeout',() => req.destroy(Error('TLS timeout'))); req.on('error',reject); req.end();
    });
    assert.equal(result.status,401); assert.match(result.body,/authentication_required/);
    assert.equal(result.protocol,'TLSv1.3'); assert.equal(result.authorized,true);
    if (!classicalOnly) assert(['TLS_AES_256_GCM_SHA384','TLS_CHACHA20_POLY1305_SHA256'].includes(result.cipher));
    await delay(100); assert.deepEqual([...new Set(groups)],[id]);
    console.log('Node reference client:',group,'TLS 1.3, verified certificate, protected route 401');
  }
  // Native trust checks require a fresh installation, before browser account enrollment.
  groups = [];
  const native = await run('cargo',['test','--locked','--offline','-p','vaults-cli',...(nativeCompatibility ? ['--features','classical-tls'] : []),'--lib','tests::disposable_vault_tls','--','--exact','--ignored'],
    {env:{...process.env,PQC_FIXTURE_PROFILE:dir,PQC_FIXTURE_PORT:String(port),PQC_FIXTURE_EXPECT_CLASSICAL_REJECT:expectNativeReject?'1':'0'},windowsHide:true});
  assert.match(native.stdout,/1 passed/); await delay(100); assert.deepEqual([...new Set(groups)],expectNativeReject ? [] : [classicalOnly ? 29 : 4588]);
  console.log(expectNativeReject ? 'Default native CLI rejects classical-only TLS.' : `Native CLI trusted client: protected route 401, selected group ID ${groups[0]}`);
  groups = [];
  const installer = await run('cargo', ['test','--locked','--offline','-p','vaults-installer',
    ...(nativeCompatibility ? ['--features','classical-tls'] : []),'--bin','127vaults-install',
    'transport::tests::disposable_installer_pq_tls','--','--exact','--ignored'],
    {env:{...process.env,PQC_FIXTURE_PROFILE:dir,PQC_FIXTURE_PORT:String(port),PQC_FIXTURE_EXPECT_CLASSICAL_REJECT:expectNativeReject?'1':'0'},windowsHide:true});
  assert.match(installer.stdout,/1 passed/); await delay(100);
  assert.deepEqual([...new Set(groups)],expectNativeReject ? [] : [classicalOnly ? 29 : 4588]);
  console.log(expectNativeReject ? 'Default standalone installer rejects classical-only TLS.' : `Standalone installer trusted client: health route 200, selected group ID ${groups[0]}`);
  if (process.argv.includes('--firefox')) {
    const {probeFirefox} = await import('./pqc-firefox.mjs');
    groups = [];
    let authenticate;
    if (process.argv.includes('--authenticate')) {
      const { browserAuthentication } = await import('./pqc-authentication.mjs');
      authenticate = page => browserAuthentication(page,{dbPort,password,port,dir});
    }
    await probeFirefox(dir,port,authenticate);
    await delay(100);
    assert.deepEqual([...new Set(groups)], [classicalOnly ? 29 : 4588]);
    console.log('Firefox protected route 401, selected group ID',groups[0]);
  }
  groups = [];
  if (process.argv.includes('--edge')) {
    const { probeEdge } = await import('./pqc-edge.mjs');
    let authenticate;
    if (process.argv.includes('--authenticate')) {
      const { browserAuthentication } = await import('./pqc-authentication.mjs');
      authenticate = (page, options) => browserAuthentication(page, { dbPort, password, port, dir, ...options, rotateCredentials: process.argv.includes('--rotate-credentials') });
    }
    await probeEdge(dir, port, authenticate, { pwa: process.argv.includes('--pwa') });
    await delay(100);
    assert.deepEqual([...new Set(groups)], [classicalOnly ? 29 : 4588]);
    console.log('Edge selected TLS group ID', groups[0]);
    groups = [];
  }
  if(operation){
    groups=[];
    let positiveGroups,negativeGroups;
    const {nativeOperation}=await import('./pqc-native-operation.mjs');
    const result=await nativeOperation({dir,dbPort,password,port,vaultKeys,serverEnv:env,restartClassical:async()=>{
      positiveGroups=[...new Set(groups)];assert.deepEqual(positiveGroups,[4588]);
      const exited=new Promise(done=>child.once('exit',done));child.kill();await exited;
      groups=[];await launch({...env,VAULTS_CLASSICAL_TLS:'1',VAULTS_TLS_GROUPS:'X25519'});
      await new Promise((done,reject)=>{
        const request=get({hostname:'127.0.0.1',port,path:'/health/live',ca,agent:false,minVersion:'TLSv1.3',maxVersion:'TLSv1.3',ecdhCurve:'X25519'},response=>{
          assert.equal(response.socket.authorized,true);assert.equal(response.statusCode,200);response.resume();response.on('end',done);
        });request.on('error',reject);
      });
      await delay(100);assert.deepEqual([...new Set(groups)],[29]);groups=[];
    }});
    negativeGroups=[...new Set(groups)];assert.deepEqual(negativeGroups,[]);
    const {execFileSync}=await import('node:child_process');
    const sourceRevision=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim();
    const sourceDirty=Boolean(execFileSync('git',['status','--porcelain'],{encoding:'utf8',windowsHide:true}).trim());
    const receipt={sourceRevision,sourceDirty,checkedAt:new Date().toISOString(),setup:{host:process.env.COMPUTERNAME,os:process.platform,node:process.version,server:'checkout Node HTTPS Vault server, disposable PostgreSQL 17',client:'vaults-cli production Session, default features, locked offline native build',route:'direct 127.0.0.1 HTTPS; no TLS proxy',trust:'fresh ML-DSA-65 installation CA; normal pinned-CA profile; OS-protected synthetic device identity',policy:'TLS 1.3; X25519MLKEM768 only; 256-bit cipher suites; no classical-tls feature'},clientBinarySha256:result.binarySha256,clientBuild:result.build,testNamespace:result.testNamespace,classicalServerControl:{authorized:true,status:200,group:29},vaultKeyPairingAndRecovery:result.vaultKeyPairingAndRecovery,checks:result.checks,positiveGroups,negativeGroups,sameProfile:true,sameCertificate:true,hybridServerRejectsClassicalOffer:true,applicationOperationOnRejectedConnection:false,applicationRootDelivery:vaultKeys?'symmetric envelope; local unwrap with password and independent 32-byte account secret':undefined,applicationHybridRootExchange:vaultKeys?false:undefined,firstOwnerSetup:vaultKeys?'operator-local bootstrap token and normal HTTPS registration; no account-row inserts':undefined,supportedRecovery:vaultKeys?'surviving trusted PQ device approval plus account password/secret; old device revoked; fresh replacement profile':undefined,allDevicesLostRecoverySupported:vaultKeys?false:undefined,verdict:sourceDirty?'Working-tree rehearsal only':vaultKeys?'Credential-based root protection and surviving-device recovery verified':'Ready for the scoped PQ TLS release'};
    await writeFile(resolve(vaultKeys?'.tools/pqc-vault-key-verification.json':'.tools/pqc-tls-operation-verification.json'),JSON.stringify(receipt,null,2)+'\n');
    console.log('Authenticated native encrypted item write/read: X25519MLKEM768 (4588).');
    console.log('Same profile, same trusted certificate/endpoint: classical-only key exchange rejected before authentication.');
    if(vaultKeys) console.log('Fresh owner registration, second-device pairing, sync, revoked-device replacement and recovered item read passed; root envelope unchanged.');
    console.log(result.clientOutput.match(/PQC_CLASSICAL_REJECTED:.*/)?.[0]);
  }
} finally {
  if (child && child.exitCode === null) {
    const exit = new Promise(done => child.once('exit',done)); child.kill(); await exit;
  }
  try { if (created) await run('podman',['rm','--force','--volumes',db]); }
  finally { await rm(dir,{recursive:true,force:true}); }
}
